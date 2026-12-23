import { get as httpGet } from 'node:http'
import type { LunaFile } from '../../src/shared/types'
import type {
  CameraSettingsReadout,
  GimbalAngle,
  LiveCameraControlPatch,
  ShootingModeName,
} from './lunaLiveProtocol.ts'
import type { LiveCommandRequest, LiveCommandResult } from './liveSessionOwner.ts'

export interface LastShootingState {
  angle: { roll: number; pitch: number; yaw: number } | null
  zoom: number | null
  shootingMode: ShootingModeName | null
  settings: CameraSettingsReadout | null
  savedAt: number
}

const VALID_MODES = new Set<ShootingModeName>(['video', 'pure-video', 'slow-motion', 'photo'])

function round1(v: number): number {
  return Math.round(v * 10) / 10
}

function normalizeZoom(raw: unknown): number | null {
  const n = Number(raw)
  return Number.isFinite(n) && n >= 1 && n <= 15 ? round1(n) : null
}

export function normalizeLastShootingState(raw: unknown): LastShootingState | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const obj = raw as Record<string, unknown>

  let angle: LastShootingState['angle'] = null
  if (obj.angle && typeof obj.angle === 'object' && !Array.isArray(obj.angle)) {
    const a = obj.angle as Record<string, unknown>
    const pitch = Number(a.pitch)
    const yaw = Number(a.yaw)
    const roll = Number.isFinite(Number(a.roll)) ? Number(a.roll) : 0
    if (Number.isFinite(pitch) && Number.isFinite(yaw)) {
      angle = { roll: round1(roll), pitch: round1(pitch), yaw: round1(yaw) }
    }
  }

  const zoom = normalizeZoom(obj.zoom)

  const rawMode = obj.shootingMode
  const shootingMode = typeof rawMode === 'string' && VALID_MODES.has(rawMode as ShootingModeName)
    ? (rawMode as ShootingModeName)
    : null

  const settings = obj.settings && typeof obj.settings === 'object' && !Array.isArray(obj.settings)
    ? ({ ...(obj.settings as CameraSettingsReadout) })
    : null

  if (!angle && zoom === null && !shootingMode && !settings) return null
  const savedAt = Number.isFinite(Number(obj.savedAt)) ? Number(obj.savedAt) : Date.now()
  return { angle, zoom, shootingMode, settings, savedAt }
}

export function mergeShootingStatePatch(
  prev: LastShootingState | null,
  patch: Partial<LastShootingState>,
): LastShootingState {
  const mergedSettings = patch.settings
    ? { ...(prev?.settings ?? {}), ...patch.settings }
    : (prev?.settings ? { ...prev.settings } : null)
  const nextZoom = patch.zoom !== undefined
    ? (patch.zoom === null ? null : normalizeZoom(patch.zoom))
    : (typeof mergedSettings?.zoom === 'number' ? normalizeZoom(mergedSettings.zoom) : (prev?.zoom ?? null))
  return {
    angle: patch.angle !== undefined ? patch.angle : (prev?.angle ?? null),
    zoom: nextZoom,
    shootingMode: patch.shootingMode !== undefined ? patch.shootingMode : (prev?.shootingMode ?? null),
    settings: mergedSettings,
    savedAt: Date.now(),
  }
}

export function buildResumePatchFromState(state: LastShootingState): LiveCameraControlPatch | null {
  const patch: LiveCameraControlPatch = {}
  const s = state.settings
  if (s) {
    if (s.aspect && s.resolution && s.fps) {
      patch.aspect = s.aspect
      patch.resolution = s.resolution
      patch.fps = s.fps
    }
    if (s.colorMode) patch.colorMode = s.colorMode
    if (s.exposureMode) patch.exposureMode = s.exposureMode
    if (typeof s.ev === 'number' && Number.isFinite(s.ev)) patch.ev = s.ev
    if (s.exposureMode && s.exposureMode !== 'auto') {
      if (s.iso && (s.exposureMode === 'manual' || s.exposureMode === 'iso-priority')) patch.iso = s.iso
      if (s.shutterDenom && (s.exposureMode === 'manual' || s.exposureMode === 'shutter-priority')) patch.shutterDenom = s.shutterDenom
    } else if (typeof s.isoCeiling === 'number' && Number.isFinite(s.isoCeiling)) {
      patch.isoCeiling = s.isoCeiling
    }
    if (s.wbAuto === true) patch.wbAuto = true
    else if (typeof s.wbKelvin === 'number' && s.wbKelvin >= 2000) {
      patch.wbAuto = false
      patch.wbKelvin = s.wbKelvin
    }
    if (s.colorFilter) patch.colorFilter = s.colorFilter
    if (typeof s.filterStrength === 'number') patch.filterStrength = s.filterStrength
    if (s.sharpness) patch.sharpness = s.sharpness
    if (s.focusMode) patch.focusMode = s.focusMode
    if (typeof s.faceMetering === 'boolean') patch.faceMetering = s.faceMetering
    if (s.gimbalMode) patch.gimbalMode = s.gimbalMode
    if (s.gimbalSpeed) patch.gimbalSpeed = s.gimbalSpeed
    if (state.shootingMode === 'photo') patch.isPhoto = true
  }
  const zoomVal = state.zoom ?? s?.zoom
  if (typeof zoomVal === 'number' && Number.isFinite(zoomVal)) {
    patch.zoom = Math.max(1, Math.min(15, zoomVal))
  }
  return Object.keys(patch).length > 0 ? patch : null
}

export async function executeResumeLastPosition(
  sendCommand: (req: LiveCommandRequest) => Promise<LiveCommandResult>,
  state: LastShootingState,
): Promise<{
  ok: boolean
  applied: string[]
  shootingMode: ShootingModeName | null
  angle: GimbalAngle | null
  settings: CameraSettingsReadout | null
  message: string
}> {
  const applied: string[] = []
  const functionMode = state.shootingMode === 'photo' ? 6 : 7
  if (state.shootingMode) {
    const modeRes = await sendCommand({ type: 'shooting-mode', mode: state.shootingMode })
    if (modeRes.ok) applied.push('mode')
  }
  const patch = buildResumePatchFromState(state)
  if (patch) {
    const optRes = await sendCommand({
      type: 'camera-options',
      patch,
      functionMode,
    })
    if (optRes.ok) applied.push('settings')
  }
  if (state.angle) {
    const angRes = await sendCommand({
      type: 'gimbal-set-angle',
      roll: state.angle.roll,
      pitch: state.angle.pitch,
      yaw: state.angle.yaw,
    })
    if (angRes.ok) applied.push('gimbal')
  }
  const settingsRes = await sendCommand({
    type: 'camera-settings-get',
    functionMode,
  })
  const angleRes = await sendCommand({ type: 'gimbal-get-angle' })
  return {
    ok: applied.length > 0,
    applied,
    shootingMode: state.shootingMode ?? null,
    angle: angleRes.angle ?? null,
    settings: settingsRes.settings ?? null,
    message: applied.length > 0
      ? `Restored last position (${applied.join(', ')})`
      : 'Could not restore last position',
  }
}

export interface ShootingRecentClip {
  id: string
  name: string
  path: string
  url: string
  previewUrl: string | null
  kind: 'video' | 'photo'
  capturedAt: string | null
  isSessionNew: boolean
  bytes: number | null
  duration: number | null
  thumbnailUrl: string | null
  verifiedPreviewPair: boolean
}

export interface RecentClipMetaProbeResult {
  bytes: number | null
  duration: number | null
  thumbnailUrl: string | null
  authBlocked: boolean
}

export interface RecentClipPoseSnapshot {
  angle: GimbalAngle | null
  zoom: number | null
}

function cameraHostName(rawHost: string): string {
  const trimmed = String(rawHost || '').trim()
  if (!trimmed) return ''
  try {
    return new URL(trimmed.includes('://') ? trimmed : `http://${trimmed}`).hostname.toLowerCase()
  } catch {
    return trimmed.split(':')[0].toLowerCase()
  }
}

export function isAllowedCameraUrl(rawUrl: string | null | undefined, allowedHost: string): URL | null {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null
  const expected = cameraHostName(allowedHost)
  if (!expected) return null
  try {
    const parsed = new URL(rawUrl.trim())
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    if (parsed.username || parsed.password) return null
    return parsed.hostname.toLowerCase() === expected ? parsed : null
  } catch {
    return null
  }
}

export function isSafeRecentThumbnailUrl(parsedUrl: URL, kind: 'video' | 'photo'): boolean {
  const target = parsedUrl.searchParams.get('path') || parsedUrl.pathname
  if (kind === 'video') return /\.lrv$/i.test(target)
  return /\.jpe?g$/i.test(target)
}

export function mapRecentCameraClips(
  files: readonly LunaFile[],
  baselinePaths: ReadonlySet<string>,
): ShootingRecentClip[] {
  const mapped: ShootingRecentClip[] = []
  for (const f of files) {
    if (!/\.(mp4|jpe?g)$/i.test(f.name)) continue
    const rawPath = f.href || (() => {
      try { return new URL(f.sourceUrl || f.url).pathname } catch { return '' }
    })()
    if (!rawPath || !rawPath.startsWith('/')) continue
    const kind: 'video' | 'photo' = /\.jpe?g$/i.test(f.name) || f.kind === 'image' ? 'photo' : 'video'
    const previewUrl = kind === 'video' && f.previewUrl ? f.previewUrl : null
    const bytes = typeof f.bytes === 'number' && Number.isSafeInteger(f.bytes) && f.bytes >= 0 ? f.bytes : null
    const duration = typeof f.duration === 'number' && Number.isFinite(f.duration) && f.duration > 0 ? f.duration : null
    const thumbnailUrl = typeof f.thumbnailUrl === 'string' && f.thumbnailUrl.trim() ? f.thumbnailUrl : null
    mapped.push({
      id: f.id || rawPath,
      name: f.name,
      path: rawPath,
      url: f.sourceUrl || f.url,
      previewUrl,
      kind,
      capturedAt: f.capturedAt || null,
      isSessionNew: !baselinePaths.has(rawPath),
      bytes,
      duration,
      thumbnailUrl,
      verifiedPreviewPair: kind === 'video' && f.verifiedPreviewPair === true && Boolean(previewUrl),
    })
  }
  mapped.sort((a, b) => (Date.parse(b.capturedAt || '') || 0) - (Date.parse(a.capturedAt || '') || 0) || b.name.localeCompare(a.name))
  return mapped
}

export function parseContentRangeTotalBytes(contentRange: string | undefined | null): number | null {
  if (typeof contentRange !== 'string') return null
  const match = /^bytes\s+\d+-\d+\/(\d+)$/i.exec(contentRange.trim())
  if (!match) return null
  const total = Number(match[1])
  return Number.isSafeInteger(total) && total >= 0 ? total : null
}

export function probeClipHttpRange(
  url: string,
  localAddress?: string,
  timeoutMs = 4000,
): Promise<{ status: number; ok: boolean; bytes: number | null }> {
  return new Promise((resolve) => {
    try {
      const req = httpGet(
        url,
        {
          agent: false,
          ...(localAddress ? { localAddress } : {}),
          headers: { Range: 'bytes=0-0', 'Accept-Encoding': 'identity' },
        },
        (res) => {
          const status = res.statusCode ?? 0
          let bytes = parseContentRangeTotalBytes(
            Array.isArray(res.headers['content-range']) ? res.headers['content-range'][0] : res.headers['content-range'],
          )
          if (bytes === null && status === 200) {
            const rawLen = Array.isArray(res.headers['content-length']) ? res.headers['content-length'][0] : res.headers['content-length']
            const len = rawLen !== undefined ? Number(rawLen) : NaN
            if (Number.isSafeInteger(len) && len >= 0) bytes = len
          }
          res.destroy()
          resolve({ status, ok: status === 200 || status === 206, bytes })
        },
      )
      req.on('error', () => resolve({ status: 0, ok: false, bytes: null }))
      req.setTimeout(timeoutMs, () => {
        req.destroy()
        resolve({ status: 0, ok: false, bytes: null })
      })
    } catch {
      resolve({ status: 0, ok: false, bytes: null })
    }
  })
}

export interface ProbeRecentClipMetaInput {
  path: string
  url: string
  previewUrl?: string | null
  name: string
  kind: 'video' | 'photo'
  verifiedPreviewPair?: boolean
}

export interface ProbeRecentClipMetaDeps {
  host: string
  localAddress?: string
  probeRange: (url: string, localAddress?: string) => Promise<{ status: number; ok: boolean; bytes: number | null }>
  resolveCached: (names: readonly string[]) => Promise<Record<string, { thumbnailUrl: string | null; duration: number | null }>>
  generateThumbnail: (safeUrl: string, key: string, kind: 'video' | 'photo', name: string) => Promise<{ thumbnailUrl: string | null; duration: number | null }>
  probeDuration?: (safeUrl: string) => Promise<number | undefined>
  setDuration: (key: string, seconds: number) => Promise<void>
  enforceBudget: () => Promise<void>
}

function normalizeRecentThumbnailKey(name: string): string {
  const base = String(name || '').replace(/^.*[\\/]/, '')
  if (/^LRV_(.+)\.lrv$/i.test(base)) {
    return base.replace(/^LRV_/i, 'VID_').replace(/\.lrv$/i, '.mp4')
  }
  return base
}

export async function probeRecentClipMetaWithDeps(
  clip: ProbeRecentClipMetaInput,
  deps: ProbeRecentClipMetaDeps,
): Promise<RecentClipMetaProbeResult> {
  const originalParsed = isAllowedCameraUrl(clip.url, deps.host)
  if (!originalParsed) {
    return { bytes: null, duration: null, thumbnailUrl: null, authBlocked: false }
  }
  const previewParsed = clip.previewUrl ? isAllowedCameraUrl(clip.previewUrl, deps.host) : null

  const rangeRes = await deps.probeRange(originalParsed.href, deps.localAddress)
  if (rangeRes.status === 401 || rangeRes.status === 403) {
    return { bytes: null, duration: null, thumbnailUrl: null, authBlocked: true }
  }
  if (!rangeRes.ok) {
    return { bytes: null, duration: null, thumbnailUrl: null, authBlocked: false }
  }

  const bytes = typeof rangeRes.bytes === 'number' && Number.isSafeInteger(rangeRes.bytes) && rangeRes.bytes >= 0
    ? rangeRes.bytes
    : null
  const key = normalizeRecentThumbnailKey(clip.name)
  const cachedMap = await deps.resolveCached([key]).catch(() => ({} as Record<string, { thumbnailUrl: string | null; duration: number | null }>))
  const cached = cachedMap[key]
  let thumbnailUrl = cached?.thumbnailUrl ?? null
  let duration = typeof cached?.duration === 'number' && Number.isFinite(cached.duration) && cached.duration > 0
    ? cached.duration
    : null

  const safeThumbUrl = clip.kind === 'video'
    ? (clip.verifiedPreviewPair === true && previewParsed && isSafeRecentThumbnailUrl(previewParsed, 'video')
        ? previewParsed.href
        : null)
    : (isSafeRecentThumbnailUrl(originalParsed, 'photo') ? originalParsed.href : null)

  let mutatedCache = false
  if (safeThumbUrl && (!thumbnailUrl || (clip.kind === 'video' && duration === null))) {
    const thumbKind: 'video' | 'photo' = clip.kind === 'photo' ? 'photo' : 'video'
    if (!thumbnailUrl) {
      const generated = await deps.generateThumbnail(safeThumbUrl, key, thumbKind, clip.name).catch(() => ({ thumbnailUrl: null, duration: null }))
      if (generated.thumbnailUrl) {
        thumbnailUrl = generated.thumbnailUrl
        mutatedCache = true
      }
      if (clip.kind === 'video' && typeof generated.duration === 'number' && Number.isFinite(generated.duration) && generated.duration > 0) {
        duration = generated.duration
      }
    }
    if (clip.kind === 'video' && duration === null && deps.probeDuration) {
      const probedDur = await deps.probeDuration(safeThumbUrl).catch(() => undefined)
      if (typeof probedDur === 'number' && Number.isFinite(probedDur) && probedDur > 0) {
        duration = probedDur
      }
    }
    if (clip.kind === 'video' && duration !== null) {
      await deps.setDuration(key, duration).catch(() => {})
      mutatedCache = true
    }
    if (mutatedCache) {
      await deps.enforceBudget().catch(() => {})
    }
  }

  return { bytes, duration, thumbnailUrl, authBlocked: false }
}

export interface RecentClipControllerDeps {
  probeHttp: (url: string) => Promise<{ status: number; ok: boolean }>
  readPose: () => Promise<RecentClipPoseSnapshot>
  pauseLive: () => Promise<void>
  resumeLive: () => Promise<void>
  restorePose: (pose: RecentClipPoseSnapshot) => Promise<void>
  openPreview: (url: string, name: string, kind: 'video' | 'image') => { source: string; kind: 'video' | 'image'; name: string }
  releasePreview: (source: string) => void
}

export function createRecentClipController(deps: RecentClipControllerDeps) {
  let pausedForReview = false
  let savedPose: RecentClipPoseSnapshot | null = null
  let activeSource: string | null = null
  let opChain: Promise<unknown> = Promise.resolve()

  function enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = opChain.then(fn, fn)
    opChain = run.catch(() => {})
    return run
  }

  async function probeOrPause(url: string): Promise<{ status: number; ok: boolean }> {
    let probe = await deps.probeHttp(url)
    if (!probe.ok && (probe.status === 401 || probe.status === 403)) {
      if (!pausedForReview) {
        savedPose = await deps.readPose().catch(() => ({ angle: null, zoom: null }))
        await deps.pauseLive()
        pausedForReview = true
      }
      probe = await deps.probeHttp(url)
    }
    return probe
  }

  function open(clip: { path: string; url: string; previewUrl?: string | null; name: string; kind: 'video' | 'photo' }) {
    return enqueue(async () => {
      if (activeSource) {
        deps.releasePreview(activeSource)
        activeSource = null
      }
      const candidates = clip.kind === 'video' && clip.previewUrl && clip.previewUrl !== clip.url
        ? [clip.previewUrl, clip.url]
        : [clip.url]
      const mediaKind: 'video' | 'image' = clip.kind === 'photo' ? 'image' : 'video'
      let lastProbe: { status: number; ok: boolean } = { status: 0, ok: false }
      for (const candidateUrl of candidates) {
        lastProbe = await probeOrPause(candidateUrl)
        if (lastProbe.ok) {
          const opened = deps.openPreview(candidateUrl, clip.name, mediaKind)
          activeSource = opened.source
          return { ...opened, pausedLive: pausedForReview }
        }
      }
      throw new Error(lastProbe.status ? `Camera media unavailable (HTTP ${lastProbe.status})` : 'Camera media unreachable')
    })
  }

  function close(source?: string) {
    return enqueue(async () => {
      const toRelease = source || activeSource
      if (toRelease) {
        deps.releasePreview(toRelease)
        if (toRelease === activeSource) activeSource = null
      }
      if (!pausedForReview) return { resumedLive: false, restoredPose: false }
      const pose = savedPose
      pausedForReview = false
      savedPose = null
      await deps.resumeLive()
      let restoredPose = false
      if (pose && (pose.angle || pose.zoom !== null)) {
        await deps.restorePose(pose).catch(() => {})
        restoredPose = true
      }
      return { resumedLive: true, restoredPose }
    })
  }

  function reset() {
    if (activeSource) deps.releasePreview(activeSource)
    activeSource = null
    pausedForReview = false
    savedPose = null
  }

  return { open, close, reset, isPausedForReview: () => pausedForReview }
}
