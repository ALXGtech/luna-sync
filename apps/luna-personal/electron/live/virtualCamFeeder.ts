import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import * as path from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

export type WebcamOutputPreset = '720p' | '1080p'

export interface WebcamOutputOptions {
  preset: WebcamOutputPreset
  mirrorOutput: boolean
  brightness?: number
  contrast?: number
  saturation?: number
  ilogBoost?: boolean
}

export interface VirtualCamRegistryStatus {
  installed: boolean
  deviceName: string
  platform: string
  dllPath: string | null
  registeredDllPath: string | null
  needsUpdate: boolean
  note: string
}

export interface VirtualCamFeederConfig {
  ffmpegPath: string
  feederPath: string
  ringName?: string
  env?: NodeJS.ProcessEnv
  onError?: (message: string) => void
}

export const LUNASYNC_VCAM_CLSID = '{8D2C6B21-A04F-4B22-AE7C-3B2233445566}'
export const LUNASYNC_VCAM_NAME = 'LunaSync Virtual Camera'
export const VIDEO_INPUT_CATEGORY_CLSID = '{860BB310-5D01-11d0-BD3B-00A0C911CE86}'
export const LUNASYNC_RING_NAME = 'LunaSyncFrames'

export function presetDimensions(preset: WebcamOutputPreset): { width: number; height: number } {
  return preset === '1080p' ? { width: 1920, height: 1080 } : { width: 1280, height: 720 }
}

export function normalizeWebcamOutput(
  patch?: Partial<WebcamOutputOptions>,
  base?: WebcamOutputOptions,
): WebcamOutputOptions {
  const clamp = (v: unknown, lo: number, hi: number, fallback: number) => {
    const n = Number(v)
    return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : fallback
  }
  const cur = base ?? { preset: '720p', mirrorOutput: false, brightness: 0, contrast: 1, saturation: 1, ilogBoost: false }
  return {
    preset: patch?.preset === '1080p' ? '1080p' : patch?.preset === '720p' ? '720p' : cur.preset,
    mirrorOutput: typeof patch?.mirrorOutput === 'boolean' ? patch.mirrorOutput : cur.mirrorOutput,
    brightness: Math.round(clamp(patch?.brightness, -0.5, 0.5, cur.brightness ?? 0) * 100) / 100,
    contrast: Math.round(clamp(patch?.contrast, 0.5, 2.0, cur.contrast ?? 1) * 100) / 100,
    saturation: Math.round(clamp(patch?.saturation, 0.0, 2.0, cur.saturation ?? 1) * 100) / 100,
    ilogBoost: typeof patch?.ilogBoost === 'boolean' ? patch.ilogBoost : (cur.ilogBoost ?? false),
  }
}

/**
 * Aspect-ratio-preserving scale+pad filter matching LunaBridge/FfmpegHevcDecoder.cs (Apache-2.0),
 * with optional horizontal mirror (`hflip`) and eq color adjustment for webcam output.
 */
export function buildVcamFilterGraph(opts: WebcamOutputOptions): string {
  const norm = normalizeWebcamOutput(opts)
  const { width, height } = presetDimensions(norm.preset)
  const parts = [
    `scale=${width}:${height}:force_original_aspect_ratio=decrease:flags=bilinear`,
    `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=black`,
  ]
  if (norm.mirrorOutput) parts.push('hflip')

  const b = (norm.brightness ?? 0) + (norm.ilogBoost ? 0.03 : 0)
  const c = (norm.contrast ?? 1) * (norm.ilogBoost ? 1.24 : 1)
  const s = (norm.saturation ?? 1) * (norm.ilogBoost ? 1.3 : 1)
  if (Math.abs(b) >= 0.005 || Math.abs(c - 1) >= 0.005 || Math.abs(s - 1) >= 0.005) {
    parts.push(`eq=brightness=${b.toFixed(3)}:contrast=${c.toFixed(3)}:saturation=${s.toFixed(3)}`)
  }
  return parts.join(',')
}

export function buildVcamFfmpegArgs(opts: WebcamOutputOptions): string[] {
  return [
    '-hide_banner',
    '-loglevel', 'error',
    '-fflags', 'nobuffer',
    '-flags', 'low_delay',
    '-analyzeduration', '200000',
    '-probesize', '200000',
    '-f', 'hevc',
    '-i', 'pipe:0',
    '-vf', buildVcamFilterGraph(opts),
    '-pix_fmt', 'nv12',
    '-f', 'rawvideo',
    'pipe:1',
  ]
}

function guidToBytesLE(guid: string): Buffer {
  const clean = guid.replace(/[{}]/g, '')
  const parts = clean.split('-')
  if (parts.length !== 5) throw new Error(`Invalid GUID: ${guid}`)
  const out = Buffer.alloc(16)
  out.writeUInt32LE(parseInt(parts[0]!, 16), 0)
  out.writeUInt16LE(parseInt(parts[1]!, 16), 4)
  out.writeUInt16LE(parseInt(parts[2]!, 16), 6)
  const tail = Buffer.from(parts[3]! + parts[4]!, 'hex')
  tail.copy(out, 8)
  return out
}

/**
 * Build DirectShow FilterData REG_BINARY (v2 IFilterMapper2 descriptor, 168 bytes).
 * Declares 1 output capture pin (PIN_CATEGORY_CAPTURE) with NV12, YUY2, and RGB32.
 */
export function buildDirectShowFilterDataHex(): string {
  const buf = Buffer.alloc(168, 0)
  // Header
  buf.writeUInt32LE(2, 0)           // dwVersion = 2
  buf.writeUInt32LE(0x00200000, 4)  // dwMerit = MERIT_DO_NOT_USE
  buf.writeUInt32LE(1, 8)           // cPins = 1
  buf.writeUInt32LE(0, 12)          // reserved

  // Pin 0 ("0pi3")
  buf.write('0pi3', 16, 'ascii')
  buf.writeUInt32LE(0x08, 20)       // REG_PINFLAG_B_OUTPUT
  buf.writeUInt32LE(0, 24)          // cInstances
  buf.writeUInt32LE(3, 28)          // nMediaTypes = 3
  buf.writeUInt32LE(0, 32)          // nMediums
  buf.writeUInt32LE(88, 36)         // clsPinCategory offset

  // MediaType 0: NV12 ("0ty3")
  buf.write('0ty3', 40, 'ascii')
  buf.writeUInt32LE(0, 44)
  buf.writeUInt32LE(104, 48)        // MEDIATYPE_Video
  buf.writeUInt32LE(120, 52)        // MEDIASUBTYPE_NV12

  // MediaType 1: YUY2 ("0ty3")
  buf.write('0ty3', 56, 'ascii')
  buf.writeUInt32LE(0, 60)
  buf.writeUInt32LE(104, 64)        // MEDIATYPE_Video
  buf.writeUInt32LE(136, 68)        // MEDIASUBTYPE_YUY2

  // MediaType 2: RGB32 ("0ty3")
  buf.write('0ty3', 72, 'ascii')
  buf.writeUInt32LE(0, 76)
  buf.writeUInt32LE(104, 80)        // MEDIATYPE_Video
  buf.writeUInt32LE(152, 84)        // MEDIASUBTYPE_RGB32

  // GUID table
  guidToBytesLE('{FB6C4281-0353-11d1-905F-0000C0CC16BA}').copy(buf, 88)  // PIN_CATEGORY_CAPTURE
  guidToBytesLE('{73646976-0000-0010-8000-00AA00389B71}').copy(buf, 104) // MEDIATYPE_Video
  guidToBytesLE('{3231564E-0000-0010-8000-00AA00389B71}').copy(buf, 120) // MEDIASUBTYPE_NV12
  guidToBytesLE('{32595559-0000-0010-8000-00AA00389B71}').copy(buf, 136) // MEDIASUBTYPE_YUY2
  guidToBytesLE('{E436EB7E-524F-11CE-9F53-0020AF0BA770}').copy(buf, 152) // MEDIASUBTYPE_RGB32
  return buf.toString('hex').toUpperCase()
}

function normalizeWinPath(p: string): string {
  return path.resolve(p).toLowerCase()
}

async function runReg(args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('reg.exe', args, { windowsHide: true, timeout: 5000 })
  return stdout
}

/**
 * Per-user HKCU DirectShow COM registration (zero UAC prompt).
 * Never touches HKLM or OBS Virtual Camera entries.
 */
export async function registerVirtualCamUser(dllPath: string): Promise<{ ok: boolean; dllPath: string; error?: string }> {
  if (process.platform !== 'win32') {
    return { ok: false, dllPath, error: 'DirectShow registration is Windows-only.' }
  }
  const resolved = path.resolve(dllPath)
  if (!existsSync(resolved)) {
    return { ok: false, dllPath: resolved, error: `Virtual camera DLL not found: ${resolved}` }
  }

  const clsidKey = `HKCU\\Software\\Classes\\CLSID\\${LUNASYNC_VCAM_CLSID}`
  const inprocKey = `${clsidKey}\\InprocServer32`
  const instKey = `HKCU\\Software\\Classes\\CLSID\\${VIDEO_INPUT_CATEGORY_CLSID}\\Instance\\${LUNASYNC_VCAM_CLSID}`
  const filterDataHex = buildDirectShowFilterDataHex()

  try {
    await runReg(['add', clsidKey, '/ve', '/t', 'REG_SZ', '/d', LUNASYNC_VCAM_NAME, '/f'])
    await runReg(['add', inprocKey, '/ve', '/t', 'REG_SZ', '/d', resolved, '/f'])
    await runReg(['add', inprocKey, '/v', 'ThreadingModel', '/t', 'REG_SZ', '/d', 'Both', '/f'])
    await runReg(['add', instKey, '/v', 'CLSID', '/t', 'REG_SZ', '/d', LUNASYNC_VCAM_CLSID, '/f'])
    await runReg(['add', instKey, '/v', 'FriendlyName', '/t', 'REG_SZ', '/d', LUNASYNC_VCAM_NAME, '/f'])
    await runReg(['add', instKey, '/v', 'Merit', '/t', 'REG_DWORD', '/d', '0x00200000', '/f'])
    await runReg(['add', instKey, '/v', 'FilterData', '/t', 'REG_BINARY', '/d', filterDataHex, '/f'])
    return { ok: true, dllPath: resolved }
  } catch (err) {
    return {
      ok: false,
      dllPath: resolved,
      error: err instanceof Error ? err.message : String(err),
    }
  }
}

export async function unregisterVirtualCamUser(): Promise<void> {
  if (process.platform !== 'win32') return
  const clsidKey = `HKCU\\Software\\Classes\\CLSID\\${LUNASYNC_VCAM_CLSID}`
  const instKey = `HKCU\\Software\\Classes\\CLSID\\${VIDEO_INPUT_CATEGORY_CLSID}\\Instance\\${LUNASYNC_VCAM_CLSID}`
  await runReg(['delete', instKey, '/f']).catch(() => {})
  await runReg(['delete', clsidKey, '/f']).catch(() => {})
}

function parseRegDefaultValue(output: string): string | null {
  for (const line of output.split(/\r?\n/)) {
    const m = /^\s*\(Default\)\s+REG_SZ\s+(.+)$/i.exec(line)
    if (m?.[1]) return m[1].trim()
  }
  return null
}

export async function getVirtualCamStatus(expectedDllPath?: string): Promise<VirtualCamRegistryStatus> {
  const targetDll = expectedDllPath ? path.resolve(expectedDllPath) : null
  const dllExists = targetDll ? existsSync(targetDll) : false

  if (process.platform !== 'win32') {
    return {
      installed: false,
      deviceName: LUNASYNC_VCAM_NAME,
      platform: process.platform,
      dllPath: targetDll,
      registeredDllPath: null,
      needsUpdate: false,
      note: 'DirectShow virtual camera is Windows x64 only. Use OBS Local Stream URL.',
    }
  }

  let registeredPath: string | null = null
  let instanceOk = false

  try {
    const out = await runReg([
      'query',
      `HKCU\\Software\\Classes\\CLSID\\${LUNASYNC_VCAM_CLSID}\\InprocServer32`,
      '/ve',
    ])
    registeredPath = parseRegDefaultValue(out)
  } catch {
    try {
      const out = await runReg(['query', `HKCR\\CLSID\\${LUNASYNC_VCAM_CLSID}\\InprocServer32`, '/ve'])
      registeredPath = parseRegDefaultValue(out)
    } catch {
      registeredPath = null
    }
  }

  try {
    await runReg([
      'query',
      `HKCU\\Software\\Classes\\CLSID\\${VIDEO_INPUT_CATEGORY_CLSID}\\Instance\\${LUNASYNC_VCAM_CLSID}`,
      '/v', 'FriendlyName',
    ])
    instanceOk = true
  } catch {
    try {
      await runReg([
        'query',
        `HKCR\\CLSID\\${VIDEO_INPUT_CATEGORY_CLSID}\\Instance\\${LUNASYNC_VCAM_CLSID}`,
        '/v', 'FriendlyName',
      ])
      instanceOk = true
    } catch {
      instanceOk = false
    }
  }

  const regFileOk = Boolean(registeredPath && existsSync(registeredPath))
  const installed = instanceOk && regFileOk
  const needsUpdate = Boolean(
    dllExists &&
    targetDll &&
    (!installed || !registeredPath || normalizeWinPath(registeredPath) !== normalizeWinPath(targetDll)),
  )

  return {
    installed,
    deviceName: LUNASYNC_VCAM_NAME,
    platform: 'win32',
    dllPath: targetDll,
    registeredDllPath: registeredPath,
    needsUpdate,
    note: installed
      ? 'Select "LunaSync Virtual Camera" in Telegram, Zoom, Discord, Chrome, or OBS.'
      : dllExists
        ? 'DirectShow virtual camera ready to register (zero UAC).'
        : 'Virtual camera binary missing from resources/vcam.',
  }
}

async function killProcessCleanly(proc: ChildProcess | null): Promise<void> {
  if (!proc) return
  try { proc.stdin?.end() } catch { /* ignore */ }
  try { proc.stdin?.destroy() } catch { /* ignore */ }
  try { proc.stdout?.destroy() } catch { /* ignore */ }
  if (proc.exitCode !== null || proc.signalCode !== null) return

  const exitPromise = new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, 600)
    timer.unref()
    proc.once('exit', () => {
      clearTimeout(timer)
      resolve()
    })
  })

  try { proc.kill() } catch { /* ignore */ }
  await exitPromise

  if (proc.exitCode === null && proc.signalCode === null && proc.pid && process.platform === 'win32') {
    await execFileAsync('taskkill.exe', ['/PID', String(proc.pid), '/T', '/F'], {
      windowsHide: true,
      timeout: 3000,
    }).catch(() => {})
  }
}

/**
 * Decodes live Annex-B HEVC frames into raw NV12 via ffmpeg and feeds them into
 * LunaSyncFrameFeeder.exe -> Win32 shared-memory ring "LunaSyncFrames".
 */
export class VirtualCamFeeder {
  private readonly cfg: VirtualCamFeederConfig
  private opts: WebcamOutputOptions = normalizeWebcamOutput()
  private ffmpegProc: ChildProcess | null = null
  private feederProc: ChildProcess | null = null
  private active = false
  private gen = 0
  private codecHeader: Buffer | null = null
  private latestKeyframe: Buffer | null = null

  constructor(cfg: VirtualCamFeederConfig) {
    this.cfg = cfg
  }

  isRunning(): boolean {
    return this.active
  }

  getOptions(): WebcamOutputOptions {
    return { ...this.opts }
  }

  /**
   * Cache VPS/SPS/PPS and latest IDR keyframe continuously (even before start)
   * so start() or reconfigure() recovers video immediately on the next frame.
   */
  pushHevcFrame(frame: Buffer): void {
    if (!frame || frame.length === 0) return

    for (let i = 0; i + 4 < frame.length; i += 1) {
      if (frame[i] !== 0 || frame[i + 1] !== 0) continue
      const step = frame[i + 2] === 1 ? 3 : frame[i + 2] === 0 && frame[i + 3] === 1 ? 4 : 0
      if (!step) continue
      const h = frame[i + step]
      if (h === undefined) break
      const h265 = (h >> 1) & 0x3f
      const h264 = h & 0x1f
      if (h265 === 32 || h265 === 33 || h265 === 34 || h264 === 7 || h264 === 8) {
        this.codecHeader = Buffer.from(frame)
      }
      if ((h265 >= 16 && h265 <= 23) || h264 === 5) {
        this.latestKeyframe = Buffer.from(frame)
      }
      i += step
    }

    if (!this.active) return
    const stdin = this.ffmpegProc?.stdin
    if (stdin && !stdin.destroyed && !this.ffmpegProc?.killed) {
      if (stdin.writableLength <= 4 * 1024 * 1024) {
        stdin.write(frame)
      }
    }
  }

  async start(opts?: Partial<WebcamOutputOptions>): Promise<void> {
    this.opts = normalizeWebcamOutput(opts, this.opts)
    if (this.active && this.ffmpegProc && this.feederProc) {
      return
    }
    await this.spawnPipeline()
  }

  async reconfigure(opts: Partial<WebcamOutputOptions>): Promise<void> {
    const next = normalizeWebcamOutput(opts, this.opts)
    const changed =
      next.preset !== this.opts.preset ||
      next.mirrorOutput !== this.opts.mirrorOutput ||
      next.brightness !== this.opts.brightness ||
      next.contrast !== this.opts.contrast ||
      next.saturation !== this.opts.saturation ||
      next.ilogBoost !== this.opts.ilogBoost
    this.opts = next
    if (!this.active || !changed) return
    await this.spawnPipeline()
  }

  async stop(): Promise<void> {
    this.active = false
    this.gen += 1
    const ff = this.ffmpegProc
    const fd = this.feederProc
    this.ffmpegProc = null
    this.feederProc = null
    await Promise.all([killProcessCleanly(ff), killProcessCleanly(fd)])
  }

  resetCache(): void {
    this.codecHeader = null
    this.latestKeyframe = null
  }

  private async spawnPipeline(): Promise<void> {
    const prevFf = this.ffmpegProc
    const prevFd = this.feederProc
    this.ffmpegProc = null
    this.feederProc = null
    this.active = false
    const myGen = ++this.gen

    await Promise.all([killProcessCleanly(prevFf), killProcessCleanly(prevFd)])
    if (myGen !== this.gen) return

    if (!existsSync(this.cfg.feederPath)) {
      this.cfg.onError?.(`LunaSyncFrameFeeder.exe missing: ${this.cfg.feederPath}`)
      return
    }

    const { width, height } = presetDimensions(this.opts.preset)
    const ringName = this.cfg.ringName ?? LUNASYNC_RING_NAME

    const feeder = spawn(
      this.cfg.feederPath,
      ['--width', String(width), '--height', String(height), '--name', ringName],
      { windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'], env: this.cfg.env },
    )
    const ffmpeg = spawn(
      this.cfg.ffmpegPath,
      buildVcamFfmpegArgs(this.opts),
      { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], env: this.cfg.env },
    )

    feeder.stdin?.on('error', () => { /* ignore EPIPE during teardown */ })
    ffmpeg.stdin?.on('error', () => { /* ignore EPIPE during teardown */ })
    ffmpeg.stdout?.on('error', () => { /* ignore EPIPE during teardown */ })
    feeder.on('error', (err) => this.cfg.onError?.(`FrameFeeder error: ${err.message}`))
    ffmpeg.on('error', (err) => this.cfg.onError?.(`FFmpeg vcam error: ${err.message}`))

    if (ffmpeg.stdout && feeder.stdin) {
      ffmpeg.stdout.pipe(feeder.stdin)
    }

    feeder.once('exit', () => {
      if (this.feederProc === feeder) this.feederProc = null
    })
    ffmpeg.once('exit', () => {
      if (this.ffmpegProc === ffmpeg) this.ffmpegProc = null
    })

    this.feederProc = feeder
    this.ffmpegProc = ffmpeg
    this.active = true

    if (this.codecHeader && this.codecHeader !== this.latestKeyframe) {
      ffmpeg.stdin?.write(this.codecHeader)
    }
    if (this.latestKeyframe) {
      ffmpeg.stdin?.write(this.latestKeyframe)
    }
  }
}
