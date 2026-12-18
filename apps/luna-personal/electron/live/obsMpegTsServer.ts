import { createServer, type Server, type ServerResponse } from 'node:http'
import { spawn, type ChildProcess } from 'node:child_process'
import { getFfmpegPath } from '../platform/ffmpeg/pipeline'
import { directHttpEnv } from '../media/thumbnailService'

/**
 * Localhost live stream fan-out server:
 * - GET /live.ts : MPEG-TS remux for OBS Media Source / VLC
 * - GET /mjpeg   : Low-latency multipart MJPEG preview for Electron file:// viewfinder
 * Spawns each ffmpeg helper lazily only while at least one HTTP client is connected.
 */
export class ObsMpegTsServer {
  private server: Server | null = null
  private tsClients = new Set<ServerResponse>()
  private mjpegClients = new Set<ServerResponse>()
  private tsProc: ChildProcess | null = null
  private mjpegProc: ChildProcess | null = null
  private baseUrl: string | null = null
  private latestKeyframe: Buffer | null = null
  private codecHeader: Buffer | null = null

  url(): string | null {
    return this.baseUrl ? `${this.baseUrl}/live.ts` : null
  }

  mjpegUrl(): string | null {
    return this.baseUrl ? `${this.baseUrl}/mjpeg` : null
  }

  async start(): Promise<{ obsUrl: string; mjpegUrl: string }> {
    if (this.server && this.baseUrl) {
      return { obsUrl: `${this.baseUrl}/live.ts`, mjpegUrl: `${this.baseUrl}/mjpeg` }
    }
    const server = createServer((req, res) => {
      const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname
      if (req.method === 'GET' && pathname === '/live.ts') {
        res.writeHead(200, {
          'Content-Type': 'video/mp2t',
          'Cache-Control': 'no-store',
          'Connection': 'close',
        })
        res.flushHeaders()
        this.tsClients.add(res)
        this.ensureTsProc()
        const cleanup = () => {
          this.tsClients.delete(res)
          if (this.tsClients.size === 0) this.stopProc('ts')
        }
        res.once('close', cleanup)
        req.once('aborted', cleanup)
        return
      }
      if (req.method === 'GET' && pathname === '/mjpeg') {
        res.writeHead(200, {
          'Content-Type': 'multipart/x-mixed-replace; boundary=frame',
          'Cache-Control': 'no-store',
          'Access-Control-Allow-Origin': '*',
          'Connection': 'close',
        })
        res.flushHeaders()
        this.mjpegClients.add(res)
        this.ensureMjpegProc()
        const cleanup = () => {
          this.mjpegClients.delete(res)
          if (this.mjpegClients.size === 0) this.stopProc('mjpeg')
        }
        res.once('close', cleanup)
        req.once('aborted', cleanup)
        return
      }
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Not found')
    })

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => {
        server.off('error', reject)
        resolve()
      })
    })
    const addr = server.address()
    if (!addr || typeof addr === 'string') {
      server.close()
      throw new Error('Could not bind local live media server')
    }
    this.server = server
    this.baseUrl = `http://127.0.0.1:${addr.port}`
    return { obsUrl: `${this.baseUrl}/live.ts`, mjpegUrl: `${this.baseUrl}/mjpeg` }
  }

  pushHevcFrame(frame: Buffer): void {
    if (frame.length === 0) return
    for (let i = 0; i + 4 < frame.length; i += 1) {
      if (frame[i] !== 0 || frame[i + 1] !== 0) continue
      const step = frame[i + 2] === 1 ? 3 : frame[i + 2] === 0 && frame[i + 3] === 1 ? 4 : 0
      if (!step) continue
      const h = frame[i + step]
      if (h === undefined) break
      const h265 = (h >> 1) & 0x3f
      const h264 = h & 0x1f
      if (h265 === 32 || h265 === 33 || h265 === 34 || h264 === 7 || h264 === 8) this.codecHeader = Buffer.from(frame)
      if ((h265 >= 16 && h265 <= 23) || h264 === 5) this.latestKeyframe = Buffer.from(frame)
      i += step
    }
    if (this.tsClients.size > 0 && this.tsProc?.stdin && !this.tsProc.stdin.destroyed && !this.tsProc.killed) {
      if (this.tsProc.stdin.writableLength <= 2 * 1024 * 1024) {
        this.tsProc.stdin.write(frame)
      }
    }
    if (this.mjpegClients.size > 0 && this.mjpegProc?.stdin && !this.mjpegProc.stdin.destroyed && !this.mjpegProc.killed) {
      if (this.mjpegProc.stdin.writableLength <= 2 * 1024 * 1024) {
        this.mjpegProc.stdin.write(frame)
      }
    }
  }

  private ensureTsProc(): void {
    if (this.tsProc && !this.tsProc.killed) return
    const proc = spawn(
      getFfmpegPath(),
      [
        '-loglevel', 'error',
        '-fflags', 'nobuffer',
        '-flags', 'low_delay',
        '-analyzeduration', '200000',
        '-probesize', '200000',
        '-i', 'pipe:0',
        '-c:v', 'copy',
        '-f', 'mpegts',
        '-mpegts_flags', 'resend_headers',
        'pipe:1',
      ],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], env: directHttpEnv() },
    )
    proc.stdout?.on('data', (chunk: Buffer) => {
      for (const client of this.tsClients) {
        if (client.destroyed || client.writableEnded) {
          this.tsClients.delete(client)
          continue
        }
        client.write(chunk)
      }
    })
    proc.once('exit', () => { if (this.tsProc === proc) this.tsProc = null })
    proc.once('error', () => { if (this.tsProc === proc) this.tsProc = null })
    this.tsProc = proc
    if (this.codecHeader && this.codecHeader !== this.latestKeyframe) proc.stdin?.write(this.codecHeader)
    if (this.latestKeyframe) proc.stdin?.write(this.latestKeyframe)
  }

  private ensureMjpegProc(): void {
    if (this.mjpegProc && !this.mjpegProc.killed) return
    const proc = spawn(
      getFfmpegPath(),
      [
        '-loglevel', 'error',
        '-fflags', 'nobuffer',
        '-flags', 'low_delay',
        '-analyzeduration', '200000',
        '-probesize', '200000',
        '-i', 'pipe:0',
        '-c:v', 'mjpeg',
        '-q:v', '5',
        '-f', 'mpjpeg',
        '-boundary_tag', 'frame',
        'pipe:1',
      ],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], env: directHttpEnv() },
    )
    proc.stdout?.on('data', (chunk: Buffer) => {
      for (const client of this.mjpegClients) {
        if (client.destroyed || client.writableEnded) {
          this.mjpegClients.delete(client)
          continue
        }
        client.write(chunk)
      }
    })
    proc.once('exit', () => { if (this.mjpegProc === proc) this.mjpegProc = null })
    proc.once('error', () => { if (this.mjpegProc === proc) this.mjpegProc = null })
    this.mjpegProc = proc
    if (this.codecHeader && this.codecHeader !== this.latestKeyframe) proc.stdin?.write(this.codecHeader)
    if (this.latestKeyframe) proc.stdin?.write(this.latestKeyframe)
  }

  private stopProc(kind: 'ts' | 'mjpeg'): void {
    const proc = kind === 'ts' ? this.tsProc : this.mjpegProc
    if (kind === 'ts') this.tsProc = null
    else this.mjpegProc = null
    if (!proc) return
    try { proc.stdin?.end() } catch { /* ignore */ }
    try { proc.kill() } catch { /* ignore */ }
  }

  async stop(): Promise<void> {
    this.stopProc('ts')
    this.stopProc('mjpeg')
    for (const client of this.tsClients) client.destroy()
    this.tsClients.clear()
    for (const client of this.mjpegClients) client.destroy()
    this.mjpegClients.clear()
    const server = this.server
    this.server = null
    this.baseUrl = null
    this.latestKeyframe = null
    this.codecHeader = null
    if (!server) return
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
}
