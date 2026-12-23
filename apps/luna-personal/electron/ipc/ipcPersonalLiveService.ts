import { app, ipcMain, type IpcMainInvokeEvent } from 'electron'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { IpcContext } from './context'
import {
  closePersonalRecentClipPreview,
  deletePersonalRecentClip,
  getPersonalGimbalPresets,
  getPersonalLastShootingState,
  getPersonalLiveDriverStatus,
  getPersonalLiveNetworkAdvice,
  getPersonalLiveStatus,
  getPersonalLiveWebcamOutput,
  listPersonalRecentClips,
  openPersonalRecentClipPreview,
  probePersonalRecentClipMeta,
  registerPersonalLiveDriver,
  resumePersonalLastPosition,
  savePersonalGimbalPreset,
  savePersonalLastShootingState,
  sendPersonalLiveCommand,
  setPersonalLiveCloseOtherClients,
  setPersonalLiveWebcamOutput,
  startPersonalLive,
  stopAllPersonalLive,
  stopPersonalLive,
  subscribePersonalLiveStatus,
} from '../live/personalLiveService'
import type { LiveCommandRequest, LiveConsumer } from '../live/liveSessionOwner'
import type { WebcamOutputOptions } from '../live/virtualCamFeeder'

function assertTrusted(e: IpcMainInvokeEvent): void {
  const page = pathToFileURL(join(app.getAppPath(), 'dist/index.html')).href
  if (e.sender.isDestroyed() || e.senderFrame !== e.sender.mainFrame || e.senderFrame?.url.split('#')[0] !== page) {
    throw new Error('Unexpected window')
  }
}

function parseConsumer(raw: unknown): LiveConsumer {
  if (raw === 'webcam' || raw === 'shooting') return raw
  throw new Error('Invalid live consumer')
}

export function register(ctx: IpcContext): void {
  setPersonalLiveCloseOtherClients(() => {
    for (const c of ctx.clients.values()) {
      try { c.close() } catch { /* ignore */ }
    }
    ctx.clients.clear()
  })

  subscribePersonalLiveStatus((status) => {
    const win = ctx.win
    if (win && !win.isDestroyed()) {
      win.webContents.send('personal:liveStatusChanged', status)
    }
  })

  ipcMain.handle('personal:liveStatus', (e) => {
    assertTrusted(e)
    return getPersonalLiveStatus()
  })

  ipcMain.handle('personal:liveStart', (e, consumer: unknown) => {
    assertTrusted(e)
    return startPersonalLive(parseConsumer(consumer))
  })

  ipcMain.handle('personal:liveStop', (e, consumer: unknown) => {
    assertTrusted(e)
    return stopPersonalLive(parseConsumer(consumer))
  })

  ipcMain.handle('personal:liveStopAll', (e) => {
    assertTrusted(e)
    return stopAllPersonalLive()
  })

  ipcMain.handle('personal:liveCommand', (e, req: unknown) => {
    assertTrusted(e)
    if (!req || typeof req !== 'object' || typeof (req as { type?: unknown }).type !== 'string') {
      throw new Error('Invalid live command')
    }
    return sendPersonalLiveCommand(req as LiveCommandRequest)
  })

  ipcMain.handle('personal:liveDriverStatus', (e) => {
    assertTrusted(e)
    return getPersonalLiveDriverStatus()
  })

  ipcMain.handle('personal:liveNetworkAdvice', (e) => {
    assertTrusted(e)
    return getPersonalLiveNetworkAdvice()
  })

  ipcMain.handle('personal:liveRegisterDriver', (e) => {
    assertTrusted(e)
    return registerPersonalLiveDriver()
  })

  ipcMain.handle('personal:liveGetWebcamOutput', (e) => {
    assertTrusted(e)
    return getPersonalLiveWebcamOutput()
  })

  ipcMain.handle('personal:liveSetWebcamOutput', (e, raw: unknown) => {
    assertTrusted(e)
    const patch: Partial<WebcamOutputOptions> = {}
    if (raw && typeof raw === 'object') {
      const obj = raw as Record<string, unknown>
      if (obj.preset === '720p' || obj.preset === '1080p') patch.preset = obj.preset
      if (typeof obj.mirrorOutput === 'boolean') patch.mirrorOutput = obj.mirrorOutput
      if (typeof obj.brightness === 'number') patch.brightness = obj.brightness
      if (typeof obj.contrast === 'number') patch.contrast = obj.contrast
      if (typeof obj.saturation === 'number') patch.saturation = obj.saturation
      if (typeof obj.ilogBoost === 'boolean') patch.ilogBoost = obj.ilogBoost
    }
    return setPersonalLiveWebcamOutput(patch)
  })

  ipcMain.handle('personal:liveGetGimbalPresets', (e) => {
    assertTrusted(e)
    return getPersonalGimbalPresets()
  })

  ipcMain.handle('personal:liveSaveGimbalPreset', (e, slot: unknown, angle: unknown) => {
    assertTrusted(e)
    if (slot !== 'A' && slot !== 'B' && slot !== 'C') throw new Error('Invalid gimbal preset slot')
    const val = angle && typeof angle === 'object'
      ? { pitch: Number((angle as { pitch?: unknown }).pitch), yaw: Number((angle as { yaw?: unknown }).yaw) }
      : null
    return savePersonalGimbalPreset(slot, val)
  })

  ipcMain.handle('personal:liveGetLastShootingState', (e) => {
    assertTrusted(e)
    return getPersonalLastShootingState()
  })

  ipcMain.handle('personal:liveSaveLastShootingState', (e) => {
    assertTrusted(e)
    return savePersonalLastShootingState()
  })

  ipcMain.handle('personal:liveResumeLastPosition', (e) => {
    assertTrusted(e)
    return resumePersonalLastPosition()
  })

  ipcMain.handle('personal:liveListRecentClips', (e) => {
    assertTrusted(e)
    return listPersonalRecentClips()
  })

  ipcMain.handle('personal:liveProbeRecentClipMeta', (e, raw: unknown) => {
    assertTrusted(e)
    if (!raw || typeof raw !== 'object') {
      return { bytes: null, duration: null, thumbnailUrl: null, authBlocked: false }
    }
    const obj = raw as Record<string, unknown>
    const clipPath = typeof obj.path === 'string' ? obj.path : ''
    const url = typeof obj.url === 'string' ? obj.url : ''
    const previewUrl = typeof obj.previewUrl === 'string' && /^https?:\/\//i.test(obj.previewUrl) ? obj.previewUrl : null
    const name = typeof obj.name === 'string' ? obj.name : ''
    const kind = obj.kind === 'photo' ? 'photo' : (obj.kind === 'video' ? 'video' : null)
    if (!clipPath || !url || !name || !kind) {
      return { bytes: null, duration: null, thumbnailUrl: null, authBlocked: false }
    }
    return probePersonalRecentClipMeta({
      path: clipPath,
      url,
      previewUrl,
      name,
      kind,
      verifiedPreviewPair: obj.verifiedPreviewPair === true,
    })
  })

  ipcMain.handle('personal:liveOpenRecentClip', (e, raw: unknown) => {
    assertTrusted(e)
    if (!raw || typeof raw !== 'object') throw new Error('Invalid recent clip')
    const obj = raw as Record<string, unknown>
    const clipPath = typeof obj.path === 'string' ? obj.path : ''
    const url = typeof obj.url === 'string' ? obj.url : ''
    const previewUrl = typeof obj.previewUrl === 'string' && /^https?:\/\//i.test(obj.previewUrl) ? obj.previewUrl : null
    const name = typeof obj.name === 'string' ? obj.name : ''
    const kind = obj.kind === 'photo' ? 'photo' : (obj.kind === 'video' ? 'video' : null)
    if (!clipPath || !url || !name || !kind) throw new Error('Invalid recent clip')
    return openPersonalRecentClipPreview(e.sender, { path: clipPath, url, previewUrl, name, kind })
  })

  ipcMain.handle('personal:liveCloseRecentClip', (e, source: unknown) => {
    assertTrusted(e)
    return closePersonalRecentClipPreview(typeof source === 'string' ? source : undefined)
  })

  ipcMain.handle('personal:liveDeleteRecentClip', (e, cameraPath: unknown) => {
    assertTrusted(e)
    if (typeof cameraPath !== 'string') throw new Error('Invalid clip path')
    return deletePersonalRecentClip(cameraPath)
  })
}
