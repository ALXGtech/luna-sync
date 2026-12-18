import {open, stat} from 'node:fs/promises'
import exifr from 'exifr'

// Seek across mdat rather than decoding video or spawning a probe for each listing row.
async function mp4Info(path: string, size: number, wantDuration = false) {
  const file = await open(path, 'r')
  const buf = Buffer.alloc(32)
  let remaining = 512, movie: string | null = null, stream: string | null = null
  let duration: number | undefined
  let movieHeader = false
  async function boxes(start: number, end: number, parent: string) {
    for (let pos = start; !(wantDuration ? movieHeader : stream) && pos + 8 <= end && remaining-- > 0;) {
      if ((await file.read(buf, 0, 8, pos)).bytesRead !== 8) break
      const type = buf.toString('ascii', 4, 8)
      let length = buf.readUInt32BE(), header = 8
      if (length === 1) {
        if ((await file.read(buf, 0, 8, pos + 8)).bytesRead !== 8) break
        length = Number(buf.readBigUInt64BE()); header = 16
      } else if (!length) length = end - pos
      if (length < header || length > end - pos) break
      const body = pos + header, next = pos + length
      if ((parent === '' && type === 'moov') || (!wantDuration && ((parent === 'moov' && type === 'trak') || (parent === 'trak' && type === 'mdia')))) {
        await boxes(body, next, type)
      } else if ((parent === 'moov' && type === 'mvhd') || (parent === 'mdia' && type === 'mdhd')) {
        const read = (await file.read(buf, 0, Math.min(wantDuration ? 32 : 12, next - body), body)).bytesRead
        if (wantDuration) {
          movieHeader = true
          const v0 = read >= 20 && buf[0] === 0, v1 = read >= 32 && buf[0] === 1
          const scale = v0 ? buf.readUInt32BE(12) : v1 ? buf.readUInt32BE(20) : 0
          const ticks = v0 ? BigInt(buf.readUInt32BE(16)) : v1 ? buf.readBigUInt64BE(24) : 0n
          const unknown = v0 ? 0xffffffffn : 0xffffffffffffffffn
          if (scale > 0 && ticks > 0n && ticks !== unknown && ticks <= BigInt(Number.MAX_SAFE_INTEGER)) duration = Number(ticks) / scale
        }
        const seconds = read >= 8 && buf[0] === 0 ? buf.readUInt32BE(4) : read >= 12 && buf[0] === 1 ? Number(buf.readBigUInt64BE(4)) : 0
        const date = new Date((seconds - 2082844800) * 1000)
        if (seconds && Number.isFinite(date.getTime())) {
          if (type === 'mdhd') stream = date.toISOString(); else movie = date.toISOString()
        }
      }
      pos = next
    }
  }
  try { await boxes(0, size, ''); return {date:stream ?? movie,duration} } finally { await file.close() }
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
