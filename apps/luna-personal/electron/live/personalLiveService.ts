import { app, type WebContents } from 'electron'
import { readFile, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { DEFAULT_DEVICE } from '../devices/definitions/deviceDefaults'
import { LocalVideoStreamServer } from '../devices/common/localVideoStreamServer'
import { LunaClient } from '../devices/insta360/lunaProtocol'
import { pathToFileURL } from 'node:url'
import { getSettings, previewCacheDir, resolveCachedMediaMeta } from '../storage/fileService'
import { personalCacheBudget } from '../storage/cacheBudgetService'
import { remoteMp4Duration } from '../storage/localCaptureDate'
import { setRemoteDuration } from '../storage/remoteDurationStore.ts'
import { hasActivePersonalTransfer, stopPersonalOwnerForLive } from '../personalSave'
import { resolvePersonalLiveLocalAddress, stopPersonalFileLeaseForLive } from '../personalWifi'
import { logMainInfo, logMainWarn } from '../infrastructure/loggerService'
import { getFfmpegPath } from '../platform/ffmpeg/pipeline'
import { consumeGeneratedDuration, directHttpEnv, enqueueThumbnailGeneration, thumbnailDir } from '../media/thumbnailService'
import {
  beginFramePreview,
  openCameraPreviewUrl,
  releaseCameraPreview,
} from '../media/personalFramePreview'
import { ObsMpegTsServer } from './obsMpegTsServer'
import {
  LIVE_CMD,
  buildSyncClockBody,
  parseTrackingFrame,
  type CameraSettingsReadout,
} from './lunaLiveProtocol'
import {
  createRecentClipController,
  executeResumeLastPosition,
  mapRecentCameraClips,
  mergeShootingStatePatch,
  normalizeLastShootingState,
  probeClipHttpRange,
  probeRecentClipMetaWithDeps,
  type LastShootingState,
  type ProbeRecentClipMetaInput,
  type RecentClipMetaProbeResult,
  type ShootingRecentClip,
} from './shootingStateHelpers'
import {
  VirtualCamFeeder,
  getVirtualCamStatus,
  normalizeWebcamOutput,
  registerVirtualCamUser,
  type VirtualCamRegistryStatus,
  type WebcamOutputOptions,
} from './virtualCamFeeder'
import {
  createLiveSessionOwner,
  type LiveCommandRequest,
  type LiveCommandResult,
  type LiveConsumer,
  type LiveSessionStatus,
} from './liveSessionOwner'
import {
  inspectWebcamNetwork,
  type WebcamNetworkAdvice,
} from './webcamNetworkAdvisor'

export type LiveDriverStatus = VirtualCamRegistryStatus

export interface GimbalPresetSlot {
  pitch: number
  yaw: number
}

export interface PersonalLivePrefs {
  webcamOutput: WebcamOutputOptions
  gimbalPresets: Record<'A' | 'B' | 'C', GimbalPresetSlot | null>
  lastShootingState: LastShootingState | null
}

let statusListeners = new Set<(status: LiveSessionStatus) => void>()
let closeOtherClientsHook: (() => void) | null = null
let activeFeeder: VirtualCamFeeder | null = null
let prefsLoadPromise: Promise<void> | null = null
let prefsWriteChain: Promise<void> = Promise.resolve()
let webcamOutput: WebcamOutputOptions = normalizeWebcamOutput()
let gimbalPresets: Record<'A' | 'B' | 'C', GimbalPresetSlot | null> = { A: null, B: null, C: null }
let lastShootingState: LastShootingState | null = null
let shootingSessionHasActivity = false
let activeClient: LunaClient | null = null
let activeLocalAddress: string | undefined
let activePollTelemetry: (() => Promise<void>) | null = null
const sessionBaselinePaths = new Set<string>()
let baselineCaptured = false
let recentController: ReturnType<typeof createRecentClipController> | null = null
let recentControllerClient: LunaClient | null = null
let activePreviewSender: WebContents | null = null
const previewOwners = new Map<string, WebContents>()

const RECENT_CLIP_PATH_RE = /^\/storage_internal\/DCIM\/Camera01\/[A-Za-z0-9_.-]+\.(?:mp4|jpe?g)$/i

function resetRecentClipState(client?: LunaClient): void {
  if (client && activeClient !== client) return
  recentController?.reset()
  recentController = null
  recentControllerClient = null
  activeClient = null
  activeLocalAddress = undefined
  activePollTelemetry = null
  activePreviewSender = null
  previewOwners.clear()
}

function getOrCreateRecentController(boundClient: LunaClient) {
  if (recentController && recentControllerClient === boundClient) return recentController
  recentController?.reset()
  recentControllerClient = boundClient
  recentController = createRecentClipController({
    probeHttp: (url) => probeClipHttpRange(url, activeLocalAddress),
    readPose: async () => {
      const functionMode = lastShootingState?.shootingMode === 'photo' ? 6 : 7
      const angRes = await owner.sendCommand({ type: 'gimbal-get-angle' }).catch(() => null)
      const setRes = await owner.sendCommand({ type: 'camera-settings-get', functionMode }).catch(() => null)
      const zoom = typeof setRes?.settings?.zoom === 'number' && Number.isFinite(setRes.settings.zoom)
        ? setRes.settings.zoom
        : null
      return {
        angle: angRes?.ok && angRes.angle ? angRes.angle : null,
        zoom,
      }
    },
    pauseLive: async () => {
      if (boundClient !== activeClient || !owner.getStatus().shootingActive) {
        throw new Error('Shooting session closed')
      }
      owner.setPausedForReview(true)
      try {
        await boundClient.stopLiveStream()
      } catch (err) {
        owner.setPausedForReview(false)
        throw err
      }
    },
    resumeLive: async () => {
      const st = owner.getStatus()
      if (boundClient === activeClient && (st.shootingActive || st.webcamActive)) {
        try {
          await boundClient.startLiveStream()
        } finally {
          owner.setPausedForReview(false)
        }
      }
    },
    restorePose: async (pose) => {
      if (boundClient !== activeClient || !owner.getStatus().shootingActive) return
      const functionMode = lastShootingState?.shootingMode === 'photo' ? 6 : 7
      if (typeof pose.zoom === 'number' && Number.isFinite(pose.zoom)) {
        await owner.sendCommand({
          type: 'camera-options',
          patch: { zoom: Math.max(1, Math.min(15, pose.zoom)) },
          functionMode,
        }).catch(() => {})
      }
      if (pose.angle) {
        await owner.sendCommand({
          type: 'gimbal-set-angle',
          roll: pose.angle.roll,
          pitch: pose.angle.pitch,
          yaw: pose.angle.yaw,
        }).catch(() => {})
      }
    },
    openPreview: (url, name, kind) => {
      if (boundClient !== activeClient || !owner.getStatus().shootingActive) {
        throw new Error('Shooting session closed')
      }
      if (!activePreviewSender || activePreviewSender.isDestroyed()) {
        throw new Error('Preview window closed')
      }
      const targetSender = activePreviewSender
      const lease = beginFramePreview(targetSender)
      const opened = openCameraPreviewUrl(targetSender, url, name, lease, kind)
      previewOwners.set(opened.source, targetSender)
      return { source: opened.source, kind: opened.kind, name: opened.name }
    },
    releasePreview: (src) => {
      const ownerSender = previewOwners.get(src) ?? activePreviewSender
      previewOwners.delete(src)
      if (ownerSender && !ownerSender.isDestroyed()) {
        releaseCameraPreview(ownerSender, src)
      }
    },
  })
  return recentController
}

const MUTATING_SHOOTING_COMMANDS = new Set<LiveCommandRequest['type']>([
  'shooting-mode',
  'camera-options',
  'gimbal-jog',
  'gimbal-set-angle',
  'gimbal-recenter',
  'gimbal-level',
  'gimbal-flip',
  'track-start',
  'record-start',
  'record-stop',
  'take-photo',
])

function round1(v: number): number {
  return Math.round(v * 10) / 10
}

function livePrefsPath(): string {
  return path.join(app.getPath('userData'), 'personal-live-prefs.json')
}

function loadLivePrefsOnce(): Promise<void> {
  if (!prefsLoadPromise) {
    prefsLoadPromise = (async () => {
      try {
        const raw = JSON.parse(await readFile(livePrefsPath(), 'utf8')) as Partial<PersonalLivePrefs>
        if (raw?.webcamOutput) webcamOutput = normalizeWebcamOutput(raw.webcamOutput)
        if (raw?.gimbalPresets && typeof raw.gimbalPresets === 'object') {
          for (const slot of ['A', 'B', 'C'] as const) {
            const val = raw.gimbalPresets[slot]
            if (val && Number.isFinite(val.pitch) && Number.isFinite(val.yaw)) {
              gimbalPresets[slot] = { pitch: Number(val.pitch), yaw: Number(val.yaw) }
            }
          }
        }
        lastShootingState = normalizeLastShootingState(raw?.lastShootingState)
      } catch {
        // Fresh profile: defaults apply.
      }
    })()
  }
  return prefsLoadPromise
}

function persistLivePrefs(): Promise<void> {
  const next = prefsWriteChain.then(async () => {
    try {
      const payload: PersonalLivePrefs = {
        webcamOutput: { ...webcamOutput },
        gimbalPresets: { ...gimbalPresets },
        lastShootingState: lastShootingState
          ? {
              ...lastShootingState,
              angle: lastShootingState.angle ? { ...lastShootingState.angle } : null,
              settings: lastShootingState.settings ? { ...lastShootingState.settings } : null,
            }
          : null,
      }
      await writeFile(livePrefsPath(), JSON.stringify(payload, null, 2) + '\n', 'utf8')
    } catch (err) {
      logMainWarn('[PersonalLive] Failed to persist live prefs', {
        error: err instanceof Error ? err.message : String(err),
      })
    }
  })
  prefsWriteChain = next
  return next
}

async function captureCurrentShootingState(): Promise<LastShootingState | null> {
  await loadLivePrefsOnce()
  if (!owner.getStatus().shootingActive) return lastShootingState
  const functionMode = lastShootingState?.shootingMode === 'photo' ? 6 : 7
  const angRes = await owner.sendCommand({ type: 'gimbal-get-angle' }).catch(() => null)
  const setRes = await owner.sendCommand({ type: 'camera-settings-get', functionMode }).catch(() => null)
  const patch: Partial<LastShootingState> = {}
  if (angRes?.ok && angRes.angle) {
    patch.angle = {
      roll: round1(angRes.angle.roll),
      pitch: round1(angRes.angle.pitch),
      yaw: round1(angRes.angle.yaw),
    }
  }
  if (setRes?.ok && setRes.settings) {
    patch.settings = setRes.settings
  }
  if (patch.angle || patch.settings) {
    lastShootingState = mergeShootingStatePatch(lastShootingState, patch)
    await persistLivePrefs()
  }
  return lastShootingState
}

function resolveVcamPaths(): { dllPath: string; feederPath: string } {
  const baseDir = app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), 'resources')
  return {
    dllPath: path.join(baseDir, 'vcam', 'LunaSyncVirtualCam.dll'),
    feederPath: path.join(baseDir, 'vcam', 'LunaSyncFrameFeeder.exe'),
  }
}

async function ensureVcamRegisteredIfPresent(): Promise<void> {
  if (process.platform !== 'win32') return
  const { dllPath } = resolveVcamPaths()
  const st = await getVirtualCamStatus(dllPath)
  if (st.needsUpdate) {
    const res = await registerVirtualCamUser(dllPath)
    if (res.ok) {
      logMainInfo('[PersonalLive] Auto-registered DirectShow virtual camera (HKCU)', { dllPath: res.dllPath })
    } else {
      logMainWarn('[PersonalLive] DirectShow virtual camera auto-register failed', { dllPath, error: res.error })
    }
  }
}

export function setPersonalLiveCloseOtherClients(fn: () => void): void {
  closeOtherClientsHook = fn
}

function parseHostPort(rawHost: string): { host: string; port: number } {
  const trimmed = rawHost.trim() || DEFAULT_DEVICE.defaultHost
  const m = /^([^:]+):(\d+)$/.exec(trimmed)
  if (m) return { host: m[1], port: Number(m[2]) }
  return { host: trimmed, port: DEFAULT_DEVICE.controlPort }
}

const owner = createLiveSessionOwner({
  hasActiveTransfer: () => hasActivePersonalTransfer(),
  stopFileOwner: async () => {
    stopPersonalFileLeaseForLive()
    stopPersonalOwnerForLive()
    try { closeOtherClientsHook?.() } catch { /* ignore */ }
  },
  onStatusChanged: (status) => {
    for (const fn of statusListeners) {
      try { fn(status) } catch { /* ignore */ }
    }
  },
  startTransport: async (onFrame, onLost, onTracking, onBattery) => {
    await loadLivePrefsOnce()
    const settings = await getSettings()
    const isWifiPersonal = process.env.LUNA_PERSONAL_WIFI === '1'
    let localAddress: string | undefined
    let host = DEFAULT_DEVICE.defaultHost
    let port = DEFAULT_DEVICE.controlPort

    if (isWifiPersonal) {
      localAddress = await resolvePersonalLiveLocalAddress()
      if (!localAddress) {
        throw new Error('Camera Wi-Fi not connected. Connect to your Luna Ultra Wi-Fi in Settings first.')
      }
      host = '192.168.42.1'
      port = DEFAULT_DEVICE.controlPort
    } else {
      const target = parseHostPort(process.env.LUNA_LIVE_HOST || settings.cameraHost || DEFAULT_DEVICE.defaultHost)
      host = target.host
      port = Number(process.env.LUNA_LIVE_PORT || target.port)
    }

    const streamServer = new LocalVideoStreamServer('video/hevc')
    const obsServer = new ObsMpegTsServer()
    const vcamPaths = resolveVcamPaths()
    const vcamFeeder = new VirtualCamFeeder({
      ffmpegPath: getFfmpegPath(),
      feederPath: vcamPaths.feederPath,
      env: directHttpEnv(),
      onError: (msg) => logMainWarn('[PersonalLive] VirtualCamFeeder', { msg }),
    })
    activeFeeder = vcamFeeder
    const client = new LunaClient(host, port, DEFAULT_DEVICE.storages, localAddress)
    let stopped = false

    const streamInfo = await streamServer.start()
    const mediaUrls = await obsServer.start().catch(() => null)
    const obsUrl = mediaUrls?.obsUrl ?? null
    const mjpegUrl = mediaUrls?.mjpegUrl ?? null
    const unsubscribe = client.subscribeVideo((frame) => {
      if (stopped) return
      streamServer.publish(frame)
      obsServer.pushHevcFrame(frame)
      vcamFeeder.pushHevcFrame(frame)
      onFrame(frame)
    })
    const unsubscribeTracking = client.subscribeTracking((payload) => {
      if (stopped || !onTracking) return
      const box = parseTrackingFrame(payload)
      if (box) onTracking(box)
    })

    let telemetryTimer: ReturnType<typeof setInterval> | null = null
    let telemetryInFlight = false
    const pollTelemetry = async () => {
      if (stopped || !onBattery || telemetryInFlight) return
      telemetryInFlight = true
      try {
        const info = await client.personalTelemetryInfo().catch(() => null)
        if (!stopped && info !== null) onBattery(info)
      } finally {
        telemetryInFlight = false
      }
    }

    client.onKeepAliveFailed = () => {
      if (stopped) return
      if (activePollTelemetry === pollTelemetry) activePollTelemetry = null
      resetRecentClipState(client)
      logMainWarn('[PersonalLive] Camera keepalive failed during live stream', { host, port })
      onLost('Camera Wi-Fi connection lost during live stream')
    }

    try {
      await client.connect()
      // Wake a sleeping camera/gimbal before opening live view (LunaBridge wake ladder: cmd 248 {1:1})
      await client.sendControlCommand(LIVE_CMD.REQUEST_WAKEUP, Buffer.from([0x08, 0x01]), 2000).catch(() => {})
      // Keep camera clock synced to PC clock so recordings carry accurate timestamps
      await client.sendControlCommand(LIVE_CMD.SET_OPTIONS, buildSyncClockBody(), 1500).catch(() => {})
      await client.startLiveStream()
      client.startKeepAlive()
      activeClient = client
      activeLocalAddress = localAddress
      activePollTelemetry = pollTelemetry
      sessionBaselinePaths.clear()
      baselineCaptured = false
      void pollTelemetry()
      telemetryTimer = setInterval(() => void pollTelemetry(), 20_000)
      telemetryTimer.unref()
      logMainInfo('[PersonalLive] Live stream started', { host, port, streamUrl: streamInfo.url, obsUrl })
    } catch (err) {
      stopped = true
      if (activePollTelemetry === pollTelemetry) activePollTelemetry = null
      resetRecentClipState(client)
      if (telemetryTimer) clearInterval(telemetryTimer)
      if (activeFeeder === vcamFeeder) activeFeeder = null
      unsubscribe()
      unsubscribeTracking()
      client.close()
      await vcamFeeder.stop().catch(() => {})
      await obsServer.stop().catch(() => {})
      await streamServer.stop().catch(() => {})
      throw err
    }

    return {
      streamUrl: streamInfo.url,
      mjpegUrl,
      obsStreamUrl: obsUrl,
      sendCommand: (code, body, timeoutMs = 5000) => client.sendControlCommand(code, body, timeoutMs),
      stop: async () => {
        if (stopped) return
        stopped = true
        if (activePollTelemetry === pollTelemetry) activePollTelemetry = null
        resetRecentClipState(client)
        if (telemetryTimer) clearInterval(telemetryTimer)
        if (activeFeeder === vcamFeeder) activeFeeder = null
        unsubscribe()
        unsubscribeTracking()
        client.stopKeepAlive()
        await client.stopLiveStream().catch(() => {})
        client.close()
        await vcamFeeder.stop().catch(() => {})
        await obsServer.stop().catch(() => {})
        await streamServer.stop().catch(() => {})
        logMainInfo('[PersonalLive] Live stream stopped and gimbal parked')
      },
    }
  },
})

export function subscribePersonalLiveStatus(listener: (status: LiveSessionStatus) => void): () => void {
  statusListeners.add(listener)
  return () => { statusListeners.delete(listener) }
}

export function getPersonalLiveStatus(): LiveSessionStatus {
  return owner.getStatus()
}

export async function startPersonalLive(consumer: LiveConsumer): Promise<LiveSessionStatus> {
  await loadLivePrefsOnce()
  if (consumer === 'shooting' && !owner.getStatus().shootingActive) {
    // Ignore initial connect readbacks so they do not overwrite the prior session snapshot.
    shootingSessionHasActivity = false
  }
  if (consumer === 'webcam') {
    await ensureVcamRegisteredIfPresent()
  }
  const st = await owner.acquire(consumer)
  if (consumer === 'shooting' && activeClient && !baselineCaptured) {
    baselineCaptured = true
    const baselineClient = activeClient
    void baselineClient.listFiles().then((files) => {
      if (activeClient !== baselineClient) return
      for (const f of files) {
        const p = f.href || (() => {
          try { return new URL(f.sourceUrl || f.url).pathname } catch { return '' }
        })()
        if (p) sessionBaselinePaths.add(p)
      }
    }).catch(() => {
      if (activeClient === baselineClient) baselineCaptured = false
    })
  }
  if (consumer === 'webcam' && st.webcamActive && activeFeeder) {
    await activeFeeder.start(webcamOutput).catch((err) => {
      logMainWarn('[PersonalLive] Failed to start VirtualCamFeeder', {
        error: err instanceof Error ? err.message : String(err),
      })
    })
  }
  return st
}

export async function stopPersonalLive(consumer: LiveConsumer): Promise<LiveSessionStatus> {
  if (consumer === 'shooting' && owner.getStatus().shootingActive) {
    if (recentController) {
      if (owner.getStatus().webcamActive) {
        await recentController.close().catch(() => {})
      } else {
        recentController.reset()
        owner.setPausedForReview(false)
      }
    }
    await loadLivePrefsOnce()
    if (shootingSessionHasActivity || !lastShootingState) {
      let timer: ReturnType<typeof setTimeout> | null = null
      await Promise.race([
        captureCurrentShootingState().catch(() => null),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), 1500)
        }),
      ]).finally(() => {
        if (timer) clearTimeout(timer)
      })
    }
    shootingSessionHasActivity = false
  }
  if (consumer === 'webcam' && activeFeeder) {
    await activeFeeder.stop().catch(() => {})
  }
  const next = await owner.release(consumer)
  if (consumer === 'shooting' && !next.shootingActive) {
    recentController?.reset()
    recentController = null
    recentControllerClient = null
    if (!next.webcamActive) owner.setPausedForReview(false)
  }
  return next
}

export async function stopAllPersonalLive(): Promise<LiveSessionStatus> {
  shootingSessionHasActivity = false
  recentController?.reset()
  recentController = null
  recentControllerClient = null
  owner.setPausedForReview(false)
  if (activeFeeder) {
    await activeFeeder.stop().catch(() => {})
  }
  return owner.stopAll()
}

export async function sendPersonalLiveCommand(req: LiveCommandRequest): Promise<LiveCommandResult> {
  const res = await owner.sendCommand(req)
  if (res.ok && (req.type === 'record-stop' || req.type === 'take-photo')) {
    void activePollTelemetry?.()
  }
  if (owner.getStatus().shootingActive && res.ok) {
    if (MUTATING_SHOOTING_COMMANDS.has(req.type)) {
      shootingSessionHasActivity = true
    }
    const patch: Partial<LastShootingState> = {}
    if (req.type === 'shooting-mode') {
      patch.shootingMode = req.mode
    } else if (req.type === 'camera-options') {
      patch.settings = req.patch as CameraSettingsReadout
      if (req.patch.zoom !== undefined) patch.zoom = req.patch.zoom
    } else if (req.type === 'camera-settings-get' && res.settings && shootingSessionHasActivity) {
      patch.settings = res.settings
    }
    if (res.angle && shootingSessionHasActivity) {
      patch.angle = {
        roll: round1(res.angle.roll),
        pitch: round1(res.angle.pitch),
        yaw: round1(res.angle.yaw),
      }
    }
    if (patch.shootingMode !== undefined || patch.settings || patch.zoom !== undefined || patch.angle) {
      await loadLivePrefsOnce()
      lastShootingState = mergeShootingStatePatch(lastShootingState, patch)
      void persistLivePrefs()
    }
  }
  return res
}

export async function getPersonalLiveWebcamOutput(): Promise<WebcamOutputOptions> {
  await loadLivePrefsOnce()
  return { ...webcamOutput }
}

export async function setPersonalLiveWebcamOutput(
  patch: Partial<WebcamOutputOptions>,
): Promise<WebcamOutputOptions> {
  await loadLivePrefsOnce()
  webcamOutput = normalizeWebcamOutput(patch, webcamOutput)
  await persistLivePrefs()
  if (activeFeeder && activeFeeder.isRunning()) {
    await activeFeeder.reconfigure(webcamOutput)
  }
  return { ...webcamOutput }
}

export async function getPersonalGimbalPresets(): Promise<Record<'A' | 'B' | 'C', GimbalPresetSlot | null>> {
  await loadLivePrefsOnce()
  return { ...gimbalPresets }
}

export async function savePersonalGimbalPreset(
  slot: 'A' | 'B' | 'C',
  angle: GimbalPresetSlot | null,
): Promise<Record<'A' | 'B' | 'C', GimbalPresetSlot | null>> {
  await loadLivePrefsOnce()
  gimbalPresets[slot] = angle && Number.isFinite(angle.pitch) && Number.isFinite(angle.yaw)
    ? { pitch: round1(angle.pitch), yaw: round1(angle.yaw) }
    : null
  await persistLivePrefs()
  return { ...gimbalPresets }
}

export async function getPersonalLastShootingState(): Promise<LastShootingState | null> {
  await loadLivePrefsOnce()
  return lastShootingState
    ? {
        ...lastShootingState,
        angle: lastShootingState.angle ? { ...lastShootingState.angle } : null,
        settings: lastShootingState.settings ? { ...lastShootingState.settings } : null,
      }
    : null
}

export async function savePersonalLastShootingState(): Promise<LastShootingState | null> {
  return captureCurrentShootingState()
}

export async function resumePersonalLastPosition(): ReturnType<typeof executeResumeLastPosition> {
  await loadLivePrefsOnce()
  if (!owner.getStatus().shootingActive || !lastShootingState) {
    return {
      ok: false,
      applied: [],
      shootingMode: null,
      angle: null,
      settings: null,
      message: !owner.getStatus().shootingActive
        ? 'Connect Live View before restoring position'
        : 'No saved shooting position yet',
    }
  }
  return executeResumeLastPosition((req) => owner.sendCommand(req), lastShootingState)
}

export async function getPersonalLiveDriverStatus(): Promise<LiveDriverStatus> {
  const { dllPath } = resolveVcamPaths()
  return getVirtualCamStatus(dllPath)
}

export async function registerPersonalLiveDriver(): Promise<LiveDriverStatus> {
  const { dllPath } = resolveVcamPaths()
  await registerVirtualCamUser(dllPath)
  return getVirtualCamStatus(dllPath)
}

export async function getPersonalLiveNetworkAdvice(): Promise<WebcamNetworkAdvice> {
  return inspectWebcamNetwork({
    helperPath: path.join(app.getAppPath(), 'scripts', 'PersonalWifi.exe'),
  })
}

export async function listPersonalRecentClips(): Promise<ShootingRecentClip[]> {
  if (!activeClient || !owner.getStatus().shootingActive) {
    throw new Error('Connect Live View before listing recent clips')
  }
  const files = await activeClient.listFiles()
  const clips = mapRecentCameraClips(files, sessionBaselinePaths)
  if (clips.length > 0) {
    const cached = await resolveCachedMediaMeta(clips.map((c) => c.name)).catch(
      () => ({} as Record<string, { thumbnailUrl: string | null; duration: number | null }>),
    )
    for (const clip of clips) {
      const entry = cached[clip.name]
      if (!entry) continue
      if (!clip.thumbnailUrl && entry.thumbnailUrl) clip.thumbnailUrl = entry.thumbnailUrl
      if (clip.kind === 'video' && clip.duration === null && entry.duration !== null) clip.duration = entry.duration
    }
  }
  return clips
}

export async function probePersonalRecentClipMeta(
  clip: ProbeRecentClipMetaInput,
): Promise<RecentClipMetaProbeResult> {
  const client = activeClient
  if (!client || !owner.getStatus().shootingActive) {
    return { bytes: null, duration: null, thumbnailUrl: null, authBlocked: false }
  }
  return probeRecentClipMetaWithDeps(clip, {
    host: client.host,
    localAddress: activeLocalAddress,
    probeRange: (url, localAddr) => probeClipHttpRange(url, localAddr),
    resolveCached: (names) => resolveCachedMediaMeta(names),
    generateThumbnail: async (safeUrl, key, kind, name) => {
      const cacheRoot = await previewCacheDir()
      const thumbPath = await enqueueThumbnailGeneration(
        safeUrl,
        thumbnailDir(cacheRoot),
        key,
        kind === 'photo' ? 'image' : 'video',
        name,
      )
      const generatedDuration = thumbPath && kind === 'video' ? consumeGeneratedDuration(thumbPath) : undefined
      return {
        thumbnailUrl: thumbPath ? pathToFileURL(thumbPath).toString() : null,
        duration: typeof generatedDuration === 'number' && Number.isFinite(generatedDuration) && generatedDuration > 0
          ? generatedDuration
          : null,
      }
    },
    probeDuration: (safeUrl) => remoteMp4Duration(safeUrl),
    setDuration: async (key, seconds) => {
      await setRemoteDuration(await previewCacheDir(), key, seconds)
    },
    enforceBudget: async () => {
      await personalCacheBudget.enforceBudget()
    },
  })
}

export async function openPersonalRecentClipPreview(
  sender: WebContents,
  clip: { path: string; url: string; previewUrl?: string | null; name: string; kind: 'video' | 'photo' },
): Promise<{ source: string; kind: 'video' | 'image'; name: string; pausedLive: boolean }> {
  if (!activeClient || !owner.getStatus().shootingActive) {
    throw new Error('Connect Live View before opening recent clips')
  }
  if (!/^https?:\/\//i.test(clip.url)) {
    throw new Error('Invalid camera media URL')
  }
  activePreviewSender = sender
  const ctl = getOrCreateRecentController(activeClient)
  return ctl.open(clip)
}

export async function closePersonalRecentClipPreview(
  source?: string,
): Promise<{ resumedLive: boolean; restoredPose: boolean }> {
  if (!recentController) return { resumedLive: false, restoredPose: false }
  return recentController.close(source)
}

export async function deletePersonalRecentClip(
  cameraPath: string,
): Promise<{ ok: boolean; deleted: string[]; failed: string[] }> {
  if (!activeClient || !owner.getStatus().shootingActive) {
    throw new Error('Connect Live View before deleting clips')
  }
  if (!RECENT_CLIP_PATH_RE.test(cameraPath) || cameraPath.includes('..')) {
    throw new Error('Invalid camera clip path')
  }
  const res = await activeClient.deleteFilePaths([cameraPath])
  if (res.deleted.includes(cameraPath) || res.failed.length === 0) {
    sessionBaselinePaths.delete(cameraPath)
    void activePollTelemetry?.()
  }
  return {
    ok: res.failed.length === 0,
    deleted: res.deleted,
    failed: res.failed.map((f) => f.error ? `${f.path}: ${f.error}` : f.path),
  }
}

export async function stopPersonalLiveOnQuit(): Promise<void> {
  recentController?.reset()
  recentController = null
  recentControllerClient = null
  owner.setPausedForReview(false)
  if (activeFeeder) {
    await activeFeeder.stop().catch(() => {})
  }
  await owner.dispose().catch(() => {})
}
