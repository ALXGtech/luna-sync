import * as fs from 'node:fs/promises'
import * as path from 'node:path'

export const THUMBNAIL_CACHE_LIMIT_BYTES = 200 * 1024 * 1024
export const DISK_FREE_RESERVE_BYTES = 10 * 1024 * 1024 * 1024
export const WATCHDOG_INTERVAL_MS = 60_000

const THUMBNAIL_SUBDIR = 'thumbnails'
const LEGACY_BLOB_EXT = /\.(?:lrv|mp4|mov|jpg|jpeg|tmp|part)$/i

export interface PersonalCacheStats {
  thumbnailsBytes: number
  thumbnailsCount: number
  tempBytes: number
  freeBytes: number
  reserveBytes: number
  limitBytes: number
  lowSpace: boolean
  cacheDrive?: string
}

export interface CacheBudgetDeps {
  getPreviewsDir: () => Promise<string>
  getTempDir: () => string
  getFreeBytes?: (targetDir: string) => Promise<number>
  onClearOrphans?: () => Promise<{ reclaimedBytes?: number }>
  onClearRemoteDurations?: (previewsDir: string) => Promise<number>
  limitBytes?: number
  reserveBytes?: number
}

function cacheDriveLabel(targetDir: string): string {
  const root = path.parse(path.resolve(targetDir)).root
  return root.replace(/[\\/]+$/, '') || root
}

export async function defaultFreeBytes(targetDir: string): Promise<number> {
  await fs.mkdir(targetDir, { recursive: true }).catch(() => {})
  try {
    const st = await fs.statfs(targetDir)
    return Number(st.bavail) * Number(st.bsize)
  } catch {
    const root = path.parse(path.resolve(targetDir)).root
    const st = await fs.statfs(root)
    return Number(st.bavail) * Number(st.bsize)
  }
}

export function configuredReserveBytes(): number {
  const raw = process.env.LUNA_CACHE_RESERVE_BYTES
  if (raw !== undefined && raw !== '') {
    const parsed = Number(raw)
    if (Number.isFinite(parsed) && parsed >= 0) return parsed
  }
  return DISK_FREE_RESERVE_BYTES
}

export async function hasSpaceForReserve(
  targetDir: string,
  neededBytes: number,
  reserveBytes = configuredReserveBytes(),
  getFreeBytes: (dir: string) => Promise<number> = defaultFreeBytes,
): Promise<boolean> {
  try {
    const free = await getFreeBytes(targetDir)
    return free >= reserveBytes + Math.max(0, neededBytes)
  } catch {
    return false
  }
}

async function treeBytes(dir: string): Promise<number> {
  let total = 0
  let entries
  try { entries = await fs.readdir(dir, { withFileTypes: true }) } catch { return 0 }
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) total += await treeBytes(full)
    else if (entry.isFile()) {
      try { total += (await fs.lstat(full)).size } catch { /* ignore */ }
    }
  }
  return total
}

export function createCacheBudgetController(deps: CacheBudgetDeps) {
  const limitBytes = deps.limitBytes ?? THUMBNAIL_CACHE_LIMIT_BYTES
  const reserveBytes = deps.reserveBytes ?? configuredReserveBytes()
  const getFreeBytes = deps.getFreeBytes ?? defaultFreeBytes
  let queue: Promise<unknown> = Promise.resolve()
  let timer: ReturnType<typeof setInterval> | null = null

  function serialize<T>(fn: () => Promise<T>): Promise<T> {
    const run = queue.then(fn, fn)
    queue = run.then(() => undefined, () => undefined)
    return run
  }

  async function purgeLegacyPreviewBlobs(previewsDir: string): Promise<number> {
    let reclaimed = 0
    let entries
    try { entries = await fs.readdir(previewsDir, { withFileTypes: true }) } catch { return 0 }
    for (const entry of entries) {
      if (entry.name === THUMBNAIL_SUBDIR || entry.isSymbolicLink()) continue
      const full = path.join(previewsDir, entry.name)
      if (entry.isFile() && LEGACY_BLOB_EXT.test(entry.name)) {
        try {
          const st = await fs.lstat(full)
          if (st.isFile()) {
            await fs.rm(full, { force: true })
            reclaimed += st.size
          }
        } catch { /* ignore */ }
      } else if (entry.isDirectory() && entry.name === 'viewer') {
        try {
          const bytes = await treeBytes(full)
          await fs.rm(full, { recursive: true, force: true })
          reclaimed += bytes
        } catch { /* ignore */ }
      }
    }
    return reclaimed
  }

  async function scanThumbnails(thumbsDir: string): Promise<Array<{ full: string; size: number; mtimeMs: number }>> {
    let entries
    try { entries = await fs.readdir(thumbsDir, { withFileTypes: true }) } catch { return [] }
    const files: Array<{ full: string; size: number; mtimeMs: number }> = []
    for (const entry of entries) {
      if (!entry.isFile() || entry.isSymbolicLink()) continue
      const full = path.join(thumbsDir, entry.name)
      try {
        const st = await fs.lstat(full)
        if (st.isFile()) files.push({ full, size: st.size, mtimeMs: st.mtimeMs })
      } catch { /* ignore */ }
    }
    return files
  }

  async function enforceBudget(options: { extraNeededBytes?: number } = {}): Promise<{ reclaimedBytes: number; stats: PersonalCacheStats }> {
    return serialize(async () => {
      const previewsDir = await deps.getPreviewsDir()
      const thumbsDir = path.join(previewsDir, THUMBNAIL_SUBDIR)
      const extraNeeded = Math.max(0, options.extraNeededBytes ?? 0)
      let reclaimed = await purgeLegacyPreviewBlobs(previewsDir)

      const thumbTmpDir = path.join(deps.getTempDir(), 'personal-thumb-tmp')
      const now = Date.now()
      try {
        for (const entry of await fs.readdir(thumbTmpDir, { withFileTypes: true })) {
          if (!entry.isFile() || entry.isSymbolicLink()) continue
          const full = path.join(thumbTmpDir, entry.name)
          const st = await fs.lstat(full)
          if (now - st.mtimeMs > 5 * 60_000) {
            await fs.rm(full, { force: true })
            reclaimed += st.size
          }
        }
      } catch { /* ignore */ }

      const thumbs = await scanThumbnails(thumbsDir)
      let thumbsBytes = thumbs.reduce((sum, f) => sum + f.size, 0)
      let freeBytes = await getFreeBytes(previewsDir).catch(() => Number.MAX_SAFE_INTEGER)

      const overCap = Math.max(0, thumbsBytes - limitBytes)
      const underReserve = Math.max(0, (reserveBytes + extraNeeded) - freeBytes)
      let toEvict = Math.max(overCap, underReserve)

      if (toEvict > 0 && thumbs.length > 0) {
        thumbs.sort((a, b) => a.mtimeMs - b.mtimeMs)
        for (const item of thumbs) {
          if (toEvict <= 0) break
          try {
            await fs.rm(item.full, { force: true })
            reclaimed += item.size
            thumbsBytes -= item.size
            freeBytes += item.size
            toEvict -= item.size
          } catch { /* ignore */ }
        }
      }

      const remaining = await scanThumbnails(thumbsDir)
      const remainingBytes = remaining.reduce((sum, f) => sum + f.size, 0)
      const tempBytes = await treeBytes(path.join(deps.getTempDir(), 'personal-preview-v1'))
        + await treeBytes(thumbTmpDir)
      const currentFree = await getFreeBytes(previewsDir).catch(() => freeBytes)

      return {
        reclaimedBytes: reclaimed,
        stats: {
          thumbnailsBytes: remainingBytes,
          thumbnailsCount: remaining.length,
          tempBytes,
          freeBytes: currentFree,
          reserveBytes,
          limitBytes,
          lowSpace: currentFree >= 0 && currentFree < reserveBytes,
          cacheDrive: cacheDriveLabel(previewsDir),
        },
      }
    })
  }

  async function hasSpaceForScratch(neededBytes: number): Promise<boolean> {
    try {
      const free = await getFreeBytes(deps.getTempDir())
      return free >= reserveBytes + Math.max(0, neededBytes)
    } catch {
      return false
    }
  }

  async function getStats(): Promise<PersonalCacheStats> {
    const previewsDir = await deps.getPreviewsDir()
    const thumbsDir = path.join(previewsDir, THUMBNAIL_SUBDIR)
    const thumbs = await scanThumbnails(thumbsDir)
    const thumbsBytes = thumbs.reduce((sum, f) => sum + f.size, 0)
    let legacyBytes = 0
    try {
      for (const entry of await fs.readdir(previewsDir, { withFileTypes: true })) {
        if (entry.name === THUMBNAIL_SUBDIR || entry.isSymbolicLink()) continue
        const full = path.join(previewsDir, entry.name)
        if (entry.isFile() && LEGACY_BLOB_EXT.test(entry.name)) {
          legacyBytes += (await fs.lstat(full)).size
        } else if (entry.isDirectory() && entry.name === 'viewer') {
          legacyBytes += await treeBytes(full)
        }
      }
    } catch { /* ignore */ }
    const tempBytes = legacyBytes
      + await treeBytes(path.join(deps.getTempDir(), 'personal-preview-v1'))
      + await treeBytes(path.join(deps.getTempDir(), 'personal-thumb-tmp'))
    const freeBytes = await getFreeBytes(previewsDir).catch(() => -1)
    return {
      thumbnailsBytes: thumbsBytes,
      thumbnailsCount: thumbs.length,
      tempBytes,
      freeBytes,
      reserveBytes,
      limitBytes,
      lowSpace: freeBytes >= 0 && freeBytes < reserveBytes,
      cacheDrive: cacheDriveLabel(previewsDir),
    }
  }

  async function clearAll(): Promise<{ reclaimedBytes: number; stats: PersonalCacheStats }> {
    return serialize(async () => {
      const previewsDir = await deps.getPreviewsDir()
      const thumbsDir = path.join(previewsDir, THUMBNAIL_SUBDIR)
      let reclaimed = await purgeLegacyPreviewBlobs(previewsDir)
      const thumbs = await scanThumbnails(thumbsDir)
      for (const item of thumbs) {
        try {
          await fs.rm(item.full, { force: true })
          reclaimed += item.size
        } catch { /* ignore */ }
      }
      if (deps.onClearOrphans) {
        try {
          const orphanRes = await deps.onClearOrphans()
          reclaimed += orphanRes.reclaimedBytes ?? 0
        } catch { /* ignore */ }
      }
      if (deps.onClearRemoteDurations) {
        try {
          reclaimed += await deps.onClearRemoteDurations(previewsDir)
        } catch { /* ignore */ }
      } else {
        try {
          const durationsPath = path.join(previewsDir, 'remote-durations.json')
          const st = await fs.lstat(durationsPath)
          if (st.isFile()) {
            await fs.rm(durationsPath, { force: true })
            reclaimed += st.size
          }
        } catch { /* ignore */ }
      }
      const stats = await getStats()
      return { reclaimedBytes: reclaimed, stats }
    })
  }

  function startWatchdog(intervalMs = WATCHDOG_INTERVAL_MS): void {
    if (timer) return
    timer = setInterval(() => {
      void enforceBudget().catch(() => {})
    }, intervalMs)
    timer.unref()
  }

  function stopWatchdog(): void {
    if (!timer) return
    clearInterval(timer)
    timer = null
  }

  return { purgeLegacyPreviewBlobs, enforceBudget, hasSpaceForScratch, getStats, clearAll, startWatchdog, stopWatchdog }
}
