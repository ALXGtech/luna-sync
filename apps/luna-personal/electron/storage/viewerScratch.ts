import * as fs from 'node:fs/promises'
import type { BigIntStats } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { basename, extname, join, resolve } from 'node:path'

export const VIEWER_LIMIT = 512 * 1024 * 1024
const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}'
const identity = '(\\d+-\\d+-\\d+)'
const sessionName = new RegExp(`^session-([1-9]\\d*)-(${uuid})-${identity}$`)

// Bind cleanup to the actual filesystem objects, not camera names or a manifest of paths.
function stamp(s: BigIntStats) {
  if (!s.ino || !s.birthtimeNs) throw Error('Viewer storage has no stable file identity')
  return `${s.dev}-${s.ino}-${s.birthtimeNs}`
}
async function plainDir(p: string) {
  const s = await fs.lstat(p, { bigint: true })
  if (!s.isDirectory() || resolve(await fs.realpath(p)) !== resolve(p)) throw Error('Unsafe viewer directory')
  return s
}
async function checkSession(p: string) {
  const match = sessionName.exec(basename(p))
  if (!match || stamp(await plainDir(p)) !== match[3]) throw Error('Viewer directory changed')
  return match[2]
}
function previewStem(nonce: string, id: string) {
  return `preview-${createHash('sha256').update(`${nonce}:${id}`).digest('hex').slice(0, 32)}`
}
async function removeOwned(p: string, name: string) {
  const nonce = await checkSession(p)
  const match = /^(preview-[0-9a-f]{32})\.[a-z0-9]{1,8}$/.exec(name)
  const previous = !match && new RegExp(`^preview-${nonce}-${identity}\\.[a-z0-9]{1,8}$`).exec(name)
  if (!match && !previous) return false
  const file = join(p, name), s = await fs.lstat(file, { bigint: true })
  if (!s.isFile()) return false
  const id = stamp(s)
  if (match ? previewStem(nonce, id) !== match[1] : id !== (previous && previous[1])) return false
  await fs.unlink(file)
  return true
}
async function cleanSession(p: string) {
  await checkSession(p)
  for (const name of await fs.readdir(p)) await removeOwned(p, name)
  await checkSession(p)
  try { await fs.rmdir(p) } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOTEMPTY') throw error
  }
}

export class ViewerScratch {
  private root: string
  private limit: number
  private canWrite?: (neededBytes: number) => Promise<boolean>
  private used = 0
  private stop = new AbortController()
  private session?: Promise<string>
  private requests = new Map<string, Promise<string>>()

  constructor(temp: string, limit = VIEWER_LIMIT, canWrite?: (neededBytes: number) => Promise<boolean>) {
    this.root = join(temp, 'personal-preview-v1'); this.limit = limit; this.canWrite = canWrite
  }

  async reap() {
    try { await plainDir(this.root) } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
      throw error
    }
    for (const name of await fs.readdir(this.root)) {
      const m = sessionName.exec(name)
      if (!m) continue
      try { process.kill(Number(m[1]), 0) } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ESRCH') {
          try { await cleanSession(join(this.root, name)) } catch (e) { console.warn('Skipping unverifiable viewer session', e) }
        }
      }
    }
  }

  private async createSession() {
    await fs.mkdir(this.root, { recursive: true, mode: 0o700 }); await plainDir(this.root)
    const nonce = randomUUID(), staging = join(this.root, nonce)
    await fs.mkdir(staging, { mode: 0o700 })
    const dir = join(this.root, `session-${process.pid}-${nonce}-${stamp(await plainDir(staging))}`)
    await fs.rename(staging, dir)
    return dir
  }

  async get(key: string, url: string, name: string, maxFileBytes = this.limit) {
    this.stop.signal.throwIfAborted()
    if (!/^https?:\/\//i.test(url)) throw Error('Remote preview required')
    const existing = this.requests.get(key)
    if (existing) return existing
    const task = this.write(url, name, maxFileBytes).catch(error => { this.requests.delete(key); throw error })
    this.requests.set(key, task)
    return task
  }

  private async write(url: string, name: string, maxFileBytes = this.limit) {
    if (this.canWrite && !(await this.canWrite(0))) throw Error('Viewer size limit reached')
    const dir = await (this.session ??= this.createSession()), nonce = await checkSession(dir)
    const signal = this.stop.signal
    signal.throwIfAborted()
    const response = await fetch(url, {signal, redirect: 'error'})
    const reader = response.body?.getReader()
    if (!reader) throw Error('Empty preview response')
    let charged = 0, owned = ''
    const fileCap = Math.min(maxFileBytes, this.limit - this.used)
    try {
      if (response.status !== 200) throw Error(`Preview HTTP ${response.status}`)
      const contentLength = Number(response.headers.get('content-length'))
      if (contentLength > fileCap) throw Error('Viewer size limit reached')
      if (this.canWrite && Number.isFinite(contentLength) && contentLength > 0 && !(await this.canWrite(contentLength))) {
        throw Error('Viewer size limit reached')
      }
      const ext = extname(name).toLowerCase(), staging = join(dir, randomUUID())
      const handle = await fs.open(staging, 'wx', 0o600)
      try {
        const id = stamp(await handle.stat({bigint: true}))
        const leaf = `${previewStem(nonce, id)}${/^\.[a-z0-9]{1,8}$/.test(ext) ? ext : '.bin'}`
        await fs.rename(staging, join(dir, leaf)); owned = leaf
        for (;;) {
          const {done, value} = await reader.read()
          signal.throwIfAborted()
          if (done) break
          if (charged + value.byteLength > maxFileBytes || value.byteLength > this.limit - this.used) throw Error('Viewer size limit reached')
          this.used += value.byteLength; charged += value.byteLength
          await handle.writeFile(value)
        }
        if (!charged) throw Error('Empty preview')
      } finally { await handle.close() }
      return join(dir, owned)
    } catch (error) {
      if (owned && await removeOwned(dir, owned)) this.used -= charged
      throw error
    } finally { await reader.cancel().catch(() => {}); reader.releaseLock() }
  }

  async close() {
    this.stop.abort(); await Promise.allSettled(this.requests.values()); this.requests.clear()
    if (this.session) await cleanSession(await this.session)
  }
}
