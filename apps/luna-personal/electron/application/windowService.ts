import { app, BrowserWindow, dialog } from 'electron'
import { existsSync } from 'node:fs'
import path from 'node:path'
import type { WindowCloseBehavior } from '../../src/shared/types'
import { startupWindowState } from '../infrastructure/startupWindowState'

export const WINDOWS_APP_USER_MODEL_ID = 'com.alxgtech.lunasync'

let appQuitting = false
function isPersonalLaunch(): boolean {
  return process.env.LUNA_PERSONAL_WIFI === '1' || Boolean(process.env.LUNA_PERSONAL_HOME)
}
let windowCloseBehavior: WindowCloseBehavior = isPersonalLaunch() ? 'quit' : 'hide'

app.on('before-quit', () => {
  appQuitting = true
})

export function setMainWindowCloseBehavior(behavior: WindowCloseBehavior | undefined): void {
  windowCloseBehavior = !isPersonalLaunch() && behavior === 'hide' ? 'hide' : 'quit'
}

export function getMainWindowCloseBehavior(): WindowCloseBehavior {
  return windowCloseBehavior
}

interface MainWindowOptions {
  devServerUrl: string | undefined
  iconPath: string
  preloadPath: string
  rendererDist: string
  hasActiveDownloads: () => boolean
  hasActiveExports: () => boolean
  abortDownloads: () => void
  abortExports: () => void
  getWindowCloseBehavior: () => WindowCloseBehavior
}

export function activateMainWindow(win: BrowserWindow): void {
  if (startupWindowState.pending || win.isDestroyed()) return
  if (win.isMinimized()) win.restore()
  if (!win.isVisible()) win.show()
  win.focus()
  if (process.platform === 'darwin') app.focus({ steal: true })
}

export function createMainWindow(options: MainWindowOptions): BrowserWindow {
  let forceQuitAfterTaskCancel = false
  const win = new BrowserWindow({
    title: 'Luna Sync by ALXGtech',
    width: 1280,
    height: 820,
    minWidth: 1040,
    minHeight: 680,
    fullscreenable: true,
    show: false,
    icon: options.iconPath,
    autoHideMenuBar: true,
    webPreferences: {
      preload: options.preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: false,
    },
  })

  if (process.platform === 'win32' && typeof win.setAppDetails === 'function') {
    const appRoot = path.resolve(options.rendererDist, '..')
    const icoCandidate = path.join(appRoot, 'build', 'icon.ico')
    const appIcon = existsSync(icoCandidate) ? icoCandidate : options.iconPath
    const bundleLauncher = path.resolve(appRoot, '..', '..', 'LunaSync.exe')
    const details: Electron.AppDetailsOptions = {
      appId: WINDOWS_APP_USER_MODEL_ID,
      appIconPath: appIcon,
      appIconIndex: 0,
      relaunchDisplayName: 'Luna Sync',
    }
    if (existsSync(bundleLauncher)) {
      details.relaunchCommand = `"${bundleLauncher}"`
    }
    win.setAppDetails(details)
  }

  // Keep win.setTitle() from being overwritten by HTML <title>
  win.on('page-title-updated', (event) => {
    event.preventDefault()
  })

  win.once('ready-to-show', () => activateMainWindow(win))

  win.webContents.session.setPermissionRequestHandler((contents, permission, callback, details) => {
    callback(permission === 'media' || permission === 'unknown' ||
      (permission === 'fullscreen' && contents === win.webContents && details.isMainFrame))
  })

  win.on('close', (event) => {
    const hasDownloadTasks = options.hasActiveDownloads()
    const hasExportTasks = options.hasActiveExports()
    if (forceQuitAfterTaskCancel) return

    if (!hasDownloadTasks && !hasExportTasks) {
      if (!appQuitting && options.getWindowCloseBehavior() === 'hide') {
        event.preventDefault()
        win.hide()
      }
      return
    }

    event.preventDefault()
    const tasks = [
      hasDownloadTasks ? 'downloads' : null,
      hasExportTasks ? 'exports' : null,
    ].filter(Boolean).join(' and ')
    const result = dialog.showMessageBoxSync(win, {
      type: 'warning',
      buttons: ['Keep open', 'Stop tasks and quit'],
      defaultId: 0,
      cancelId: 0,
      title: 'Tasks still running',
      message: `Active ${tasks} still in progress.`,
      detail: 'Active tasks will be stopped before closing. Incomplete files will not be deleted.',
      noLink: true,
    })
    if (result !== 1) return

    options.abortDownloads()
    options.abortExports()
    forceQuitAfterTaskCancel = true
    win.close()
  })

  if (options.devServerUrl) {
    win.loadURL(options.devServerUrl)
  } else {
    win.loadFile(path.join(options.rendererDist, 'index.html'))
  }

  return win
}

export function appIconPath(appRoot: string): string {
  if (process.platform === 'darwin') {
    return app.isPackaged ? path.join(process.resourcesPath, 'icon.icns') : path.join(appRoot, 'build', 'icon.icns')
  }
  if (process.platform === 'win32') {
    const ico = app.isPackaged ? path.join(process.resourcesPath, 'icon.ico') : path.join(appRoot, 'build', 'icon.ico')
    if (existsSync(ico)) return ico
  }
  if (app.isPackaged) return path.join(process.resourcesPath, 'icon.png')
  return path.join(appRoot, 'build', 'icon.png')
}

export function appTrayIconPath(appRoot: string): string {
  if (process.platform === 'darwin') {
    if (app.isPackaged) return path.join(process.resourcesPath, 'tray-template.png')
    return path.join(appRoot, 'build', 'tray-template.png')
  }
  if (app.isPackaged) return path.join(process.resourcesPath, 'icon.png')
  return path.join(appRoot, 'build', 'icon.png')
}
