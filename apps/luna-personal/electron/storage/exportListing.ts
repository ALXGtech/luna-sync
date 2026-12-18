import {readdir, lstat} from 'node:fs/promises'
import {join} from 'node:path'
import type {LunaFile} from '../../src/shared/types'
import {localCaptureDate} from './localCaptureDate'
import {filenameShootingTime} from '../../src/shared/galleryShootingTime'

export async function listExportFiles(exportDirs: string | string[], strict = false): Promise<LunaFile[]> {
  const files: LunaFile[] = []
  for (const dir of new Set(Array.isArray(exportDirs) ? exportDirs : [exportDirs])) {
    if (!dir) continue
    try {
      for (const entry of await readdir(dir, {withFileTypes: true})) {
        if (entry.name.startsWith('.') || !entry.isFile()) continue
        const fullPath = join(dir, entry.name)
        const info = await lstat(fullPath,{bigint:true}).catch(error => {
          if (error.code === 'ENOENT') return null // File removed during enumeration.
          throw error
        })
        if (!info) continue
        const capturedAt = strict && info.isFile() && /\.(mp4|jpe?g)$/i.test(entry.name) && !filenameShootingTime(entry.name)
          ? await localCaptureDate(fullPath, Number(info.size), [info.dev,info.ino,info.ctimeNs,info.mtimeNs,info.size].join(':')) : null
        files.push({
          id: fullPath, name: entry.name, downloadName: entry.name,
          url: '', sourceUrl: '', kind: 'image',
          extension: entry.name.split('.').pop() || '',
          bytes: Number(info.size), width: 0, height: 0,
          ...(capturedAt ? {capturedAt} : {}),
          ...(strict && info.isFile() && info.ino && info.nlink===1n ? {deleteIdentity:[info.dev,info.ino,info.birthtimeNs,info.ctimeNs,info.mtimeNs,info.size].join(':')} : {}),
          downloadFilePath: fullPath, localPath: fullPath,
        } as unknown as LunaFile)
      }
    } catch (error) { if (strict) throw error }
  }
  return files
}
