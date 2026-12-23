import {open, stat} from 'node:fs/promises'
import http from 'node:http'
import https from 'node:https'
import exifr from 'exifr'

type RangeReader = (offset: number, length: number) => Promise<Buffer>

const REMOTE_RANGE_LIMIT = 24
const REMOTE_TIMEOUT_MS = 4500
const REMOTE_INITIAL_BYTES = 64

export function parseFfmpegDuration(stderr: string): number | undefined {
  if (typeof stderr !== 'string' || !stderr) return undefined
  const match = /Duration:\s*(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/i.exec(stderr)
  if (!match) return undefined
  const hours = Number(match[1])
  const minutes = Number(match[2])
  const seconds = Number(match[3])
  if (!Number.isFinite(hours) || !Number.isFinite(minutes) || !Number.isFinite(seconds)) return undefined
  if (minutes >= 60 || seconds >= 60) return undefined
  const total = hours * 3600 + minutes * 60 + seconds
  return Number.isFinite(total) && total > 0 ? total : undefined
}

// Seek across mdat rather than decoding video or spawning a probe for each listing row.
async function walkMp4Info(readAt: RangeReader, size: number, wantDuration = false) {
  let remaining = 512, movie: string | null = null, stream: string | null = null
  let duration: number | undefined
  let movieHeader = false
  async function boxes(start: number, end: number, parent: string) {
    for (let pos = start; !(wantDuration ? movieHeader : stream) && pos + 8 <= end && remaining-- > 0;) {
      const hdr = await readAt(pos, 8)
      if (hdr.length < 8) break
      const type = hdr.toString('ascii', 4, 8)
      let length = hdr.readUInt32BE(0), header = 8
      if (length === 1) {
        if (pos + 16 > end) break
        const ext = await readAt(pos + 8, 8)
        if (ext.length < 8) break
        const big = ext.readBigUInt64BE(0)
        if (big > BigInt(Number.MAX_SAFE_INTEGER)) break
        length = Number(big); header = 16
      } else if (!length) length = end - pos
      if (length < header || length > end - pos) break
      const body = pos + header, next = pos + length
      if ((parent === '' && type === 'moov') || (!wantDuration && ((parent === 'moov' && type === 'trak') || (parent === 'trak' && type === 'mdia')))) {
        await boxes(body, next, type)
      } else if ((parent === 'moov' && type === 'mvhd') || (parent === 'mdia' && type === 'mdhd')) {
        const data = await readAt(body, Math.min(wantDuration ? 32 : 12, next - body))
        const read = data.length
        if (wantDuration && type === 'mvhd') {
          movieHeader = true
          const v0 = read >= 20 && data[0] === 0, v1 = read >= 32 && data[0] === 1
          const scale = v0 ? data.readUInt32BE(12) : v1 ? data.readUInt32BE(20) : 0
          const ticks = v0 ? BigInt(data.readUInt32BE(16)) : v1 ? data.readBigUInt64BE(24) : 0n
          const unknown = v0 ? 0xffffffffn : 0xffffffffffffffffn
          if (scale > 0 && ticks > 0n && ticks !== unknown && ticks <= BigInt(Number.MAX_SAFE_INTEGER)) {
            const candidate = Number(ticks) / scale
            if (Number.isFinite(candidate) && candidate > 0) duration = candidate
          }
        }
        const seconds = read >= 8 && data[0] === 0 ? data.readUInt32BE(4) : read >= 12 && data[0] === 1 ? Number(data.readBigUInt64BE(4)) : 0
        const date = new Date((seconds - 2082844800) * 1000)
        if (seconds && Number.isFinite(date.getTime())) {
          if (type === 'mdhd') stream = date.toISOString(); else movie = date.toISOString()
        }
      }
      pos = next
    }
  }
  await boxes(0, size, '')
  return {date: stream ?? movie, duration}
}

async function mp4Info(path: string, size: number, wantDuration = false) {
  const file = await open(path, 'r')
  const buf = Buffer.alloc(32)
  const readAt: RangeReader = async (offset, length) => {
    const {bytesRead} = await file.read(buf, 0, Math.min(length, buf.length), offset)
    return buf.subarray(0, bytesRead)
  }
  try { return await walkMp4Info(readAt, size, wantDuration) } finally { await file.close() }
}

export async function remoteMp4Duration(url: string, signal?: AbortSignal): Promise<number | undefined> {
  let parsed: URL
  try { parsed = new URL(url) } catch { return undefined }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined
  if (signal?.aborted) return undefined

  const transport = parsed.protocol === 'https:' ? https : http
  const deadline = Date.now() + REMOTE_TIMEOUT_MS
  let requests = 0
  let knownSize: number | undefined
  let aborted = false
  let activeReq: http.ClientRequest | null = null
  let cached: {start: number; buf: Buffer} | null = null

  const onAbort = () => {
    aborted = true
    activeReq?.destroy()
  }
  const timer = setTimeout(onAbort, REMOTE_TIMEOUT_MS)
  timer.unref?.()
  signal?.addEventListener('abort', onAbort, {once: true})

  function fetchRange(offset: number, length: number): Promise<{buf: Buffer; totalSize: number} | null> {
    if (aborted || signal?.aborted || requests >= REMOTE_RANGE_LIMIT || length <= 0) return Promise.resolve(null)
    if (knownSize !== undefined && offset >= knownSize) return Promise.resolve(null)
    const remainingMs = deadline - Date.now()
    if (remainingMs <= 0) { aborted = true; return Promise.resolve(null) }
    const end = knownSize !== undefined ? Math.min(knownSize - 1, offset + length - 1) : offset + length - 1
    requests += 1

    return new Promise((resolve) => {
      let settled = false
      const settle = (value: {buf: Buffer; totalSize: number} | null) => {
        if (settled) return
        settled = true
        if (activeReq === req) activeReq = null
        resolve(value)
      }
      const req = transport.get(
        parsed,
        {
          agent: false,
          headers: {
            Range: `bytes=${offset}-${end}`,
            'Accept-Encoding': 'identity',
          },
        },
        (res) => {
          if (res.statusCode !== 206) {
            res.destroy()
            settle(null)
            return
          }
          const encoding = String(res.headers['content-encoding'] ?? 'identity').toLowerCase()
          if (encoding !== 'identity') {
            res.destroy()
            settle(null)
            return
          }
          const contentRange = String(res.headers['content-range'] ?? '')
          const match = /^bytes (\d+)-(\d+)\/(\d+)$/i.exec(contentRange)
          if (!match) {
            res.destroy()
            settle(null)
            return
          }
          const start = Number(match[1])
          const respEnd = Number(match[2])
          const totalSize = Number(match[3])
          if (
            !Number.isSafeInteger(start)
            || !Number.isSafeInteger(respEnd)
            || !Number.isSafeInteger(totalSize)
            || totalSize <= 0
            || start !== offset
            || respEnd < start
            || respEnd >= totalSize
            || respEnd > end
            || (knownSize !== undefined && totalSize !== knownSize)
          ) {
            res.destroy()
            settle(null)
            return
          }
          const expected = respEnd - start + 1
          const chunks: Buffer[] = []
          let received = 0
          res.on('data', (chunk: Buffer) => {
            if (aborted || signal?.aborted) {
              res.destroy()
              settle(null)
              return
            }
            received += chunk.length
            if (received > expected) {
              res.destroy()
              settle(null)
              return
            }
            chunks.push(chunk)
          })
          res.on('end', () => {
            if (aborted || signal?.aborted || received !== expected) {
              settle(null)
              return
            }
            settle({buf: Buffer.concat(chunks, expected), totalSize})
          })
          res.on('error', () => settle(null))
          res.on('close', () => settle(null))
        },
      )
      activeReq = req
      req.setTimeout(remainingMs, () => {
        req.destroy()
        settle(null)
      })
      req.on('error', () => settle(null))
      if (aborted || signal?.aborted) req.destroy()
    })
  }

  try {
    const initial = await fetchRange(0, REMOTE_INITIAL_BYTES)
    if (!initial) return undefined
    knownSize = initial.totalSize
    cached = {start: 0, buf: initial.buf}

    const readAt: RangeReader = async (offset, length) => {
      if (length <= 0 || offset < 0 || knownSize === undefined || offset >= knownSize) return Buffer.alloc(0)
      const clamped = Math.min(length, knownSize - offset)
      if (cached && offset >= cached.start && offset + clamped <= cached.start + cached.buf.length) {
        const rel = offset - cached.start
        return cached.buf.subarray(rel, rel + clamped)
      }
      const next = await fetchRange(offset, Math.max(clamped, REMOTE_INITIAL_BYTES))
      if (!next) return Buffer.alloc(0)
      cached = {start: offset, buf: next.buf}
      return next.buf.subarray(0, Math.min(clamped, next.buf.length))
    }

    const info = await walkMp4Info(readAt, knownSize, true)
    return typeof info.duration === 'number' && Number.isFinite(info.duration) && info.duration > 0
      ? info.duration
      : undefined
  } catch {
    return undefined
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
    onAbort()
    activeReq = null
  }
}

export async function localMp4Duration(path: string): Promise<number | undefined> {
  if (!/\.mp4$/i.test(path)) return undefined
  try {
    const info = await stat(path)
    if (info.isFile()) return (await mp4Info(path,info.size,true)).duration
  } catch { /* Missing or unreadable media has no known duration. */ }
  return undefined
}

const cache = new Map<string, {version: string; date: string | null}>()
export async function localCaptureDate(path: string, size: number, version: string): Promise<string | null> {
  const saved = cache.get(path)
  if (saved?.version === version) return saved.date
  let date: string | null = null
  try {
    if (/\.mp4$/i.test(path)) date = (await mp4Info(path, size)).date
    else {
      const tags = await exifr.parse(path, {pick: ['DateTimeOriginal', 'CreateDate', 'ModifyDate']})
      for (const key of ['DateTimeOriginal', 'CreateDate', 'ModifyDate']) {
        const value = tags?.[key]
        if (value instanceof Date && Number.isFinite(value.getTime())) { date = value.toISOString(); break }
      }
    }
  } catch { return null }
  if (cache.size >= 8192) cache.delete(cache.keys().next().value!)
  cache.set(path, {version, date})
  return date
}
