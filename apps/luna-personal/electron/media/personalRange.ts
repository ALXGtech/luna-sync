// Advertise the decoder's requested interval. Fetch only one upstream page
// per pull, including for an open-ended GET; a seek cancels the old reader.
const page = 256 * 1024
// Electron 44 supports AbortSignal.any; the project's DOM declarations predate it.
const signals = AbortSignal as typeof AbortSignal & { any(inputs: AbortSignal[]): AbortSignal }

export function contentTypeForName(name: string): string {
  const lower = name.toLowerCase()
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg'
  if (lower.endsWith('.png')) return 'image/png'
  if (lower.endsWith('.webp')) return 'image/webp'
  if (lower.endsWith('.gif')) return 'image/gif'
  if (lower.endsWith('.avif')) return 'image/avif'
  if (lower.endsWith('.heic') || lower.endsWith('.heif')) return 'image/heic'
  if (lower.endsWith('.mp4') || lower.endsWith('.lrv') || lower.endsWith('.mov')) return 'video/mp4'
  return 'application/octet-stream'
}

/**
 * Inspect the initial JPEG header chunk (<= 256 KB) for Google Motion Photo XMP
 * (e.g. Insta360 LIV_*.jpg = still JPEG + appended MP4). When present, returns
 * the still JPEG byte length (`totalSize - videoLength`) so the viewer only pulls
 * the still image over Wi-Fi instead of the full embedded video payload.
 */
export function detectMotionPhotoJpegSize(head: Uint8Array, totalSize: number): number | null {
  if (!Number.isSafeInteger(totalSize) || totalSize <= 4096 || head.length < 32) return null
  const text = Buffer.from(head.buffer, head.byteOffset, head.byteLength).toString('latin1')
  if (!text.includes('MotionPhoto') && !text.includes('MicroVideo')) return null

  let videoLength = 0
  // 1. Standard Container:Item attribute form (attributes in any order).
  for (const match of text.matchAll(/<(?:Container:)?Item\b[^>]*>/gi)) {
    const tag = match[0]
    if (!/(?:Mime\s*=\s*["']video\/mp4["']|Semantic\s*=\s*["']MotionPhoto["'])/i.test(tag)) continue
    const lenMatch = /\b(?:Item:)?Length\s*=\s*["'](\d+)["']/i.exec(tag)
    if (lenMatch) {
      videoLength = Number(lenMatch[1])
      break
    }
  }
  // 2. Nested <rdf:li> child-element form.
  if (!videoLength) {
    for (const match of text.matchAll(/<rdf:li\b[\s\S]*?<\/rdf:li>/gi)) {
      const block = match[0]
      if (!/video\/mp4|MotionPhoto/i.test(block)) continue
      const lenMatch = /<(?:Item:)?Length>(\d+)<\/(?:Item:)?Length>/i.exec(block)
      if (lenMatch) {
        videoLength = Number(lenMatch[1])
        break
      }
    }
  }
  // 3. Legacy GCamera:MicroVideoOffset attribute or element.
  if (!videoLength) {
    const legacy = /MicroVideoOffset\s*=\s*["'](\d+)["']|<[^>]*MicroVideoOffset>(\d+)</i.exec(text)
    if (legacy) videoLength = Number(legacy[1] || legacy[2])
  }

  if (!Number.isSafeInteger(videoLength) || videoLength <= 0) return null
  const stillSize = totalSize - videoLength
  if (!Number.isSafeInteger(stillSize) || stillSize < 1024 || stillSize >= totalSize) return null
  return stillSize
}

async function readBlock(url: string, start: number, end: number, signal: AbortSignal, expectedSize?: number) {
  const stop = new AbortController()
  try {
    const res = await fetch(url, {
      headers: { Range: `bytes=${start}-${end}`, 'Accept-Encoding': 'identity' },
      redirect: 'error', signal: signals.any([signal, stop.signal, AbortSignal.timeout(15000)]),
    })
    if ([401,403,404].includes(res.status)) throw Error(`Preview HTTP ${res.status}`)
    const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(res.headers.get('content-range') ?? '')
    const size = Number(range?.[3]), length = end - start + 1
    if (res.status !== 206 || !range || (res.headers.get('content-encoding') ?? 'identity') !== 'identity' ||
        Number(range[1]) !== start || Number(range[2]) !== end || !Number.isSafeInteger(size) || size <= end ||
        (expectedSize !== undefined && size !== expectedSize) || res.headers.get('content-length') !== String(length)) {
      throw Error('Original cannot be streamed. Try Proxy.')
    }
    const data = new Uint8Array(await res.arrayBuffer())
    if (data.length !== length) throw Error('Incomplete preview range')
    return { size, data }
  } finally { stop.abort() }
}

function interval(range: string | null, size: number) {
  if (range === null) return [0, size - 1]
  const m = /^bytes=(\d*)-(\d*)$/i.exec(range)
  if (!m || (!m[1] && !m[2])) return null
  const left = Number(m[1]), right = Number(m[2])
  if (!Number.isSafeInteger(left) || !Number.isSafeInteger(right)) return null
  const start = m[1] ? left : Math.max(0, size - right)
  const end = m[1] && m[2] ? Math.min(size - 1, right) : size - 1
  return start <= end ? [start, end] : null
}

export type ServeRangeOptions = {
  contentType?: string
  smartJpegStill?: boolean
}

export async function serveRange(
  request: Request,
  catalogUrl: string,
  lease: AbortSignal,
  failed?: (reason: string) => void,
  options?: ServeRangeOptions,
): Promise<Response> {
  if (!['GET','HEAD'].includes(request.method)) return new Response(null, {status: 405})
  const contentType = options?.contentType || 'video/mp4'
  const smartJpegStill = options?.smartJpegStill === true
  const cancel = new AbortController(), signal = signals.any([lease, request.signal, cancel.signal])
  const read=async(start:number,end:number,size?:number)=>{
    try{return await readBlock(catalogUrl,start,end,signal,size)}catch(e){if(!signal.aborted)failed?.(e instanceof Error&&/^Preview HTTP (401|403|404)$/.test(e.message)?e.message:'Camera media read failed');throw e}
  }
  try {
    const { size } = await read(0, 0)
    let effectiveSize = size
    let preloadedFirst: Uint8Array | null = null

    if (smartJpegStill) {
      const firstEnd = Math.min(page - 1, size - 1)
      const first = await read(0, firstEnd, size)
      if (first.data.length < 3 || first.data[0] !== 0xff || first.data[1] !== 0xd8 || first.data[2] !== 0xff) {
        failed?.('not-jpeg')
        return new Response('Cannot decode this file', { status: 502 })
      }
      preloadedFirst = first.data
      const candidate = detectMotionPhotoJpegSize(first.data, size)
      if (candidate !== null) {
        // Confirm exact JPEG EOI (FF D9) before truncating the embedded Motion Photo MP4.
        const eoiOk = candidate <= first.data.length
          ? first.data[candidate - 2] === 0xff && first.data[candidate - 1] === 0xd9
          : await read(candidate - 2, candidate - 1, size)
            .then((eoi) => eoi.data.length === 2 && eoi.data[0] === 0xff && eoi.data[1] === 0xd9)
            .catch(() => false)
        if (eoiOk) effectiveSize = candidate
      }
    }

    const range = request.headers.get('range'), span = interval(range, effectiveSize)
    if (!span) return new Response(null, {status: 416, headers: {'Content-Range': `bytes */${effectiveSize}`}})
    const [start, end] = span
    const partial = range !== null
    const headers = new Headers({
      'Content-Type': contentType,
      'Cache-Control': 'no-store',
      'Accept-Ranges': 'bytes',
      'Content-Length': String(end - start + 1),
    })
    if (effectiveSize !== size) headers.set('X-Luna-Total-Bytes', String(size))
    if (partial) headers.set('Content-Range', `bytes ${start}-${end}/${effectiveSize}`)
    if (process.env.LUNA_RANGE_TRACE) console.info('[preview range]', request.method, range, headers.get('Content-Range'), end-start+1)
    let next = start
    const body = request.method === 'HEAD' ? null : new ReadableStream<Uint8Array>({
      async pull(controller) {
        signal.throwIfAborted()
        if (preloadedFirst && next < preloadedFirst.length) {
          const sliceEnd = Math.min(preloadedFirst.length - 1, end)
          const chunk = next === 0 && sliceEnd === preloadedFirst.length - 1
            ? preloadedFirst
            : preloadedFirst.subarray(next, sliceEnd + 1)
          preloadedFirst = null
          controller.enqueue(chunk)
          next = sliceEnd + 1
          if (next > end) controller.close()
          return
        }
        const last = Math.min(next + page - 1, end)
        const { data } = await read(next, last, size)
        signal.throwIfAborted()
        controller.enqueue(data); next = last + 1
        if (next > end) controller.close()
      },
      cancel() { cancel.abort() },
    }, {highWaterMark: 0})
    return new Response(body, {status: partial ? 206 : 200, headers})
  } catch {
    if(signal.aborted)return new Response(null,{status:204});
    return new Response('Original cannot be streamed. Try Proxy.', {status: 502})
  }
}
