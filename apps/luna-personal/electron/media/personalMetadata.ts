import { lstat, open, realpath } from 'node:fs/promises'
import path from 'node:path'
import {
  decodeRecord1,
  parseExposureTrack,
  parseTrailerIndex,
  trailerEntries,
} from './personalMetadataTrailer.ts'

const FAST_TAIL_BYTES = 64 * 1024
const FALLBACK_TAIL_BYTES = 4 * 1024 * 1024
const MAX_EXPOSURE_READ_BYTES = 512 * 1024
const EXPOSURE_SAMPLE_BYTES = 18 * 1024 // Exact multiple of 18-byte exposure records.

// Personal folder listings contain immediate children, never proxies or subfolders.
export async function galleryOriginal(root: string | undefined, id: string) {
  if (!root || typeof id !== 'string' || !path.isAbsolute(id) || path.relative(root, id) !== path.basename(id)) return null
  if (!/\.(mp4|jpe?g|png|heic|heif|webp|avif|tiff?)$/i.test(id) || /^(?:LRV_|\.)/i.test(path.basename(id))) return null
  if (!(await lstat(id)).isFile()) return null
  const actual = await realpath(id)
  return path.dirname(actual) === await realpath(root) ? actual : null
}

async function fetchExactRange(url: string, start: number, length: number, expectedSize: number, signal: AbortSignal): Promise<Buffer | null> {
  if (length <= 0 || start < 0 || start + length > expectedSize) return null
  const end = start + length - 1
  const response = await fetch(url, {
    headers: { Range: `bytes=${start}-${end}`, 'Accept-Encoding': 'identity' },
    redirect: 'error',
    signal,
  })
  if (
    response.status !== 206 ||
    response.headers.get('content-range') !== `bytes ${start}-${end}/${expectedSize}` ||
    response.headers.get('content-length') !== String(length) ||
    (response.headers.get('content-encoding') ?? 'identity') !== 'identity' ||
    !response.body
  ) {
    return null
  }
  const reader = response.body.getReader()
  const out = Buffer.alloc(length)
  let offset = 0
  while (offset < length) {
    const { value, done } = await reader.read()
    if (done || offset + value.length > length) return null
    out.set(value, offset)
    offset += value.length
  }
  return out
}

async function readRemoteExposure(url: string, rec: { fileOffset: number; size: number }, fileSize: number, signal: AbortSignal) {
  if (rec.size < 18) return null
  if (rec.size <= MAX_EXPOSURE_READ_BYTES) {
    const buf = await fetchExactRange(url, rec.fileOffset, rec.size, fileSize, signal)
    return buf ? parseExposureTrack(buf) : null
  }
  // For very long clips (> 30 min), sample start, middle, and end (18-byte aligned).
  const stride = 18
  const sampleLen = Math.floor(EXPOSURE_SAMPLE_BYTES / stride) * stride
  const midOffset = Math.floor((rec.size / 2 - sampleLen / 2) / stride) * stride
  const endOffset = Math.floor((rec.size - sampleLen) / stride) * stride
  const parts = await Promise.all([
    fetchExactRange(url, rec.fileOffset, sampleLen, fileSize, signal),
    fetchExactRange(url, rec.fileOffset + midOffset, sampleLen, fileSize, signal),
    fetchExactRange(url, rec.fileOffset + endOffset, sampleLen, fileSize, signal),
  ])
  const valid = parts.filter((b): b is Buffer => b !== null)
  return valid.length ? parseExposureTrack(Buffer.concat(valid)) : null
}

function readTrailer(tail: Buffer, size: number) {
  const entries = trailerEntries(tail, size)
  if (!entries.some(e => e.key === 'ColorProfile' || e.key === 'GammaMode') && tail.includes('Insta360') && tail.includes('I_Log')) {
    entries.push({ key: 'ColorProfile', value: 'I-Log' })
  }
  return entries
}

async function indexedTailWithSize(url: string, size: number | null): Promise<{ entries: { key: string; value: string }[]; size: number | null }> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 5000)
  try {
    if (size == null) {
      const probe = await fetch(url, { headers: { Range: 'bytes=0-0', 'Accept-Encoding': 'identity' }, redirect: 'error', signal: controller.signal })
      try {
        const match = /^bytes 0-0\/(\d+)$/.exec(probe.headers.get('content-range') ?? '')
        if (probe.status !== 206 || !match || probe.headers.get('content-length') !== '1') return { entries: [], size: null }
        size = Number(match[1])
      } finally {
        await probe.body?.cancel()
      }
    }
    if (!Number.isSafeInteger(size) || size < 2) return { entries: [], size }
    const maxAllowed = Math.min(Math.floor(size / 2), FALLBACK_TAIL_BYTES)
    const fastLen = Math.min(maxAllowed, FAST_TAIL_BYTES)
    const fastStart = size - fastLen
    const tail = await fetchExactRange(url, fastStart, fastLen, size, controller.signal)
    if (!tail) return { entries: [], size }

    const idx = parseTrailerIndex(tail, size)
    if (idx?.indexed) {
      const rec1 = idx.records.get(1)
      if (!rec1) return { entries: [], size }
      let rec1Buf: Buffer | null = null
      const r1InTail = rec1.fileOffset - fastStart
      if (r1InTail >= 0 && r1InTail + rec1.size <= tail.length) {
        rec1Buf = tail.subarray(r1InTail, r1InTail + rec1.size)
      } else if (rec1.size <= FALLBACK_TAIL_BYTES) {
        rec1Buf = await fetchExactRange(url, rec1.fileOffset, rec1.size, size, controller.signal)
      }
      if (!rec1Buf) return { entries: [], size }

      let exp = null
      const rec4 = idx.records.get(4)
      if (rec4) {
        const r4InTail = rec4.fileOffset - fastStart
        if (r4InTail >= 0 && r4InTail + rec4.size <= tail.length) {
          exp = parseExposureTrack(tail.subarray(r4InTail, r4InTail + rec4.size))
        } else {
          exp = await readRemoteExposure(url, rec4, size, controller.signal).catch(() => null)
        }
      }
      try {
        return { entries: decodeRecord1(rec1Buf, exp), size }
      } catch {
        return { entries: [], size }
      }
    }

    const fastEntries = readTrailer(tail, size)
    if (fastEntries.length || fastLen >= maxAllowed) return { entries: fastEntries, size }

    // Non-indexed (v2) trailer larger than 64 KB: fall back to up to 4 MB tail.
    const fullTail = await fetchExactRange(url, size - maxAllowed, maxAllowed, size, controller.signal)
    return { entries: fullTail ? readTrailer(fullTail, size) : [], size }
  } finally {
    controller.abort()
    clearTimeout(timer)
  }
}

// Never request an entire file, follow redirects, or consume a non-range response.
export async function cameraTrailer(url: string, name: string, size: number | null) {
  if (!/^VID_[\w-]+\.mp4$/i.test(name) || url !== `http://192.168.42.1/storage_internal/DCIM/Camera01/${name}`) return []
  return (await indexedTailWithSize(url, size)).entries
}

const shootingKeys = ['CameraMode', 'ISO', 'Shutter', 'ExposureMode', 'EV', 'WhiteBalance', 'LUT', 'GammaMode', 'ColorProfile']

export async function cameraCaptureGroups(file: {
  sourceUrl: string
  name: string
  bytes: number | null
  verifiedPreviewPair?: boolean
  previewUrl?: string | null
  previewName?: string | null
}) {
  const base = 'http://192.168.42.1/storage_internal/DCIM/Camera01/'
  const validOriginal = /^VID_[\w-]+\.mp4$/i.test(file.name) && file.sourceUrl === base + file.name
  const primaryResult = validOriginal
    ? await indexedTailWithSize(file.sourceUrl, file.bytes).catch(() => ({ entries: [] as { key: string; value: string }[], size: file.bytes }))
    : { entries: [] as { key: string; value: string }[], size: file.bytes }
  const primary = primaryResult.entries
  if (file.bytes == null && primaryResult.size != null) file.bytes = primaryResult.size
  const groups = primary.length ? [{ name: 'Original: camera trailer', entries: primary }] : []
  const missing = shootingKeys.filter(k => !primary.some(e => e.key === k))
  const match = /^VID_([\w-]+)\.mp4$/i.exec(file.name)
  if (!missing.length || !match || file.sourceUrl !== base + file.name || !file.verifiedPreviewPair || !file.previewName || file.previewUrl !== base + file.previewName || file.previewName.toLowerCase() !== `lrv_${match[1]}.lrv`.toLowerCase()) {
    return groups
  }
  const extra = (await indexedTailWithSize(file.previewUrl, null).catch(() => ({ entries: [] }))).entries.filter(e => missing.includes(e.key))
  if (extra.length) groups.push({ name: 'LRV: supplementary shooting tags', entries: extra })
  return groups
}

export async function localTrailer(local: string) {
  const handle = await open(local, 'r')
  try {
    const { size } = await handle.stat()
    if (size < 78) return []
    const fastLen = Math.min(size, FAST_TAIL_BYTES)
    const fastStart = size - fastLen
    const tail = Buffer.alloc(fastLen)
    const { bytesRead } = await handle.read(tail, 0, fastLen, fastStart)
    if (bytesRead !== fastLen) return []

    const idx = parseTrailerIndex(tail, size)
    if (idx?.indexed) {
      const rec1 = idx.records.get(1)
      if (!rec1 || rec1.size > FALLBACK_TAIL_BYTES) return []
      let rec1Buf: Buffer
      const r1InTail = rec1.fileOffset - fastStart
      if (r1InTail >= 0 && r1InTail + rec1.size <= tail.length) {
        rec1Buf = tail.subarray(r1InTail, r1InTail + rec1.size)
      } else {
        rec1Buf = Buffer.alloc(rec1.size)
        const r = await handle.read(rec1Buf, 0, rec1.size, rec1.fileOffset)
        if (r.bytesRead !== rec1.size) return []
      }

      let exp = null
      const rec4 = idx.records.get(4)
      if (rec4 && rec4.size >= 18) {
        const r4InTail = rec4.fileOffset - fastStart
        if (r4InTail >= 0 && r4InTail + rec4.size <= tail.length) {
          exp = parseExposureTrack(tail.subarray(r4InTail, r4InTail + rec4.size))
        } else if (rec4.size <= 4 * 1024 * 1024) {
          const buf4 = Buffer.alloc(rec4.size)
          const r = await handle.read(buf4, 0, rec4.size, rec4.fileOffset)
          if (r.bytesRead === rec4.size) exp = parseExposureTrack(buf4)
        } else {
          // Sample start, middle, end for giant local files.
          const stride = 18
          const sampleLen = Math.floor(EXPOSURE_SAMPLE_BYTES / stride) * stride
          const chunks: Buffer[] = []
          for (const offset of [0, Math.floor((rec4.size / 2 - sampleLen / 2) / stride) * stride, Math.floor((rec4.size - sampleLen) / stride) * stride]) {
            const b = Buffer.alloc(sampleLen)
            const r = await handle.read(b, 0, sampleLen, rec4.fileOffset + offset)
            if (r.bytesRead > 0) chunks.push(b.subarray(0, r.bytesRead))
          }
          if (chunks.length) exp = parseExposureTrack(Buffer.concat(chunks))
        }
      }
      try {
        return decodeRecord1(rec1Buf, exp)
      } catch {
        return []
      }
    }

    const fastEntries = readTrailer(tail, size)
    if (fastEntries.length || size <= FAST_TAIL_BYTES) return fastEntries

    const fullLen = Math.min(size, FALLBACK_TAIL_BYTES)
    const fullTail = Buffer.alloc(fullLen)
    const r2 = await handle.read(fullTail, 0, fullLen, size - fullLen)
    return r2.bytesRead === fullLen ? readTrailer(fullTail, size) : []
  } finally {
    await handle.close()
  }
}

const PHOTO_HEAD_BYTES = 256 * 1024

export async function cameraPhotoMetadataFromUrl(url: string, initialSize: number | null) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 5000)
  try {
    let size = initialSize
    if (size == null) {
      const probe = await fetch(url, { headers: { Range: 'bytes=0-0', 'Accept-Encoding': 'identity' }, redirect: 'error', signal: controller.signal })
      try {
        const match = /^bytes 0-0\/(\d+)$/.exec(probe.headers.get('content-range') ?? '')
        if (probe.status !== 206 || !match || probe.headers.get('content-length') !== '1') return { groups: [], size: null }
        size = Number(match[1])
      } finally {
        await probe.body?.cancel()
      }
    }
    if (!Number.isSafeInteger(size) || size < 4) return { groups: [], size }
    const headLen = Math.min(size, PHOTO_HEAD_BYTES)
    const tailLen = Math.min(size, FAST_TAIL_BYTES)
    const tailStart = size - tailLen
    const [head, tail] = await Promise.all([
      fetchExactRange(url, 0, headLen, size, controller.signal),
      tailStart === 0 && tailLen === headLen ? Promise.resolve(null) : fetchExactRange(url, tailStart, tailLen, size, controller.signal),
    ])
    const groups: { name: string; entries: { key: string; value: string }[] }[] = [
      { name: 'File', entries: [{ key: 'size', value: String(size) }] },
    ]
    if (head) {
      try {
        const { default: exifr } = await import('exifr')
        const parsed = await exifr.parse(head, {
          mergeOutput: false, tiff: true, ifd1: true, exif: true, gps: true,
          interop: true, xmp: true, icc: true, jfif: true, ihdr: true,
        })
        for (const [groupName, tags] of Object.entries(parsed ?? {})) {
          if (!tags || typeof tags !== 'object') continue
          groups.push({
            name: groupName,
            entries: Object.entries(tags).map(([key, v]) => ({
              key,
              value: ArrayBuffer.isView(v) ? `Binary (${v.byteLength} bytes)` : v instanceof Date ? v.toISOString() : String(v),
            })),
          })
        }
      } catch { /* Header EXIF is optional; size and trailer remain valid. */ }
    }
    const tailBuf = tail ?? head
    if (tailBuf) {
      const trailer = readTrailer(tailBuf, size)
      if (trailer.length) groups.push({ name: 'Camera trailer', entries: trailer })
    }
    return { groups, size }
  } finally {
    controller.abort()
    clearTimeout(timer)
  }
}

export async function cameraPhotoMetadata(file: { sourceUrl: string; name: string; bytes: number | null }) {
  const base = 'http://192.168.42.1/storage_internal/DCIM/Camera01/'
  if (!/^[\w-]+\.(?:jpe?g|png|webp|heic|heif|tiff?)$/i.test(file.name) || file.sourceUrl !== base + file.name) {
    return { groups: [], size: file.bytes }
  }
  const result = await cameraPhotoMetadataFromUrl(file.sourceUrl, file.bytes).catch(() => ({ groups: [], size: file.bytes }))
  if (file.bytes == null && result.size != null) file.bytes = result.size
  return result
}
