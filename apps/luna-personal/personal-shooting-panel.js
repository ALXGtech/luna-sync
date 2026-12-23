// Shooting Tab UI - thin adapter over shared mountLiveWorkspace.
// Shares identical 3-zone layout, 16:9 viewfinder, assists, unified 2D Gimbal, and Auto / PRO Camera Controls dock with Webcam.
import {
  mountLiveWorkspace,
  cleanLiveError,
  createRecFormatControls,
  createGimbalToggle,
} from './personal-live-workspace.js'
import { openShootingRecentModal } from './personal-shooting-recent.js'

export function mountShootingTab(article, options = {}) {
  const { liveApi, lunaApi, onOpenDownloads, onMessage } = options

  let fmt = null
  let recentBtn = null
  let recentRefreshTimer = null
  let closeRecentModal = null
  let sessionNewCount = 0
  let shootingActive = false

  function updateRecentBadge(clips) {
    sessionNewCount = Array.isArray(clips) ? clips.filter((c) => c?.isSessionNew).length : 0
    if (!recentBtn) return
    recentBtn.textContent = sessionNewCount > 0 ? `Recent clips (${sessionNewCount})` : 'Recent clips'
  }

  function scheduleRecentRefresh(delayMs = 600) {
    if (!liveApi?.listRecentClips) return
    clearTimeout(recentRefreshTimer)
    recentRefreshTimer = setTimeout(async () => {
      recentRefreshTimer = null
      if (!shootingActive || !recentBtn) return
      try {
        const list = await liveApi.listRecentClips()
        if (shootingActive && recentBtn) updateRecentBadge(list)
      } catch { /* ignore */ }
    }, delayMs)
  }

  return mountLiveWorkspace(article, {
    consumer: 'shooting',
    liveApi,
    lunaApi,
    onOpenDownloads,
    onMessage,
    startLabel: 'Connect Live View',
    stopLabel: 'Disconnect Live View',
    placeholderText: 'Click Connect Live View to open the Wi-Fi camera monitor.',
    showShutter: true,
    showRecPill: true,
    releaseOnUnmount: true,
    isPhotoMode: () => fmt?.isPhotoMode() ?? false,
    getRecordMode: () => fmt?.getRecordMode() ?? 'video',
    mountHudLeft(container, ctx) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'sh-recent-btn'
      btn.disabled = true
      btn.title = 'Review or delete recent clips without leaving Shooting'
      btn.textContent = 'Recent clips'
      const statusPill = container.querySelector('.lw-status-pill')
      if (statusPill) statusPill.after(btn)
      else container.append(btn)

      recentBtn = btn
      shootingActive = ctx.getStatus().shootingActive === true
      recentBtn.disabled = !shootingActive
      recentBtn.onclick = () => {
        if (!liveApi?.listRecentClips || closeRecentModal) return
        ctx.viewfinder?.setSuspended?.(true)
        try {
          closeRecentModal = openShootingRecentModal({
            liveApi,
            onChanged: (clips) => updateRecentBadge(clips),
            onMessage: (msg) => { if (!ctx.isDisposed?.()) ctx.setNote(msg) },
            onClosed: () => {
              closeRecentModal = null
              if (!ctx.isDisposed?.()) ctx.viewfinder?.setSuspended?.(false)
            },
          })
        } catch (err) {
          ctx.viewfinder?.setSuspended?.(false)
          if (!ctx.isDisposed?.()) ctx.setNote(cleanLiveError(err))
          throw err
        }
      }

      return () => {
        clearTimeout(recentRefreshTimer)
        recentRefreshTimer = null
        recentBtn = null
        const close = closeRecentModal
        closeRecentModal = null
        close?.()
        if (!ctx.isDisposed?.()) ctx.viewfinder?.setSuspended?.(false)
        btn.remove()
      }
    },
    mountHudRight(container, ctx) {
      fmt = createRecFormatControls(ctx)
      const gimbalToggle = createGimbalToggle(ctx)
      container.append(...fmt.elements, gimbalToggle)
      return () => {
        fmt = null
      }
    },
    onStatus(status) {
      shootingActive = status.shootingActive === true
      if (recentBtn) recentBtn.disabled = !shootingActive
      if (!shootingActive) {
        clearTimeout(recentRefreshTimer)
        recentRefreshTimer = null
        updateRecentBadge([])
      }
    },
    onCaptureFinished() {
      scheduleRecentRefresh(600)
    },
    onReadout(s, shootingMode) {
      fmt?.applyReadout(s, shootingMode)
    },
  })
}
