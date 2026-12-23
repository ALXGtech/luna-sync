import { tmpdir } from 'node:os'
import { previewCacheDir } from './settingsService'
import { createCacheBudgetController } from './cacheBudgetCore'
import { clearRemoteDurations } from './remoteDurationStore.ts'

export {
  DISK_FREE_RESERVE_BYTES,
  THUMBNAIL_CACHE_LIMIT_BYTES,
  WATCHDOG_INTERVAL_MS,
  createCacheBudgetController,
  type CacheBudgetDeps,
  type PersonalCacheStats,
} from './cacheBudgetCore'

let orphanHook: (() => Promise<{ reclaimedBytes?: number }>) | undefined

export function setOrphanCleanupHook(fn: () => Promise<{ reclaimedBytes?: number }>): void {
  orphanHook = fn
}

export const personalCacheBudget = createCacheBudgetController({
  getPreviewsDir: previewCacheDir,
  getTempDir: tmpdir,
  onClearOrphans: () => (orphanHook ? orphanHook() : Promise.resolve({ reclaimedBytes: 0 })),
  onClearRemoteDurations: clearRemoteDurations,
})
