import { app, dialog, ipcMain, nativeImage, protocol, type OpenDialogOptions } from 'electron'
import { access, mkdir, rm, stat, utimes } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { DownloadProgress, LunaFile } from '../../src/shared/types'
import {
  cacheFile,
  cacheDir,
  downloadFiles,
  extractLivePhotoImage,
  getLocalResourcesDir,
  getMediaMetadata,
  getSettings,
  getVideoFrameRate,
  listDownloadedFiles,
  listExportFiles,
  openPath,
  openPhotosApp,
  previewCacheDir,
  previewFile,
  previewLivePhoto,
  resolveCachedMediaMeta,
  resolveExistingCache,
  resolveLocalThumbnails,
  revealFile,
  thumbnailKeyForName,
} from '../storage/fileService'
import type { IpcContext } from './context'
import { listSampleFiles } from '../media/localMedia'
import { logMainError, logMainInfo, logMainWarn } from '../infrastructure/loggerService'
import { consumeGeneratedDuration, directHttpEnv, enqueueThumbnailGeneration, thumbnailDir, thumbnailPathFor } from '../media/thumbnailService'
import { downloadToFileWithRetry } from '../media/fileDownloadService'
import { personalCacheBudget } from '../storage/cacheBudgetService'
import { detectInsta360ILog } from '../media/iLogDetection'
import { existingDragFiles } from '../platform/files/nativeFileDragService'
import { copyLocalFilesToDirectory, sourcePathsForCopy } from '../media/localFileCopyService'
import { availableExportPath } from '../export/exportPathService'
import { safeName } from '../media/filePathUtils'
import { nasSyncService } from '../media/nasSyncService'
import { beginFramePreview, cameraCatalogFile, framePreviewFile, frameTimes, handleCameraPreview, indexFrameFolder, openCameraPreview, openCameraPreviewUrl, releaseCameraPreview } from '../media/personalFramePreview'
import { getFfprobePath } from '../platform/ffmpeg/pipeline'
import { bindDeleteRows, deleteIdentity, registerLocalDelete } from '../personalLocalDelete'
import { attachFavoriteProofs } from '../personalSave'
import { localMp4Duration, remoteMp4Duration } from '../storage/localCaptureDate'
import { getRemoteDuration, setRemoteDuration } from '../storage/remoteDurationStore.ts'

function mediaKindForPath(filePath: string): LunaFile['kind'] {
  const ext = path.extname(mediaFileNameForPath(filePath)).toLowerCase()
  if (['.mp4', '.mov', '.avi', '.mkv', '.webm', '.wmv', '.mts', '.insv', '.m4v', '.lrv', '.lrf', '.xrf'].includes(ext)) return 'video'
  if (['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp', '.tiff', '.heic', '.heif', '.avif'].includes(ext)) return 'image'
  return 'unknown'
}

/**
 * 相机媒体地址通常统一指向 /v2，真实文件名放在 path 查询参数中。
 * 代理视频（LRV/LRF）也依赖这个名字来确定缓存文件和缩略图 key。
 */
function mediaFileNameForPath(filePath: string): string {
  try {
    if (/^(?:https?|file):/i.test(filePath)) {
      const url = new URL(filePath)
      const mediaPath = url.searchParams.get('path')
      if (mediaPath) return path.basename(mediaPath)
      return path.basename(decodeURIComponent(url.pathname))
    }
  } catch {
    // 回退到普通本地路径解析。
  }
  return path.basename(filePath.split(/[?#]/, 1)[0])
}

/** LRV 文件的缩略图 key 映射为对应的 MP4 文件名，避免不同格式重复生成缩略图 */
function thumbnailKeyFor(file: LunaFile): string {
  return thumbnailKeyForName(file.downloadName || file.name)
}

function localFileForPath(filePath: string): LunaFile {
  const name = mediaFileNameForPath(filePath)
  return {
    id: filePath,
    name,
    href: filePath,
    sourceUrl: filePath,
    url: filePath,
    dateText: '',
    timeText: '',
    sizeText: '',
    bytes: null,
    kind: mediaKindForPath(filePath),
    extension: path.extname(name),
    capturedAt: null,
    groupDay: '',
    groupHour: '',
    videoKey: null,
    previewName: null,
    previewUrl: null,
    cacheFilePath: null,
    downloadFilePath: filePath,
    thumbnailUrl: null,
    isLivePhoto: false,
    livePhotoVideoName: null,
    livePhotoVideoUrl: null,
    livePhotoCacheFilePath: null,
    downloadName: name,
    rawCompanion: null,
    canPreview: true,
    localPath: filePath,
  }
}

function localSourcePath(sourceUrl: string): string | null {
  if (sourceUrl.startsWith('file:')) {
    try { return fileURLToPath(sourceUrl) } catch { return sourceUrl }
  }
  if (/^[a-z][a-z\d+.-]*:/i.test(sourceUrl) && !/^[a-z]:[\\/]/i.test(sourceUrl)) return null
  return sourceUrl
}

function directoryList(values: Array<string | undefined>): string[] {
  return [...new Set(values
    .filter((value): value is string => Boolean(value?.trim()))
    .map((value) => path.resolve(value.trim())))]
}

function requestedDirectory(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null
  if (typeof value !== 'string' || !path.isAbsolute(value.trim())) throw new Error('目标目录无效')
  return path.resolve(value.trim())
}

const MAX_DRAG_ICON_SIZE = 96

function resizeDragIcon(image: Electron.NativeImage): Electron.NativeImage {
  if (image.isEmpty()) return image
  const { width, height } = image.getSize()
  const scale = Math.min(1, MAX_DRAG_ICON_SIZE / Math.max(width, height))
  if (scale === 1) return image
  return image.resize({ width: Math.round(width * scale), height: Math.round(height * scale) })
}

function dragThumbnailPath(thumbnailUrl: unknown): string | null {
  if (typeof thumbnailUrl !== 'string') return null
  if (thumbnailUrl.startsWith('file:')) {
    try {
      return fileURLToPath(thumbnailUrl)
    } catch {
      return null
    }
  }
  return path.isAbsolute(thumbnailUrl) ? thumbnailUrl : null
}

function dragIcon(files: string[], thumbnailUrl: unknown): Electron.NativeImage {
  const thumbnailPath = dragThumbnailPath(thumbnailUrl)
  const thumbnail = thumbnailPath ? nativeImage.createFromPath(thumbnailPath) : nativeImage.createEmpty()
  if (!thumbnail.isEmpty()) return resizeDragIcon(thumbnail)

  const sourceImage = nativeImage.createFromPath(files[0])
  if (!sourceImage.isEmpty()) return resizeDragIcon(sourceImage)

  const appIconPath = app.isPackaged
    ? path.join(process.resourcesPath, 'icon.png')
    : path.join(app.getAppPath(), 'build', 'icon.png')
  return resizeDragIcon(nativeImage.createFromPath(appIconPath))
}

export function register(ctx: IpcContext): void {
  const scrubOwners = new WeakMap<Electron.WebContents, object>()
  const pendingDurationTasks = new Set<string>()
  ipcMain.handle('exports:availablePath', async (_event, desiredPath: unknown) => {
    if (typeof desiredPath !== 'string' || !path.isAbsolute(desiredPath)) throw new Error('导出路径无效')
    const settings = await getSettings()
    const roots = directoryList([settings.exportDir, ...(settings.exportDirectories ?? [])])
    const target = path.resolve(desiredPath)
    if (roots.length === 0 || !roots.some((root) => {
      const relative = path.relative(root, target)
      return !relative.startsWith('..') && !path.isAbsolute(relative)
    })) throw new Error('导出路径无效')
    return availableExportPath(desiredPath)
  })
  ipcMain.on('files:start-drag', (event, requestedPaths: unknown, requestedThumbnailUrl: unknown) => {
    const files = existingDragFiles(requestedPaths)
    if ((process.env.LUNA_PERSONAL_HOME || process.env.LUNA_E2E_USER_DATA_DIR) && (!Array.isArray(requestedPaths) || files.length !== requestedPaths.length)) return
    if (files.length === 0) return
    event.sender.startDrag({ file: files[0], files, icon: dragIcon(files, requestedThumbnailUrl) })
  })
  ipcMain.handle('files:copy-to-directory', async (_event, filePaths: unknown) => {
    const sourcePaths = sourcePathsForCopy(filePaths)
    if (sourcePaths.length === 0) throw new Error('请先选择素材')
    const options: OpenDialogOptions = {
      title: '选择复制目标文件夹',
      properties: ['openDirectory', 'createDirectory'],
    }
    const parentWindow = ctx.win
    const result = parentWindow
      ? await dialog.showOpenDialog(parentWindow, options)
      : await dialog.showOpenDialog(options)
    if (result.canceled || result.filePaths.length === 0) return null
    return copyLocalFilesToDirectory(sourcePaths, result.filePaths[0], (failure) => {
      logMainError('[export] 文件复制失败', {
        sourcePath: failure.sourcePath,
        outputDir: result.filePaths[0],
        userMessage: failure.userMessage,
        ...failure.details,
      })
    })
  })
  ipcMain.handle('luna:cacheFile', async (_event, params: string | { sourceUrl: string; previewUrl?: string | null }) => {
    // 兼容旧格式（直接传 sourceUrl 字符串）
    const sourceUrl = typeof params === 'string' ? params : params.sourceUrl
    const previewUrl = typeof params === 'string' ? undefined : params.previewUrl
    const key = sourceUrl
    const existingTask = ctx.previewCacheTasks.get(key)
    if (existingTask) {
      return existingTask
    }

    const file = localFileForPath(sourceUrl)
    // 如果传入了 previewUrl，设置到 file 上以便 cacheFile 优先使用 LRV 下载
    if (previewUrl) {
      file.previewName = mediaFileNameForPath(previewUrl)
      file.previewUrl = previewUrl
    }

    // 先用标记占位，防止并发调用重复检查
    const marker = Promise.resolve(true)
    ctx.previewCacheTasks.set(key, marker)

    try {
      const sourcePath = localSourcePath(sourceUrl)
      if (sourcePath) {
        try {
          await access(sourcePath)
        } catch {
          ctx.previewCacheTasks.delete(key)
          return false
        }
      }

      // 快速检查：已有缓存则直接返回，不进入下载队列
      // Remote camera media: generate thumbnail directly over HTTP Range without saving .lrv blobs to disk.
      if (!sourcePath && /^https?:\/\//i.test(sourceUrl)) {
        const cacheDir = await previewCacheDir()
        const thumbDir = thumbnailDir(cacheDir)
        const thumbnailKey = thumbnailKeyFor(file)
        const existingThumb = thumbnailPathFor(cacheDir, thumbnailKey)
        const remoteUrl = file.previewUrl || sourceUrl
        const isVideo = file.kind === 'video' || file.kind === 'lrv' || /\.(?:mp4|lrv|mov)$/i.test(file.name)
        try {
          const st = await stat(existingThumb)
          if (st.size > 200) {
            const now = new Date()
            utimes(existingThumb, now, now).catch(() => {})
            const thumbUrl = pathToFileURL(existingThumb).toString()
            const cachedDuration = isVideo ? await getRemoteDuration(cacheDir, thumbnailKey) : undefined
            ctx.win?.webContents.send('luna:thumbnail-ready', {
              fileId: file.id,
              fileName: file.name,
              downloadName: file.downloadName,
              cacheFilePath: null,
              thumbnailUrl: thumbUrl,
              duration: cachedDuration,
            })
            if (isVideo && cachedDuration === undefined && !pendingDurationTasks.has(key)) {
              pendingDurationTasks.add(key)
              void ctx.enqueuePreviewTask(async () => {
                try {
                  const dur = await remoteMp4Duration(remoteUrl).catch(() => undefined)
                  if (dur !== undefined) {
                    await setRemoteDuration(cacheDir, thumbnailKey, dur)
                    ctx.win?.webContents.send('luna:thumbnail-ready', {
                      fileId: file.id,
                      fileName: file.name,
                      downloadName: file.downloadName,
                      cacheFilePath: null,
                      thumbnailUrl: thumbUrl,
                      duration: dur,
                    })
                  }
                  return dur !== undefined
                } finally {
                  pendingDurationTasks.delete(key)
                }
              }, -1).catch(() => {})
            }
            ctx.previewCacheTasks.delete(key)
            return true
          }
        } catch { /* Thumbnail not cached yet. */ }

        const remoteTask = ctx.enqueuePreviewTask(async () => {
          let thumbPath: string | null = null
          try {
            thumbPath = await enqueueThumbnailGeneration(remoteUrl, thumbDir, thumbnailKey, file.kind, file.name)
            if (!thumbPath) {
              const maxFallbackBytes = 100 * 1024 * 1024
              try {
                const head = await fetch(remoteUrl, { method: 'HEAD', signal: AbortSignal.timeout(5000) })
                const contentLength = Number(head.headers.get('content-length'))
                if (
                  head.ok
                  && Number.isFinite(contentLength)
                  && contentLength > 0
                  && contentLength <= maxFallbackBytes
                  && await personalCacheBudget.hasSpaceForScratch(contentLength)
                ) {
                  const tmpRoot = path.join(tmpdir(), 'personal-thumb-tmp')
                  await mkdir(tmpRoot, { recursive: true })
                  const ext = path.extname(file.previewName || file.name) || '.tmp'
                  const tmpFile = path.join(tmpRoot, `${randomUUID()}${ext}`)
                  try {
                    await downloadToFileWithRetry({ name: file.previewName ?? file.name, sourceUrl: remoteUrl, bytes: contentLength }, tmpFile)
                    thumbPath = await enqueueThumbnailGeneration(tmpFile, thumbDir, thumbnailKey, file.kind, file.name)
                  } finally {
                    await rm(tmpFile, { force: true, maxRetries: 3 }).catch(() => {})
                  }
                }
              } catch { /* Fallback unavailable; leave card without thumbnail. */ }
            }
            let duration = thumbPath ? consumeGeneratedDuration(thumbPath) : undefined
            if (isVideo && duration === undefined) {
              duration = await getRemoteDuration(cacheDir, thumbnailKey)
                ?? await remoteMp4Duration(remoteUrl).catch(() => undefined)
            }
            if (duration !== undefined) {
              await setRemoteDuration(cacheDir, thumbnailKey, duration)
            }
            ctx.win?.webContents.send('luna:thumbnail-ready', {
              fileId: file.id,
              fileName: file.name,
              downloadName: file.downloadName,
              cacheFilePath: null,
              thumbnailUrl: thumbPath ? pathToFileURL(thumbPath).toString() : null,
              duration,
            })
            if (thumbPath) void personalCacheBudget.enforceBudget().catch(() => {})
            return thumbPath !== null
          } catch (err) {
            logMainError('[cache] remote thumbnail generation failed', {
              key,
              fileName: file.name,
              kind: file.kind,
              error: err instanceof Error ? err.message : String(err),
            })
            return false
          }
        }, 0).finally(() => {
          ctx.previewCacheTasks.delete(key)
        })
        ctx.previewCacheTasks.set(key, remoteTask)
        return remoteTask
      }

      const existingPath = await resolveExistingCache(file)
      if (existingPath) {
        const cacheDir = await previewCacheDir()
        const thumbDir = thumbnailDir(cacheDir)
        const thumbnailKey = thumbnailKeyFor(file)
        const thumbPath = await enqueueThumbnailGeneration(existingPath, thumbDir, thumbnailKey, file.kind, file.name)
        if (thumbPath) {
          const now = new Date()
          utimes(thumbPath, now, now).catch(() => {})
          void personalCacheBudget.enforceBudget().catch(() => {})
        }
        ctx.win?.webContents.send('luna:thumbnail-ready', {
          fileId: file.id,
          fileName: file.name,
          downloadName: file.downloadName,
          cacheFilePath: existingPath,
          thumbnailUrl: thumbPath ? pathToFileURL(thumbPath).toString() : null,
          duration: sourcePath ? await localMp4Duration(sourcePath) : undefined,
        })
        ctx.previewCacheTasks.delete(key)
        return true
      }

      // 无缓存，入队下载（受并发限制）
      const task = ctx.enqueuePreviewTask(async () => {
        let cacheFilePath: string | null = null
        try {
          cacheFilePath = await cacheFile(file)
          if (cacheFilePath) {
            const cacheDir = await previewCacheDir()
            const thumbDir = thumbnailDir(cacheDir)
            const thumbnailKey = thumbnailKeyFor(file)
            const thumbPath = await enqueueThumbnailGeneration(cacheFilePath, thumbDir, thumbnailKey, file.kind, file.name)
            if (thumbPath) {
              const thumbnailUrl = pathToFileURL(thumbPath).toString()
              ctx.win?.webContents.send('luna:thumbnail-ready', {
                fileId: file.id,
                fileName: file.name,
                downloadName: file.downloadName,
                cacheFilePath,
                thumbnailUrl,
                duration: sourcePath ? await localMp4Duration(sourcePath) : undefined,
              })
            } else {
              logMainWarn(`[缓存] 缩略图生成失败，清理损坏的缓存文件`, { key, fileName: file.name, cacheFilePath })
              await rm(cacheFilePath, { force: true, maxRetries: 3 }).catch(() => {})
              ctx.win?.webContents.send('luna:thumbnail-ready', {
                fileId: file.id,
                fileName: file.name,
                downloadName: file.downloadName,
                cacheFilePath: null,
                thumbnailUrl: null,
              })
            }
          }
          if (!cacheFilePath) {
            logMainWarn(`[缓存] 缓存文件失败`, { key, fileName: file.name })
          }
          return cacheFilePath !== null
        } catch (err) {
          logMainError(`[缓存] 缓存任务异常`, {
            key,
            fileName: file.name,
            kind: file.kind,
            error: err instanceof Error ? err.message : String(err),
            stack: err instanceof Error ? err.stack : undefined,
          })
          return false
        }
      }, 0).finally(() => {
        ctx.previewCacheTasks.delete(key)
      })
      ctx.previewCacheTasks.set(key, task)
      return task
    } catch (err) {
      ctx.previewCacheTasks.delete(key)
      throw err
    }
  })

  ipcMain.handle('luna:requestVideoFrameRate', async (_event, file: LunaFile, cachedPath?: string | null) => {
    const sourcePath = cachedPath ?? file.downloadFilePath ?? file.localPath ?? null
    const key = `${file.id || file.name}:${sourcePath ?? ''}`
    const existingTask = ctx.videoFrameRateTasks.get(key)
    if (existingTask) return existingTask

    const task = ctx.enqueuePreviewTask(async () => {
      const result = await getVideoFrameRate(file, sourcePath)
      if (result.frameRate !== null || result.duration !== null || result.dolbyVision !== null || result.iLog !== null) {
        ctx.win?.webContents.send('luna:video-frame-rate-ready', {
          fileId: file.id,
          fileName: file.name,
          frameRate: result.frameRate,
          duration: result.duration,
          dolbyVision: result.dolbyVision,
          dolbyVisionProfile: result.dolbyVisionProfile,
          iLog: result.iLog,
        })
      }
      return result.frameRate
    }, 0).finally(() => {
      ctx.videoFrameRateTasks.delete(key)
    })
    ctx.videoFrameRateTasks.set(key, task)
    return task
  })

  ipcMain.handle('luna:detectILog', async (_event, filePath: string) => {
    if (typeof filePath !== 'string' || mediaKindForPath(filePath) !== 'video') return false
    return detectInsta360ILog(filePath)
  })

  ipcMain.handle('luna:readExifModel', async (_event, localPath: string) => {
    const { readExifModel } = await import('../media/exifReader')
    return readExifModel(localPath)
  })

  ipcMain.handle('luna:getWatermarkPath', async (_event, style: string, kind: 'image' | 'video') => {
    const { watermarkFileFor } = await import('../export/watermarkAssets')
    const { nativeImage } = await import('electron')
    const filePath = watermarkFileFor(kind, style)
    const img = nativeImage.createFromPath(filePath)
    const size = img.getSize()
    return { filePath, width: size.width, height: size.height }
  })

  ipcMain.handle('luna:getBorderLogoPath', async (_event, logoId: string) => {
    const names: Record<string, string> = {
      logo_standard_black: 'luna_ultra_logo_blank.png',
      logo_standard_white: 'luna_ultra_logo_white.png',
      logo_cn_black: 'luna_ultra_logo_cn_blank.png',
      logo_cn_white: 'luna_ultra_logo_cn_white.png',
    }
    const fileName = names[logoId]
    if (!fileName) throw new Error('未知边框标志')
    return app.isPackaged
      ? path.join(process.resourcesPath, 'logos', fileName)
      : path.join(app.getAppPath(), 'src', 'assets', 'logos', fileName)
  })

  ipcMain.handle('luna:listSampleFiles', async () => {
    const settings = await getSettings()
    return listSampleFiles(settings.mockMediaDir)
  })

  ipcMain.handle('downloads:listFiles', async () => {
    const settings = await getSettings()
    // 本地资源列表只展示设置中的固定下载目录。按次选择的目录仅用于保存文件，
    // 仍由相机列表的下载状态检查使用，但不作为本地资源列表的扫描入口。
    const roots = directoryList([getLocalResourcesDir(settings)])
    const files = await listDownloadedFiles(roots, cacheDir(settings.baseDir))
    await resolveLocalThumbnails(files, roots)
    return files
  })

  registerLocalDelete()
  ipcMain.handle('exports:listFiles', async (_event, exportDir?: string) => {
    const settings = await getSettings()
    const roots = exportDir
      ? directoryList([exportDir])
      : directoryList([settings.exportDir, ...(settings.exportDirectories ?? [])])
    const personal = Boolean(exportDir && exportDir === settings.personalGalleryFolder)
    const rootId=personal?await deleteIdentity(exportDir!,true).catch(()=>''):''
    const files = await listExportFiles(roots, personal)
    if(personal){await attachFavoriteProofs(exportDir!,files);bindDeleteRows(_event.sender,exportDir!,rootId,files)}
    if (personal) indexFrameFolder(files)
    return files
  })

  ipcMain.handle('luna:resolveThumbnail', async (_event, filePath: string, kind?: string) => {
    const cacheDir = await previewCacheDir()
    const thumbDir = thumbnailDir(cacheDir)
    const fileId = path.basename(filePath).replace(path.extname(filePath), '')
    const thumbPath = await enqueueThumbnailGeneration(filePath, thumbDir, fileId, kind, path.basename(filePath))
    return thumbPath ? pathToFileURL(thumbPath).toString() : null
  })

  ipcMain.handle('personal:cachedMediaMeta', async (_event, names: unknown) => {
    if (!Array.isArray(names)) return {}
    const validNames = names.filter((v): v is string => typeof v === 'string' && v.trim().length > 0).slice(0, 2000)
    if (validNames.length === 0) return {}
    return resolveCachedMediaMeta(validNames)
  })
  protocol.handle('luna-preview', handleCameraPreview)
  ipcMain.handle('personal:releasePreview', (event, source: string) => releaseCameraPreview(event.sender, source))
  ipcMain.handle('personal:openScrubPreview', (event, id: unknown) => {
    if (typeof id !== 'string' || id.length === 0) throw new Error('Video is not in the preview catalog')
    const file = cameraCatalogFile(id)
    const originalStr = file ? (file.sourceUrl || file.url) : ''
    let validProxy = false
    if (file && file.verifiedPreviewPair === true && /\.mp4$/i.test(file.name) && file.previewUrl && originalStr) {
      try {
        const proxy = new URL(file.previewUrl)
        const original = new URL(originalStr)
        validProxy = /^https?:$/.test(proxy.protocol)
          && /^https?:$/.test(original.protocol)
          && proxy.origin === original.origin
          && proxy.href !== original.href
          && /\.lrv$/i.test(proxy.searchParams.get('path') || proxy.pathname)
      } catch {
        validProxy = false
      }
    }
    if (!file || !validProxy) throw new Error('Video is not in the preview catalog')
    let scrubOwner = scrubOwners.get(event.sender)
    if (!scrubOwner) {
      scrubOwner = {}
      scrubOwners.set(event.sender, scrubOwner)
    }
    const lease = beginFramePreview(scrubOwner)
    return openCameraPreview(event.sender, file, lease, 'proxy')
  })
  ipcMain.handle('luna:previewFile', async (_event, file: LunaFile, _files, quality?: 'original' | 'proxy') => {
    // Personal's file-owner already holds the control session during gallery and transfer.
    const needsLegacySession = process.env.LUNA_PERSONAL_WIFI !== '1'
    const lease = quality ? beginFramePreview(_event.sender) : null
    if (quality) {
      if (quality !== 'original' && quality !== 'proxy') throw Error('Invalid quality')
      file = framePreviewFile(file.id, quality)
    }
    if (lease && quality === 'original' && /^https?:\/\//i.test(file.sourceUrl || file.url)) {
      for (const local of [file.downloadFilePath, file.localPath, file.cacheFilePath]) {
        if (local && /\.mp4$/i.test(local) && (await stat(local).catch(() => null))?.isFile()) {
          lease.controller.signal.throwIfAborted()
          lease.cachedPath = local
          return {source: pathToFileURL(local).href, cachedPath: local, name: file.name, fileName: file.name, kind: file.kind, frameToken: lease.token}
        }
      }
      if (needsLegacySession) await ctx.ensureCameraSessionForFile(file)
      return openCameraPreview(_event.sender, file, lease)
    }
    return ctx.enqueuePreviewTask(async () => {
      if (needsLegacySession) await ctx.ensureCameraSessionForFile(file)
      try {
        const result = await previewFile(file, quality)
        if (lease && result.cachedPath) {
          lease.cachedPath = result.cachedPath
          return { ...result, frameToken: lease.token }
        }
        return result
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error ?? '')
        const code = error && typeof error === 'object' && 'code' in error ? String((error as { code?: unknown }).code) : ''
        const scratchBlocked = code === 'ENOSPC'
          || /Viewer size limit reached|Viewer storage|Viewer directory|Unsafe viewer directory|camera preview byte limit/i.test(msg)
        if (scratchBlocked) {
          if (lease && quality === 'proxy' && /^https?:\/\//i.test(file.previewUrl ?? '')) {
            return openCameraPreview(_event.sender, file, lease, 'proxy')
          }
          const remoteUrl = file.sourceUrl || file.url || ''
          if (!quality && (file.kind === 'image' || file.kind === 'video') && /^https?:\/\//i.test(remoteUrl)) {
            const fallbackLease = beginFramePreview(_event.sender)
            return openCameraPreviewUrl(_event.sender, remoteUrl, file.name, fallbackLease, file.kind === 'video' ? 'video' : 'image')
          }
        }
        throw error
      }
    }, 2)
  })
  ipcMain.handle('personal:frameTimes', (event, token: string) => frameTimes(event.sender, token, getFfprobePath()))

  ipcMain.handle('luna:previewLivePhoto', async (_event, sourceUrl: string) => {
    return ctx.enqueuePreviewTask(async () => {
      return previewLivePhoto(sourceUrl)
    }, 2)
  })

  ipcMain.handle('luna:extractLivePhotoImage', async (_event, sourceUrl: string) => {
    return ctx.enqueuePreviewTask(async () => extractLivePhotoImage(sourceUrl), 2)
  })

  ipcMain.handle('personal:captureMetadata', (_event, id: string, source: string) => ctx.enqueuePreviewTask(async () => {
    const { galleryOriginal, cameraCaptureGroups, cameraPhotoMetadata, localTrailer } = await import('../media/personalMetadata')
    if (source === 'folder') {
      const local = await galleryOriginal((await getSettings()).personalGalleryFolder, id)
      if (!local) return { groups: [] }
      const file = localFileForPath(local)
      file.sourceUrl = file.url = pathToFileURL(local).href
      const metadata = await getMediaMetadata(file, local)
      const entries = /\.(?:mp4|jpe?g)$/i.test(local) ? await localTrailer(local).catch(() => []) : []
      if (entries.length) metadata.groups.push({ name: 'Camera trailer', entries })
      return metadata
    }
    if (source !== 'camera') return { groups: [] }
    const catalogPhoto = cameraCatalogFile(id)
    if (catalogPhoto && /\.(?:jpe?g|png|webp|heic|heif|tiff?)$/i.test(catalogPhoto.name)) {
      const photoMeta = await cameraPhotoMetadata(catalogPhoto)
      if (catalogPhoto !== cameraCatalogFile(id)) return { groups: [] }
      return { groups: photoMeta.groups }
    }
    const file = framePreviewFile(id, 'original')
    const probeCameraMoov = async () => {
      const base = 'http://192.168.42.1/storage_internal/DCIM/Camera01/'
      if (!/^VID_[\w-]+\.mp4$/i.test(file.name) || file.sourceUrl !== base + file.name) return { groups: [] }
      try {
        const [{ execFile }, { promisify }, { buildVideoMetadata }] = await Promise.all([
          import('node:child_process'),
          import('node:util'),
          import('../media/videoMetadata'),
        ])
        const { stdout } = await promisify(execFile)(getFfprobePath(), [
          '-v', 'quiet',
          '-rw_timeout', '5000000',
          '-print_format', 'json',
          '-show_streams',
          '-show_format',
          '-show_chapters',
          file.sourceUrl,
        ], { encoding: 'utf-8', timeout: 6500, env: directHttpEnv() })
        return await buildVideoMetadata(file, null, file.sourceUrl, JSON.parse(stdout), { skipDeviceInfo: true })
      } catch {
        return { groups: [] }
      }
    }
    const [trailerGroups, videoMeta] = await Promise.all([
      cameraCaptureGroups(file),
      probeCameraMoov(),
    ])
    if (file !== framePreviewFile(id, 'original')) return { groups: [] }
    const groups = [...videoMeta.groups, ...trailerGroups]
    if (!groups.some(g => g.name === '文件' || g.name === 'File') && Number.isSafeInteger(file.bytes) && (file.bytes ?? 0) > 0) {
      const bytes = file.bytes!
      const human = bytes >= 1_000_000_000 ? `${(bytes / 1_000_000_000).toFixed(2)} GB` : `${(bytes / 1_000_000).toFixed(1)} MB`
      groups.unshift({ name: '文件', entries: [{ key: 'size', value: String(bytes) }, { key: '文件大小', value: human }] })
    }
    return { groups }
  }, 1))

  ipcMain.handle('luna:metadata', async (_event, file: LunaFile, cachedPath?: string | null) => {
    return ctx.enqueuePreviewTask(async () => {
      await ctx.ensureCameraSessionForFile(file, undefined, cachedPath)
      return getMediaMetadata(file, cachedPath)
    }, 1)
  })

  ipcMain.handle('luna:metadataByPath', async (_event, filePath: string) => {
    return ctx.enqueuePreviewTask(async () => {
      return getMediaMetadata(localFileForPath(filePath), filePath)
    }, 1)
  })

  ipcMain.handle('files:reveal', (_event, filePath: string) => revealFile(filePath))
  ipcMain.handle('files:openPath', (_event, targetPath: string) => openPath(targetPath))
  ipcMain.handle('files:openPhotosApp', async () => openPhotosApp())
  ipcMain.handle('files:deleteLocal', () => {throw Error('Use Delete from PC/NAS in the gallery.')})

  ipcMain.handle('luna:downloadFiles', async (_event, files: LunaFile[], targetDir?: unknown) => {
    const settings = await getSettings()
    const requestedTargetDir = requestedDirectory(targetDir)
    const localResourcesDir = requestedTargetDir ?? getLocalResourcesDir(settings)
    logMainInfo(`[下载] 开始下载文件`, { fileCount: files.length, fileNames: files.map((file) => file.name).slice(0, 5).join(', ') + (files.length > 5 ? `...(+${files.length - 5})` : '') })

    const controller = new AbortController()
    ctx.activeDownloadControllers.add(controller)
    const task = downloadFiles(files, localResourcesDir, (progress: DownloadProgress) => {
      ctx.win?.webContents.send('download:progress', progress)
    }, controller.signal, requestedTargetDir ? false : settings.organizeDownloadsByDate ?? false)
    ctx.activeDownloadTasks.add(task)
    try {
      const summary = await task
      const effectiveSettings = nasSyncService.getEffectiveSettings(settings)
      if (effectiveSettings.nasSync?.enabled && effectiveSettings.nasSync.autoSync && summary.completed.length > 0) {
        const syncPaths = summary.completed.flatMap((completed) => {
          const sourceFile = files.find((file) => file.name === completed.name)
          const rawName = sourceFile?.rawCompanion?.downloadName
          return rawName
            ? [completed.path, path.join(path.dirname(completed.path), safeName(rawName))]
            : [completed.path]
        })
        void nasSyncService.enqueueFiles(syncPaths).catch((error) => {
          logMainWarn('[下载] 自动加入 NAS 同步失败', { error: error instanceof Error ? error.message : String(error) })
        })
      }
      return summary
    } finally {
      ctx.activeDownloadControllers.delete(controller)
      ctx.activeDownloadTasks.delete(task)
    }
  })

  ipcMain.handle('luna:cancelDownloads', async () => {
    const controllers = [...ctx.activeDownloadControllers]
    const tasks = [...ctx.activeDownloadTasks]
    logMainInfo('[下载] 收到取消请求', {
      activeControllerCount: controllers.length,
      activeTaskCount: tasks.length,
    })
    for (const controller of controllers) controller.abort()
    const results = await Promise.allSettled(tasks)
    logMainInfo('[下载] 取消请求处理完成', {
      activeControllerCount: ctx.activeDownloadControllers.size,
      activeTaskCount: ctx.activeDownloadTasks.size,
      rejectedTaskCount: results.filter((result) => result.status === 'rejected').length,
    })
  })
}
