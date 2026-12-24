import { createMediaListRow, bindMediaListEnrichment } from './personal-media-row.js'
import { formatClipLocalTime } from './src/shared/galleryShootingTime.ts'
import './personal-shooting-recent.css'
import { T, installPlayer, bindTransport } from './personal-design.js'
import { cleanLiveError } from './personal-live-workspace.js'

const playIconSvg = '<svg aria-hidden="true" viewBox="0 0 24 24" fill="currentColor"><path d="M7 5l12 7-12 7z"/></svg>'

export function openShootingRecentModal({ liveApi, onChanged, onMessage, onClosed }) {
  const opener = document.activeElement
  const dialog = document.createElement('dialog')
  dialog.className = 'shooting-recent-dialog'
  dialog.setAttribute('aria-label', 'Recent clips on camera')
  dialog.innerHTML =
    '<div class="sr-head"><h2>Recent clips on camera</h2><button type="button" class="dismiss sr-close" aria-label="Close">&times;</button></div>'
    + '<p class="sr-banner" hidden role="status">Live view paused for playback - will automatically resume and restore gimbal position when closed.</p>'
    + '<div class="sr-body">'
    + '<div class="sr-list" role="listbox" aria-label="Camera clips"></div>'
    + '<div class="sr-preview-col">'
    + '<div class="sr-footer">'
    + '<span class="dim sr-status" role="status"></span>'
    + '<div class="sr-delete-wrap">'
    + '<button type="button" class="danger-action sr-delete-btn" disabled>Delete from camera</button>'
    + '<button type="button" class="danger-action sr-confirm-del" hidden>Confirm permanent delete</button>'
    + '<button type="button" class="sr-cancel-del" hidden>Cancel</button>'
    + '</div>'
    + '</div>'
    + '<small class="viewer-hints">Space: play/pause \u00b7 Left/Right: seek \u00b7 Up/Down: prev/next \u00b7 M: mute \u00b7 F: fullscreen</small>'
    + '</div></div>'

  const tpl = document.createElement('template')
  tpl.innerHTML = T.viewer
  const playerEl = tpl.content.querySelector('.player')
  const view = playerEl.querySelector('.view')
  const stage = document.createElement('div')
  stage.className = 'view-stage'
  view.replaceWith(stage)
  stage.append(view)
  playerEl.querySelector('.scene')?.remove()
  playerEl.querySelector('.clip-actions')?.remove()

  const edgePrevBtn = playerEl.querySelector('.edge-skip.prev')
  const edgeNextBtn = playerEl.querySelector('.edge-skip.next')
  edgePrevBtn.type = 'button'
  edgeNextBtn.type = 'button'
  edgePrevBtn.disabled = true
  edgeNextBtn.disabled = true

  const seek = playerEl.querySelector('#seek')
  const bufferTrack = document.createElement('div')
  bufferTrack.className = 'buffer-track'
  bufferTrack.setAttribute('aria-hidden', 'true')
  bufferTrack.style.setProperty('--buffer-left', '0%')
  bufferTrack.style.setProperty('--buffer-end', '0%')
  seek.after(bufferTrack)

  const notice = document.createElement('span')
  notice.className = 'video-status sr-empty'
  notice.setAttribute('role', 'status')
  notice.textContent = 'Loading camera clips...'
  view.append(notice)

  const dock = playerEl.querySelector('.dock')
  dock.hidden = true
  const playBtn = playerEl.querySelector('#play')
  const muteBtn = playerEl.querySelector('#mute')
  const volumeInput = playerEl.querySelector('#volume')
  const clockEl = playerEl.querySelector('#clock')
  const fsClipName = playerEl.querySelector('.fs-clip-name')
  const dockPrevBtn = playerEl.querySelector('[aria-label="Previous clip"]')
  const dockNextBtn = playerEl.querySelector('[aria-label="Next clip"]')
  const speedBtns = [...playerEl.querySelectorAll('.speed-strip button')]
  seek.disabled = true
  playBtn.disabled = true
  if (fsClipName) fsClipName.textContent = ''
  dockPrevBtn.disabled = true
  dockNextBtn.disabled = true

  const previewCol = dialog.querySelector('.sr-preview-col')
  previewCol.prepend(playerEl)

  const closeBtn = dialog.querySelector('.sr-close')
  const banner = dialog.querySelector('.sr-banner')
  const listEl = dialog.querySelector('.sr-list')
  const statusEl = dialog.querySelector('.sr-status')
  const deleteBtn = dialog.querySelector('.sr-delete-btn')
  const confirmDelBtn = dialog.querySelector('.sr-confirm-del')
  const cancelDelBtn = dialog.querySelector('.sr-cancel-del')

  let clips = []
  let activeClip = null
  let activeSource = null
  let activeMedia = null
  let mediaAbort = null
  let enrichmentAbort = null
  let enrichment = null
  let disposePlayer = null
  let closed = false
  let deleting = false
  let selectSeq = 0

  const resetDeleteConfirm = () => {
    confirmDelBtn.hidden = true
    cancelDelBtn.hidden = true
    deleteBtn.hidden = false
    deleteBtn.disabled = deleting || !activeClip
  }

  const syncNavButtons = () => {
    const idx = activeClip ? clips.findIndex((c) => c.path === activeClip.path) : -1
    const disablePrev = deleting || idx <= 0
    const disableNext = deleting || idx < 0 || idx >= clips.length - 1
    edgePrevBtn.disabled = dockPrevBtn.disabled = disablePrev
    edgeNextBtn.disabled = dockNextBtn.disabled = disableNext
  }

  const resetTransport = () => {
    seek.oninput = playBtn.onclick = muteBtn.onclick = volumeInput.oninput = null
    for (const choice of speedBtns) choice.onclick = null
    seek.max = 1
    seek.value = 0
    seek.disabled = true
    playBtn.disabled = true
    playBtn.innerHTML = playIconSvg
    playBtn.ariaLabel = playBtn.title = 'Play'
    clockEl.textContent = '00:00 / --:--'
    bufferTrack.style.setProperty('--buffer-left', '0%')
    bufferTrack.style.setProperty('--buffer-end', '0%')
  }

  const setStageStatus = (text, retryable = false) => {
    notice.replaceChildren()
    if (text) notice.append(text)
    notice.style.pointerEvents = retryable ? 'auto' : ''
    if (retryable) {
      const retry = document.createElement('button')
      retry.type = 'button'
      retry.textContent = 'Retry'
      retry.style.marginLeft = '8px'
      retry.onclick = () => {
        if (closed || deleting || !activeClip) return
        view.focus({ preventScroll: true })
        void selectClip(activeClip)
      }
      notice.append(' ', retry)
    }
    notice.hidden = !text
  }

  const stopActiveMedia = (releaseViaIpc = true) => {
    if (mediaAbort) {
      mediaAbort.abort()
      mediaAbort = null
    }
    if (activeMedia) {
      const el = activeMedia
      activeMedia = null
      el.onloadedmetadata = el.ontimeupdate = el.onpause = el.onplay = el.onload = el.onerror = null
      if (el.tagName === 'VIDEO') {
        el.pause()
        el.removeAttribute('src')
        el.load()
      }
      el.remove()
    }
    resetTransport()
    view.style.aspectRatio = ''
    view.classList.remove('photo-surface', 'video-surface')
    dock.classList.remove('photo-mode')
    disposePlayer?.resetZoom?.()
    dock.hidden = true
    if (activeSource) {
      const src = activeSource
      activeSource = null
      if (releaseViaIpc) window.personal?.releasePreview?.(src)
    }
  }

  const cleanupAndClose = async () => {
    if (closed) return
    closed = true
    selectSeq += 1
    enrichmentAbort?.abort()
    enrichmentAbort = null
    enrichment = null
    const src = activeSource
    const hasCloseIpc = typeof liveApi?.closeRecentClipPreview === 'function'
    stopActiveMedia(!hasCloseIpc)
    disposePlayer?.()
    disposePlayer = null
    if (dialog.open) dialog.close()
    dialog.remove()
    if (opener?.isConnected) opener.focus({ preventScroll: true })
    try {
      if (hasCloseIpc) {
        const res = await liveApi.closeRecentClipPreview(src || '')
        if (res?.resumedLive) {
          onMessage?.(res.restoredPose ? 'Live view resumed and gimbal position restored.' : 'Live view resumed.')
        }
      }
    } catch (err) {
      onMessage?.(cleanLiveError(err))
    } finally {
      onClosed?.()
    }
  }

  const stepClip = (delta) => {
    if (closed || deleting || !activeClip) return
    const idx = clips.findIndex((c) => c.path === activeClip.path)
    if (idx < 0) return
    const next = clips[idx + delta]
    if (next) void selectClip(next)
  }

  edgePrevBtn.onclick = dockPrevBtn.onclick = () => stepClip(-1)
  edgeNextBtn.onclick = dockNextBtn.onclick = () => stepClip(1)
  closeBtn.onclick = () => void cleanupAndClose()
  dialog.oncancel = (e) => { e.preventDefault(); void cleanupAndClose() }

  async function selectClip(clip) {
    if (closed || deleting || !clip) return
    const seq = ++selectSeq
    stopActiveMedia(true)
    activeClip = clip
    resetDeleteConfirm()
    for (const el of listEl.querySelectorAll('.sr-item')) {
      el.setAttribute('aria-current', String(el.dataset.path === clip.path))
    }
    if (fsClipName) fsClipName.textContent = clip.name
    syncNavButtons()
    setStageStatus('Opening preview...')
    const isVideo = clip.kind === 'video'
    view.classList.toggle('video-surface', isVideo)
    view.classList.toggle('photo-surface', !isVideo)
    view.style.aspectRatio = isVideo ? '16/9' : ''
    dock.hidden = false
    dock.classList.toggle('photo-mode', !isVideo)
    dialog._syncZoomLabel?.()
    statusEl.textContent = clip.name
    try {
      const opened = await liveApi.openRecentClipPreview(clip)
      if (closed || seq !== selectSeq) {
        if (!closed && opened?.source) window.personal?.releasePreview?.(opened.source)
        return
      }
      activeSource = opened.source
      banner.hidden = !opened.pausedLive
      if (opened.pausedLive === true) enrichment?.retryVisible()
      const abort = new AbortController()
      mediaAbort = abort
      const on = (el, event, fn) => el.addEventListener(event, fn, { signal: abort.signal })
      if (opened.kind === 'video') {
        const video = document.createElement('video')
        video.preload = 'metadata'
        activeMedia = video
        let decoded = false
        let failed = false
        video.style.visibility = 'hidden'
        bindTransport(dialog, video)
        const guard = (fn) => () => {
          if (closed || seq !== selectSeq || failed || abort.signal.aborted) return
          fn()
        }
        const usable = guard(() => {
          if (video.seeking || video.readyState < 2) return
          decoded = true
          video.style.visibility = ''
          setStageStatus(video.paused || video.readyState >= 3 ? '' : 'Buffering...')
        })
        const paintBuffer = guard(() => {
          const ranges = video.buffered
          const t = video.currentTime
          const d = video.duration
          let end = t
          for (let i = 0; i < ranges.length; i += 1) {
            if (ranges.start(i) <= t && t < ranges.end(i)) {
              end = Math.min(d, ranges.end(i))
              break
            }
          }
          const fraction = Number.isFinite(d) && d > 0 ? 100 / d : 0
          bufferTrack.style.setProperty('--buffer-left', `${t * fraction}%`)
          bufferTrack.style.setProperty('--buffer-end', `${end * fraction}%`)
        })
        on(video, 'loadedmetadata', guard(() => {
          seek.disabled = !Number.isFinite(video.duration)
          video.play().catch(() => {})
        }))
        on(video, 'durationchange', guard(() => {
          seek.disabled = !Number.isFinite(video.duration)
        }))
        for (const ev of ['loadeddata', 'canplay', 'playing', 'seeked']) on(video, ev, usable)
        for (const ev of ['waiting', 'stalled', 'seeking']) {
          on(video, ev, guard(() => {
            if (decoded && (!video.paused || video.seeking) && video.readyState < 3) {
              setStageStatus('Buffering...')
            }
          }))
        }
        on(video, 'pause', guard(() => {
          if (decoded) setStageStatus('')
        }))
        for (const ev of ['progress', 'durationchange', 'timeupdate', 'seeking', 'seeked', 'canplay', 'emptied']) {
          on(video, ev, paintBuffer)
        }
        on(video, 'error', () => {
          if (closed || seq !== selectSeq || failed || abort.signal.aborted) return
          failed = true
          stopActiveMedia(true)
          setStageStatus('Cannot play this video.', true)
        })
        video.src = opened.source
        if (video.readyState >= 1) {
          seek.disabled = !Number.isFinite(video.duration)
          video.play().catch(() => {})
        }
      } else {
        const img = document.createElement('img')
        img.alt = clip.name
        activeMedia = img
        bindTransport(dialog, img)
        on(img, 'load', () => {
          if (closed || seq !== selectSeq || abort.signal.aborted) return
          setStageStatus('')
        })
        on(img, 'error', () => {
          if (closed || seq !== selectSeq || abort.signal.aborted) return
          activeMedia?.remove()
          activeMedia = null
          setStageStatus('Cannot display this photo.', true)
        })
        img.src = opened.source
      }
      deleteBtn.disabled = false
    } catch (err) {
      if (closed || seq !== selectSeq) return
      const msg = cleanLiveError(err)
      dock.hidden = true
      setStageStatus(msg, true)
      statusEl.textContent = msg
    }
  }

  function renderList() {
    enrichmentAbort?.abort()
    enrichmentAbort = new AbortController()
    enrichment = null
    listEl.replaceChildren()
    if (!clips.length) {
      if (fsClipName) fsClipName.textContent = ''
      dock.hidden = true
      deleteBtn.disabled = true
      syncNavButtons()
      setStageStatus('No clips on camera.')
      return
    }
    const items = []
    for (const clip of clips) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'sr-item'
      btn.dataset.path = clip.path
      btn.setAttribute('aria-current', String(activeClip?.path === clip.path))
      const rowHandle = createMediaListRow({
        name: clip.name,
        kind: clip.kind,
        thumbnailUrl: clip.thumbnailUrl ?? null,
        duration: clip.duration ?? null,
        bytes: clip.bytes ?? null,
        timeText: formatClipLocalTime(clip),
        pillText: clip.isSessionNew ? 'New' : null,
        pillClass: 'sr-new-pill',
        nameClass: 'sr-item-name',
      })
      btn.append(rowHandle.el)
      btn.onclick = (e) => {
        void selectClip(clip)
        if (e.detail > 0) view.focus({ preventScroll: true })
      }
      listEl.append(btn)
      items.push({
        el: btn,
        name: clip.name,
        clip,
        row: rowHandle,
        needsProbe: () => {
          const st = rowHandle.getState()
          const missingBytes = !Number.isSafeInteger(st.bytes) || st.bytes < 0
          const canFetchThumb = clip.kind === 'photo'
            ? !st.thumbnailUrl
            : Boolean(clip.verifiedPreviewPair && clip.previewUrl && (!st.thumbnailUrl || st.duration === null))
          return missingBytes || canFetchThumb
        },
      })
    }
    enrichment = bindMediaListEnrichment({
      root: listEl,
      items,
      signal: enrichmentAbort.signal,
      maxConcurrency: 2,
      resolveCached: typeof window.personal?.cachedMediaMeta === 'function'
        ? (names) => window.personal.cachedMediaMeta(names)
        : undefined,
      loadItem: typeof liveApi?.probeRecentClipMeta === 'function'
        ? async (item) => {
          const res = await liveApi.probeRecentClipMeta(item.clip)
          if (!res || res.authBlocked) return res
          if (res.thumbnailUrl) item.clip.thumbnailUrl = res.thumbnailUrl
          if (typeof res.duration === 'number' && Number.isFinite(res.duration) && res.duration > 0) {
            item.clip.duration = res.duration
          }
          if (typeof res.bytes === 'number' && Number.isSafeInteger(res.bytes) && res.bytes >= 0) {
            item.clip.bytes = res.bytes
          }
          return res
        }
        : undefined,
    })
  }

  deleteBtn.onclick = () => {
    if (!activeClip || deleting) return
    deleteBtn.hidden = true
    confirmDelBtn.hidden = false
    cancelDelBtn.hidden = false
    cancelDelBtn.focus()
  }
  cancelDelBtn.onclick = resetDeleteConfirm
  confirmDelBtn.onclick = async () => {
    if (!activeClip || closed || deleting) return
    const target = activeClip
    const deletedIdx = clips.findIndex((c) => c.path === target.path)
    deleting = true
    selectSeq += 1
    confirmDelBtn.disabled = cancelDelBtn.disabled = true
    syncNavButtons()
    statusEl.textContent = `Deleting ${target.name}...`
    stopActiveMedia(true)
    let deleted = false
    try {
      const res = await liveApi.deleteRecentClip(target.path)
      if (closed) return
      if (!res?.ok) throw new Error(res?.failed?.[0] || 'Camera refused deletion')
      clips = clips.filter((c) => c.path !== target.path)
      activeClip = null
      if (fsClipName) fsClipName.textContent = ''
      renderList()
      onChanged?.(clips)
      statusEl.textContent = `Deleted ${target.name} from camera.`
      deleted = true
    } catch (err) {
      if (!closed) {
        const msg = cleanLiveError(err)
        setStageStatus(msg)
        statusEl.textContent = msg
      }
    } finally {
      deleting = false
      confirmDelBtn.disabled = cancelDelBtn.disabled = false
      resetDeleteConfirm()
      syncNavButtons()
    }
    if (closed || !deleted) return
    if (clips.length) {
      const nextClip = clips[Math.min(Math.max(0, deletedIdx), clips.length - 1)]
      void selectClip(nextClip)
    } else {
      setStageStatus('No clips remaining.')
    }
  }

  document.body.append(dialog)
  dialog.showModal()
  disposePlayer = installPlayer(dialog, { keepTabNavigation: true })

  void (async () => {
    try {
      clips = (await liveApi.listRecentClips()) || []
      if (closed) return
      renderList()
      syncNavButtons()
      onChanged?.(clips)
      if (clips.length) void selectClip(clips[0])
    } catch (err) {
      if (!closed) setStageStatus(cleanLiveError(err))
    }
  })()

  return () => { void cleanupAndClose() }
}
