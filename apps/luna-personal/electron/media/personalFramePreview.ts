import { randomUUID } from 'node:crypto'
import type { LunaFile } from '../../src/shared/types'
import { probeFrameIndex } from './personalFrameIndex.ts'
import type { WebContents } from 'electron'
import { contentTypeForName, serveRange } from './personalRange.ts'

const camera = new Map<string, LunaFile>()
export function indexFrameCamera(files: LunaFile[]) {
  for (const preview of streams.values()) preview.lease.controller.abort()
  camera.clear()
  for (const file of files) if (/^https?:\/\//i.test(file.sourceUrl || file.url)) camera.set(file.id, file)
}
const folder = new Map<string, LunaFile>()
export function indexFrameFolder(files: LunaFile[]) {
  folder.clear()
  for (const file of files) if (/\.mp4$/i.test(file.name)) folder.set(file.id, file)
}
export function cameraCatalogFile(id: string) {
  return camera.get(id)
}
export function framePreviewFile(id: string, quality: 'proxy' | 'original') {
  const file = folder.get(id) ?? camera.get(id)
  if (!file || !/\.mp4$/i.test(file.name) || (quality === 'proxy' && !/^https?:\/\//i.test(file.previewUrl ?? ''))) throw Error('Video is not in the preview catalog')
  return file
}

type Lease = { token: string; cachedPath?: string; controller: AbortController; index?: Promise<number[]> }
type StreamEntry = { owner: WebContents; lease: Lease; url: string; contentType: string; smartJpegStill: boolean; failure?: string }
const streams = new Map<string, StreamEntry>()
export function openCameraPreviewUrl(
  owner: WebContents,
  url: string,
  name: string,
  lease: Lease,
  kind: 'video' | 'image' = 'image',
) {
  lease.controller.signal.throwIfAborted()
  if (owner.isDestroyed() || !/^https?:\/\//i.test(url)) throw Error('Preview changed')
  const source = `luna-preview://media/${lease.token}`
  const contentType = kind === 'video' ? 'video/mp4' : contentTypeForName(name)
  const smartJpegStill = kind === 'image' && /\.jpe?g$/i.test(name)
  const close = () => lease.controller.abort()
  owner.once('destroyed', close)
  owner.once('render-process-gone', close)
  streams.set(source, { owner, lease, url, contentType, smartJpegStill })
  lease.controller.signal.addEventListener('abort', () => {
    streams.delete(source)
    owner.removeListener('destroyed', close)
    owner.removeListener('render-process-gone', close)
  }, { once: true })
  return { source, cachedPath: null, name, fileName: name, kind }
}
export function openCameraPreview(owner: WebContents, file: LunaFile, lease: Lease, quality: 'original' | 'proxy' | 'photo' = 'original') {
  lease.controller.signal.throwIfAborted()
  const proxy = quality === 'proxy'
  const url = proxy ? (file.previewUrl ?? '') : (file.sourceUrl || file.url)
  const name = proxy ? (file.previewName || file.name) : file.name
  if (owner.isDestroyed() || camera.get(file.id) !== file || !/^https?:\/\//i.test(url)) throw Error('Preview changed')
  const kind: 'video' | 'image' = quality === 'photo' || file.kind === 'image' ? 'image' : 'video'
  return openCameraPreviewUrl(owner, url, name, lease, kind)
}
export function releaseCameraPreview(owner: WebContents, source: string) {
  const stream = streams.get(source)
  if (stream?.owner === owner) {stream.lease.controller.abort();return stream.failure}
  return 'Camera preview changed'
}
export async function handleCameraPreview(request: Request) {
  const stream = streams.get(request.url)
  return stream
    ? serveRange(
      request,
      stream.url,
      stream.lease.controller.signal,
      reason => { stream.failure = reason },
      { contentType: stream.contentType, smartJpegStill: stream.smartJpegStill },
    )
    : new Response(null, {status: 404})
}
const active = new WeakMap<object, Lease>()
export function beginFramePreview(owner: object): Lease {
  active.get(owner)?.controller.abort()
  const lease = { token: randomUUID(), controller: new AbortController() }
  active.set(owner, lease)
  return lease
}
const activePhotos = new WeakMap<object, Lease[]>()
export function beginPhotoPreview(owner: object, maxConcurrent = 4): Lease {
  const limit = Math.max(1, maxConcurrent)
  let existing = activePhotos.get(owner)
  if (!existing) {
    existing = []
    activePhotos.set(owner, existing)
  }
  const list = existing
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i].controller.signal.aborted) list.splice(i, 1)
  }
  while (list.length >= limit) {
    list.shift()?.controller.abort()
  }
  const lease: Lease = { token: randomUUID(), controller: new AbortController() }
  list.push(lease)
  lease.controller.signal.addEventListener('abort', () => {
    const idx = list.indexOf(lease)
    if (idx >= 0) list.splice(idx, 1)
  }, { once: true })
  return lease
}
export function frameTimes(owner: object, token: string, binary: string) {
  const lease = active.get(owner)
  if (!lease?.cachedPath || lease.token !== token) throw Error('Preview changed')
  return lease.index ??= probeFrameIndex(binary, lease.cachedPath, lease.controller.signal)
}
