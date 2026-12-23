import { createServer, type Server, type ServerResponse } from 'node:http'

export interface LocalVideoStreamInfo {
  url: string
  port: number
}

export interface LocalVideoStreamOptions {
  maxClientQueueBytes?: number
  resumeClientQueueBytes?: number
  maxClientStallMs?: number
}

export interface LocalVideoStreamStats {
  activeClients: number
  totalConnections: number
  totalDisconnections: number
  publishedBytes: number
  droppedBytesNoClient: number
  droppedBytesBackpressure: number
  droppedClientsBackpressure: number
  backpressureEvents: number
  maxQueuedBytes: number
}

interface ClientState {
  resyncing: boolean
  stalledSince: number | null
}

const PRE_CLIENT_BUFFER_BYTES = 4 * 1024 * 1024
const MAX_CLIENT_QUEUE_BYTES = 4 * 1024 * 1024
const RESUME_CLIENT_QUEUE_BYTES = 512 * 1024
const MAX_CLIENT_STALL_MS = 8_000

/**
 * Keeps high-rate video bytes out of Electron IPC. Device adapters publish
 * frames here and the renderer reads one normal localhost HTTP stream.
 */
export class LocalVideoStreamServer {
  private readonly contentType: string
  private readonly preferredPort: number
  private readonly preClientBufferBytes: number
  private readonly maxClientQueueBytes: number
  private readonly resumeClientQueueBytes: number
  private readonly maxClientStallMs: number
  private server: Server | null = null
  private readonly clients = new Set<ServerResponse>()
  private readonly clientStates = new Map<ServerResponse, ClientState>()
  private readonly preClientFrames: Buffer[] = []
  private preClientBytes = 0
  private readonly codecHeaders: Buffer[] = []
  private readonly latestGop: Buffer[] = []
  private latestGopBytes = 0
  private statsValue: LocalVideoStreamStats = this.emptyStats()

  constructor(
    contentType = 'application/octet-stream',
    preferredPort = 0,
    preClientBufferBytes = PRE_CLIENT_BUFFER_BYTES,
    options: LocalVideoStreamOptions = {},
  ) {
    this.contentType = contentType
    this.preferredPort = Number.isInteger(preferredPort) && preferredPort >= 0 && preferredPort <= 65_535
      ? preferredPort
      : 0
    this.preClientBufferBytes = Number.isFinite(preClientBufferBytes) && preClientBufferBytes > 0
      ? Math.floor(preClientBufferBytes)
      : 0
    const maxQueue = Number.isFinite(options.maxClientQueueBytes) && (options.maxClientQueueBytes as number) > 0
      ? Math.floor(options.maxClientQueueBytes as number)
      : MAX_CLIENT_QUEUE_BYTES
    const resumeQueue = Number.isFinite(options.resumeClientQueueBytes) && (options.resumeClientQueueBytes as number) >= 0
      ? Math.floor(options.resumeClientQueueBytes as number)
      : RESUME_CLIENT_QUEUE_BYTES
    const stallMs = Number.isFinite(options.maxClientStallMs) && (options.maxClientStallMs as number) > 0
      ? Math.floor(options.maxClientStallMs as number)
      : MAX_CLIENT_STALL_MS
    this.maxClientQueueBytes = maxQueue
    this.resumeClientQueueBytes = Math.min(resumeQueue, maxQueue)
    this.maxClientStallMs = stallMs
  }

  stats(): LocalVideoStreamStats {
    return { ...this.statsValue, activeClients: this.clients.size }
  }

  async start(): Promise<LocalVideoStreamInfo> {
    if (this.server) {
      const address = this.server.address()
      if (address && typeof address !== 'string') {
        return { url: `http://127.0.0.1:${address.port}/stream`, port: address.port }
      }
    }

    this.statsValue = this.emptyStats()
    const createStreamServer = () => createServer((request, response) => {
      const requestUrl = new URL(request.url ?? '/', 'http://127.0.0.1')
      if (request.method === 'OPTIONS') {
        response.writeHead(204, this.headers())
        response.end()
        return
      }
      if (request.method !== 'GET' || requestUrl.pathname !== '/stream') {
        response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
        response.end('Not found')
        return
      }

      response.writeHead(200, this.headers())
      response.flushHeaders()
      this.clients.add(response)
      this.clientStates.set(response, { resyncing: false, stalledSince: null })
      this.statsValue.totalConnections += 1
      if (this.preClientFrames.length > 0) {
        this.flushPreClientFrames(response)
      } else {
        this.flushLateJoinBootstrap(response)
      }
      const remove = () => this.removeClient(response)
      response.once('close', remove)
      request.once('aborted', remove)
    })

    const maxAttempts = this.preferredPort > 0 ? 100 : 1
    let server: Server | null = null
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const candidate = createStreamServer()
      const port = this.preferredPort > 0 ? this.preferredPort + attempt : 0
      try {
        await new Promise<void>((resolve, reject) => {
          const onError = (error: Error) => {
            candidate.off('listening', onListening)
            reject(error)
          }
          const onListening = () => {
            candidate.off('error', onError)
            resolve()
          }
          candidate.once('error', onError)
          candidate.once('listening', onListening)
          candidate.listen({ host: '127.0.0.1', port })
        })
        server = candidate
        break
      } catch (error) {
        await new Promise<void>((resolve) => candidate.close(() => resolve()))
        const code = (error as NodeJS.ErrnoException).code
        if (code !== 'EADDRINUSE' || this.preferredPort === 0 || attempt === maxAttempts - 1) throw error
      }
    }

    if (!server) throw new Error('无法获取本地视频流端口')

    this.server = server
    const address = server.address()
    if (!address || typeof address === 'string') {
      await this.stop()
      throw new Error('无法获取本地视频流端口')
    }
    return { url: `http://127.0.0.1:${address.port}/stream`, port: address.port }
  }

  publish(frame: Buffer): void {
    this.statsValue.publishedBytes += frame.length
    const annex = this.inspectAnnexB(frame)
    this.recordBootstrap(frame, annex)
    if (this.clients.size === 0) {
      if (this.statsValue.totalConnections === 0 && this.preClientBufferBytes > 0) {
        this.queuePreClientFrame(frame)
      } else {
        this.statsValue.droppedBytesNoClient += frame.length
      }
      return
    }
    const now = Date.now()
    for (const client of [...this.clients]) {
      if (client.destroyed || client.writableEnded) {
        this.removeClient(client)
        continue
      }
      let state = this.clientStates.get(client)
      if (!state) {
        state = { resyncing: false, stalledSince: null }
        this.clientStates.set(client, state)
      }
      const queued = client.writableLength
      if (queued > this.maxClientQueueBytes) {
        if (!state.resyncing) {
          state.resyncing = true
          state.stalledSince = now
        } else if (state.stalledSince === null) {
          state.stalledSince = now
        }
      }
      if (state.resyncing) {
        if (queued > this.resumeClientQueueBytes) {
          if (state.stalledSince === null) state.stalledSince = now
          if (now - state.stalledSince >= this.maxClientStallMs) {
            this.statsValue.droppedClientsBackpressure += 1
            this.removeClient(client, true)
            continue
          }
          this.statsValue.droppedBytesBackpressure += frame.length
          continue
        }
        // Client drained below the resume watermark; wait for the next keyframe
        // so the decoder resumes cleanly without corrupted delta slices.
        state.stalledSince = null
        if (!annex.hasKey) {
          this.statsValue.droppedBytesBackpressure += frame.length
          continue
        }
        if (!annex.hasConfig && this.codecHeaders.length > 0) {
          for (const hdr of this.codecHeaders) {
            if (!client.write(hdr)) this.statsValue.backpressureEvents += 1
          }
        }
        if (!client.write(frame)) this.statsValue.backpressureEvents += 1
        this.statsValue.maxQueuedBytes = Math.max(this.statsValue.maxQueuedBytes, client.writableLength)
        state.resyncing = false
        continue
      }
      if (!client.write(frame)) this.statsValue.backpressureEvents += 1
      this.statsValue.maxQueuedBytes = Math.max(this.statsValue.maxQueuedBytes, client.writableLength)
    }
  }

  async stop(): Promise<void> {
    for (const client of this.clients) client.destroy()
    this.clients.clear()
    this.clientStates.clear()
    this.preClientFrames.length = 0
    this.preClientBytes = 0
    this.codecHeaders.length = 0
    this.latestGop.length = 0
    this.latestGopBytes = 0
    const server = this.server
    this.server = null
    if (!server) return
    await new Promise<void>((resolve) => {
      server.close(() => resolve())
    })
  }

  private headers(): Record<string, string> {
    return {
      'Content-Type': this.contentType,
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*',
      Connection: 'keep-alive',
    }
  }

  private queuePreClientFrame(frame: Buffer): void {
    if (this.preClientBufferBytes === 0) return
    const copy = Buffer.from(frame)
    this.preClientFrames.push(copy)
    this.preClientBytes += copy.length
    while (this.preClientBytes > this.preClientBufferBytes && this.preClientFrames.length > 1) {
      const first = this.preClientFrames.shift()!
      this.preClientBytes -= first.length
      this.statsValue.droppedBytesNoClient += first.length
    }
  }

  private flushPreClientFrames(response: ServerResponse): void {
    for (const frame of this.preClientFrames) response.write(frame)
    this.preClientFrames.length = 0
    this.preClientBytes = 0
  }

  private removeClient(client: ServerResponse, destroySocket = false): void {
    this.clientStates.delete(client)
    if (this.clients.delete(client)) {
      this.statsValue.totalDisconnections += 1
    }
    if (destroySocket && !client.destroyed) {
      client.destroy()
    }
  }

  private findStartCode(frame: Buffer, from: number): { start: number; len: number } | null {
    for (let i = Math.max(0, from); i + 2 < frame.length; i += 1) {
      if (frame[i] !== 0 || frame[i + 1] !== 0) continue
      if (frame[i + 2] === 1) return { start: i, len: 3 }
      if (i + 3 < frame.length && frame[i + 2] === 0 && frame[i + 3] === 1) {
        return { start: i, len: 4 }
      }
    }
    return null
  }

  private classifyNalHeader(header: number): { isConfig: boolean; isKey: boolean } {
    const isHevcOnly = /hevc|h265/i.test(this.contentType)
    const h265Type = (header >> 1) & 0x3f
    const h264Type = header & 0x1f
    // Single-layer HEVC uses nuh_layer_id=0 (even header byte). Guarding generic
    // octet-stream avoids misclassifying H.264 P-slice 0x41 as HEVC VPS.
    const checkH265 = isHevcOnly || (header & 1) === 0
    const isH265Config = checkH265 && (h265Type === 32 || h265Type === 33 || h265Type === 34)
    const isH265Key = checkH265 && h265Type >= 16 && h265Type <= 23
    const isH264Config = !isHevcOnly && !isH265Key && (h264Type === 7 || h264Type === 8)
    const isH264Key = !isHevcOnly && h264Type === 5
    return {
      isConfig: isH265Config || isH264Config,
      isKey: isH265Key || isH264Key,
    }
  }

  private extractConfigNalus(frame: Buffer): Buffer[] {
    const starts: Array<{ start: number; len: number }> = []
    let cursor = 0
    while (cursor < frame.length) {
      const found = this.findStartCode(frame, cursor)
      if (!found) break
      starts.push(found)
      cursor = found.start + found.len + 1
    }
    const configs: Buffer[] = []
    for (let i = 0; i < starts.length; i += 1) {
      const cur = starts[i]
      const header = frame[cur.start + cur.len]
      if (header === undefined) continue
      if (!this.classifyNalHeader(header).isConfig) continue
      // End strictly before the next start code (3-byte or 4-byte) so we never
      // pull the leading 0x00 of a following 00 00 00 01 start code into this slice.
      const end = i + 1 < starts.length ? starts[i + 1].start : frame.length
      configs.push(Buffer.from(frame.subarray(cur.start, end)))
    }
    return configs
  }

  private inspectAnnexB(frame: Buffer): { hasConfig: boolean; hasKey: boolean } {
    let hasConfig = false
    let hasKey = false
    let cursor = 0
    while (cursor < frame.length) {
      const found = this.findStartCode(frame, cursor)
      if (!found) break
      const header = frame[found.start + found.len]
      if (header === undefined) break
      const { isConfig, isKey } = this.classifyNalHeader(header)
      if (isConfig) hasConfig = true
      if (isKey) hasKey = true
      if (hasConfig && hasKey) break
      cursor = found.start + found.len + 1
    }
    return { hasConfig, hasKey }
  }

  private recordBootstrap(frame: Buffer, annex: { hasConfig: boolean; hasKey: boolean }): void {
    if (frame.length === 0) return
    const copy = Buffer.from(frame)
    if (annex.hasConfig) {
      const configNalus = this.extractConfigNalus(frame)
      if (configNalus.length > 0) {
        const configOnly = Buffer.concat(configNalus)
        if (annex.hasKey) {
          this.codecHeaders.length = 0
          this.codecHeaders.push(configOnly)
        } else if (this.codecHeaders.length < 4) {
          this.codecHeaders.push(configOnly)
        } else {
          this.codecHeaders[this.codecHeaders.length - 1] = configOnly
        }
      }
    }
    if (annex.hasKey) {
      this.latestGop.length = 0
      this.latestGop.push(copy)
      this.latestGopBytes = copy.length
      return
    }
    if (this.latestGop.length > 0 && this.latestGopBytes + copy.length <= 2 * 1024 * 1024) {
      this.latestGop.push(copy)
      this.latestGopBytes += copy.length
    }
  }

  private flushLateJoinBootstrap(response: ServerResponse): void {
    const hasFreshGop = this.latestGop.length > 0 && this.latestGop.length <= 15
    const firstGopHasConfig = hasFreshGop && this.inspectAnnexB(this.latestGop[0]).hasConfig
    if (!firstGopHasConfig) {
      for (const hdr of this.codecHeaders) {
        response.write(hdr)
      }
    }
    // Avoid dumping a multi-second GOP burst into a newly opened tab (causes WebCodecs lag).
    // Only replay the current GOP when it is still fresh (<= 15 frames / ~0.5s); otherwise
    // codecHeaders alone let the decoder lock cleanly onto the very next real-time keyframe.
    if (hasFreshGop) {
      for (const frame of this.latestGop) {
        response.write(frame)
      }
    }
  }

  private emptyStats(): LocalVideoStreamStats {
    return {
      activeClients: 0,
      totalConnections: 0,
      totalDisconnections: 0,
      publishedBytes: 0,
      droppedBytesNoClient: 0,
      droppedBytesBackpressure: 0,
      droppedClientsBackpressure: 0,
      backpressureEvents: 0,
      maxQueuedBytes: 0,
    }
  }
}
