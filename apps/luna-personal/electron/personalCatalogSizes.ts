type Entry = { id: string; sourceUrl?: string; bytes?: number | null }

export class CatalogSizes {
  private entries = new Map<string, Entry>()
  private lease = new AbortController()
  private version = 0
  private active = 0

  reset() {
    this.lease.abort()
    this.lease = new AbortController()
    this.entries.clear()
    return ++this.version
  }

  index(files: Entry[], host: string, version: number) {
    if (version !== this.version) return
    for (const file of files) {
      const url = URL.canParse(file.sourceUrl ?? '') ? new URL(file.sourceUrl!) : null
      if (!url || url.origin !== new URL(`http://${host}`).origin || url.username || url.password) continue
      this.entries.set(file.id, file)
      Object.assign(file, { sizeCatalog: version })
    }
  }

  async lookup(id: string, version: number) {
    const entry = this.entries.get(id)
    if (version !== this.version || !entry?.sourceUrl) return null
    if (typeof entry.bytes === 'number' && Number.isSafeInteger(entry.bytes) && entry.bytes >= 0) return entry.bytes
    if (this.active >= 2) return null
    this.active++
    const stop = new AbortController(), lease = this.lease.signal
    const cancel = () => stop.abort()
    lease.addEventListener('abort', cancel, {once:true})
    const timeout = setTimeout(cancel, 4000)
    try {
      const res = await fetch(entry.sourceUrl, {headers:{Range:'bytes=0-0','Accept-Encoding':'identity'}, redirect:'error', signal:stop.signal})
      const match = /^bytes 0-0\/(\d+)$/.exec(res.headers.get('content-range') ?? '')
      const bytes = Number(match?.[1])
      if (stop.signal.aborted || res.status !== 206 || !Number.isSafeInteger(bytes) || bytes < 1 ||
          (res.headers.get('content-encoding') ?? 'identity') !== 'identity' || (res.headers.get('content-length') ?? '1') !== '1') return null
      entry.bytes = bytes
      return bytes
    } catch { return null }
    finally { cancel(); clearTimeout(timeout); lease.removeEventListener('abort',cancel); this.active-- }
  }
}
