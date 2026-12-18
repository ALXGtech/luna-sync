import { app } from 'electron'
import { readFile, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { DEFAULT_DEVICE } from '../devices/definitions/deviceDefaults'
import { LocalVideoStreamServer } from '../devices/common/localVideoStreamServer'
import { LunaClient } from '../devices/insta360/lunaProtocol'
import { getSettings } from '../storage/fileService'
import { hasActivePersonalTransfer, stopPersonalOwnerForLive } from '../personalSave'
import { resolvePersonalLiveLocalAddress, stopPersonalFileLeaseForLive } from '../personalWifi'
import { logMainInfo, logMainWarn } from '../infrastructure/loggerService'
import { getFfmpegPath } from '../platform/ffmpeg/pipeline'
import { directHttpEnv } from '../media/thumbnailService'
import { ObsMpegTsServer } from './obsMpegTsServer'
import {
  LIVE_CMD,
  buildSyncClockBody,
  parseTrackingFrame,
} from './lunaLiveProtocol'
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
}

let statusListeners = new Set<(status: LiveSessionStatus) => void>()
let closeOtherClientsHook: (() => void) | null = null
let activeFeeder: VirtualCamFeeder | null = null
let prefsLoaded = false
let webcamOutput: WebcamOutputOptions = normalizeWebcamOutput()
let gimbalPresets: Record<'A' | 'B' | 'C', GimbalPresetSlot | null> = { A: null, B: null, C: null }

function livePrefsPath(): string {
  return path.join(app.getPath('userData'), 'personal-live-prefs.json')
}

async function loadLivePrefsOnce(): Promise<void> {
  if (prefsLoaded) return
  prefsLoaded = true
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
  } catch {
    // Fresh profile: defaults apply.
  }
}

async function persistLivePrefs(): Promise<void> {
  try {
    const payload: PersonalLivePrefs = {
      webcamOutput: { ...webcamOutput },
      gimbalPresets: { ...gimbalPresets },
    }
    await writeFile(livePrefsPath(), JSON.stringify(payload, null, 2) + '\n', 'utf8')
  } catch (err) {
    logMainWarn('[PersonalLive] Failed to persist live prefs', {
      error: err instanceof Error ? err.message : String(err),
    })
  }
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

    let batteryTimer: ReturnType<typeof setInterval> | null = null
    const pollBattery = async () => {
      if (stopped || !onBattery) return
      const pct = await client.personalBatteryPercent().catch(() => null)
      if (!stopped && pct !== null) onBattery(pct)
    }

    client.onKeepAliveFailed = () => {
      if (stopped) return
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
      void pollBattery()
      batteryTimer = setInterval(() => void pollBattery(), 20_000)
      batteryTimer.unref()
      logMainInfo('[PersonalLive] Live stream started', { host, port, streamUrl: streamInfo.url, obsUrl })
    } catch (err) {
      stopped = true
      if (batteryTimer) clearInterval(batteryTimer)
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
        if (batteryTimer) clearInterval(batteryTimer)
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
  if (consumer === 'webcam') {
    await ensureVcamRegisteredIfPresent()
  }
  const st = await owner.acquire(consumer)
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
  if (consumer === 'webcam' && activeFeeder) {
    await activeFeeder.stop().catch(() => {})
  }
  return owner.release(consumer)
}

export async function stopAllPersonalLive(): Promise<LiveSessionStatus> {
  if (activeFeeder) {
    await activeFeeder.stop().catch(() => {})
  }
  return owner.stopAll()
}

export function sendPersonalLiveCommand(req: LiveCommandRequest): Promise<LiveCommandResult> {
  return owner.sendCommand(req)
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
    ? { pitch: Math.round(angle.pitch * 10) / 10, yaw: Math.round(angle.yaw * 10) / 10 }
    : null
  await persistLivePrefs()
  return { ...gimbalPresets }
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

export async function stopPersonalLiveOnQuit(): Promise<void> {
  if (activeFeeder) {
    await activeFeeder.stop().catch(() => {})
  }
  await owner.dispose().catch(() => {})
}
