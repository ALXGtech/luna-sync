import { formatSize, validBytes } from './personal-gallery-size.js'
import { galleryDuration } from './personal-gallery-duration.js'
import { subscribeThumbnailReady, latestThumbnailReady } from './src/lib/thumbnailReady.ts'

const PHOTO_EXT_RE = /\.(?:jpe?g|png|webp|gif|bmp|tiff?|heic|heif|avif|dng)$/i
const VIDEO_EXT_RE = /\.(?:mp4|mov|insv|lrv|m4v|avi|mkv|webm|wmv|mts)$/i
const SAFE_THUMB_RE = /^(?:file:\/\/|https?:\/\/|data:image\/(?:png|jpeg|webp);base64,)/i

const PHOTO_ICON_SVG = '<svg class="ml-icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"></rect><circle cx="8.5" cy="8.5" r="1.3"></circle><path d="m4 18 5-5 3 3 4-6 4 6"></path></svg>'
const VIDEO_ICON_SVG = '<svg class="ml-icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="5" width="14" height="14" rx="2"></rect><path d="m16 10 6-4v12l-6-4z"></path></svg>'

export function inferMediaKind(name, explicitKind) {
  if (explicitKind === 'photo' || explicitKind === 'image') return 'photo'
  if (explicitKind === 'video' || explicitKind === 'lrv') return 'video'
  const s = String(name || '')
  if (PHOTO_EXT_RE.test(s)) return 'photo'
  if (VIDEO_EXT_RE.test(s)) return 'video'
  return 'video'
}

function safeThumbnailUrl(url) {
  if (typeof url !== 'string' || !url.trim()) return null
  const trimmed = url.trim()
  if (!SAFE_THUMB_RE.test(trimmed)) return null
  if (/^https?:/i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed)
      if (!/^https?:$/.test(parsed.protocol)) return null
      const target = parsed.searchParams.get('path') || parsed.pathname
      if (/\.(?:mp4|mov|insv|lrv|m4v)$/i.test(target)) return null
    } catch {
      return null
    }
  }
  return trimmed
}

function formatDurationLabel(name, kind, seconds) {
  if (kind !== 'video' || typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return ''
  return galleryDuration({ name: /\.mp4$|\.mov$|\.insv$|\.lrv$/i.test(String(name || '')) ? name : 'clip.mp4' }, seconds)
}

export function createMediaListRow(opts = {}) {
  const name = String(opts.name || '')
  const kind = inferMediaKind(name, opts.kind)
  const compact = Boolean(opts.compact)
  const thumbW = compact ? 48 : 56
  const thumbH = compact ? 27 : 32

  const state = {
    name,
    kind,
    thumbnailUrl: null,
    duration: null,
    bytes: null,
    sizeText: typeof opts.sizeText === 'string' ? opts.sizeText : null,
    timeText: typeof opts.timeText === 'string' ? opts.timeText : '',
    hasNote: false,
  }

  const row = document.createElement('span')
  row.className = compact ? 'ml-row ml-compact' : 'ml-row'

  const thumb = document.createElement('span')
  thumb.className = 'ml-thumb'
  thumb.setAttribute('aria-hidden', 'true')

  const fallback = document.createElement('span')
  fallback.className = 'ml-fallback'
  fallback.innerHTML = kind === 'photo' ? PHOTO_ICON_SVG : VIDEO_ICON_SVG

  const durBadge = document.createElement('span')
  durBadge.className = 'ml-dur'
  durBadge.hidden = true

  thumb.append(fallback, durBadge)

  const body = document.createElement('span')
  body.className = 'ml-body'

  const title = document.createElement('span')
  title.className = 'ml-title'

  const nameEl = opts.nameElement instanceof HTMLElement ? opts.nameElement : document.createElement('span')
  nameEl.classList.add('ml-name')
  if (opts.nameClass) {
    for (const cls of String(opts.nameClass).split(/\s+/).filter(Boolean)) nameEl.classList.add(cls)
  }
  if (!(opts.nameElement instanceof HTMLElement)) {
    nameEl.textContent = name
    nameEl.title = name
  }
  title.append(nameEl)

  let pillEl = null
  const setPill = (text, pillClass) => {
    if (!text) {
      pillEl?.remove()
      pillEl = null
      return
    }
    if (!pillEl) {
      pillEl = document.createElement('span')
      pillEl.className = 'ml-pill'
      const clsName = pillClass || opts.pillClass
      if (clsName) {
        for (const cls of String(clsName).split(/\s+/).filter(Boolean)) pillEl.classList.add(cls)
      }
      title.append(pillEl)
    }
    pillEl.textContent = String(text)
  }
  if (opts.pillText) setPill(opts.pillText, opts.pillClass)

  const meta = document.createElement('span')
  meta.className = 'ml-meta'

  const kindEl = document.createElement('span')
  kindEl.className = 'ml-kind'
  kindEl.textContent = kind === 'photo' ? 'Photo' : 'Video'

  const durTextEl = document.createElement('span')
  durTextEl.className = 'ml-dur-text'
  durTextEl.hidden = true

  const sizeEl = document.createElement('span')
  sizeEl.className = 'ml-size-text'
  sizeEl.hidden = true

  const timeEl = document.createElement('span')
  timeEl.className = 'ml-time-text'
  timeEl.hidden = true

  const noteEl = document.createElement('span')
  noteEl.className = 'ml-note'
  noteEl.hidden = true

  const parts = [kindEl, durTextEl, sizeEl, timeEl, noteEl]

  const syncSeparators = () => {
    for (const sep of meta.querySelectorAll('.ml-sep')) sep.remove()
    let placed = false
    for (const part of parts) {
      if (!part.parentNode) meta.append(part)
      if (part.hidden) continue
      if (placed) {
        const sep = document.createElement('span')
        sep.className = 'ml-sep'
        sep.setAttribute('aria-hidden', 'true')
        sep.textContent = ' \u00b7 '
        meta.insertBefore(sep, part)
      }
      placed = true
    }
  }

  for (const part of parts) meta.append(part)
  body.append(title, meta)
  row.append(thumb, body)

  let activeImg = null
  const setThumbnail = (url) => {
    const safe = safeThumbnailUrl(url)
    if (safe === state.thumbnailUrl) return
    state.thumbnailUrl = safe
    if (!safe) {
      activeImg?.remove()
      activeImg = null
      fallback.hidden = false
      return
    }
    const img = document.createElement('img')
    img.className = 'ml-img'
    img.alt = ''
    img.loading = 'lazy'
    img.width = thumbW
    img.height = thumbH
    img.dataset.loaded = 'false'
    if (activeImg && activeImg !== img) activeImg.remove()
    activeImg = img
    thumb.insertBefore(img, durBadge)
    img.onload = () => {
      if (state.thumbnailUrl !== safe || activeImg !== img) return
      img.dataset.loaded = 'true'
      fallback.hidden = true
    }
    img.onerror = () => {
      if (state.thumbnailUrl !== safe || activeImg !== img) return
      img.remove()
      activeImg = null
      state.thumbnailUrl = null
      fallback.hidden = false
    }
    img.src = safe
    if (img.complete && img.naturalWidth > 0) {
      img.dataset.loaded = 'true'
      fallback.hidden = true
    }
  }

  const setDuration = (seconds) => {
    const num = typeof seconds === 'number' && Number.isFinite(seconds) && seconds > 0 ? seconds : null
    state.duration = num
    const label = formatDurationLabel(name, kind, num)
    durBadge.textContent = label
    durBadge.hidden = !label || compact
    durTextEl.textContent = label
    durTextEl.hidden = !label
    syncSeparators()
  }

  const renderSize = () => {
    if (state.sizeText !== null && state.sizeText !== '') {
      sizeEl.textContent = state.sizeText
      sizeEl.hidden = false
    } else if (validBytes(state.bytes)) {
      sizeEl.textContent = formatSize(state.bytes)
      sizeEl.hidden = false
    } else if (opts.showUnknownSize) {
      sizeEl.textContent = 'Size unknown'
      sizeEl.hidden = false
    } else {
      sizeEl.textContent = ''
      sizeEl.hidden = true
    }
    syncSeparators()
  }

  const setBytes = (bytes, customText) => {
    state.bytes = validBytes(bytes) ? bytes : null
    if (typeof customText === 'string') state.sizeText = customText
    else if (validBytes(bytes)) state.sizeText = null
    renderSize()
  }

  const setTime = (text) => {
    const next = typeof text === 'string' ? text.trim() : ''
    state.timeText = next
    timeEl.textContent = next
    timeEl.hidden = !next
    syncSeparators()
  }

  const setNote = (note) => {
    noteEl.replaceChildren()
    if (note === null || note === undefined || note === '') {
      state.hasNote = false
      noteEl.hidden = true
    } else if (Array.isArray(note)) {
      const filtered = note.filter((v) => v !== null && v !== undefined && v !== '')
      if (!filtered.length) {
        state.hasNote = false
        noteEl.hidden = true
      } else {
        for (const piece of filtered) noteEl.append(piece)
        state.hasNote = true
        noteEl.hidden = false
      }
    } else {
      noteEl.append(note)
      state.hasNote = true
      noteEl.hidden = false
    }
    syncSeparators()
  }

  if (opts.thumbnailUrl) setThumbnail(opts.thumbnailUrl)
  if (opts.duration !== undefined && opts.duration !== null) setDuration(opts.duration)
  if (opts.bytes !== undefined) state.bytes = validBytes(opts.bytes) ? opts.bytes : null
  renderSize()
  if (opts.timeText) setTime(opts.timeText)
  if (opts.note !== undefined && opts.note !== null) setNote(opts.note)
  syncSeparators()

  return {
    el: row,
    nameEl,
    noteEl,
    setThumbnail,
    setDuration,
    setBytes,
    setTime,
    setNote,
    setPill,
    getState: () => ({ ...state }),
  }
}

export function bindMediaListEnrichment({
  root = null,
  items = [],
  signal,
  maxConcurrency = 2,
  resolveCached,
  loadItem,
} = {}) {
  if (!Array.isArray(items) || items.length === 0 || signal?.aborted) {
    return { retryVisible() {}, dispose() {} }
  }

  const limit = Math.max(1, Math.min(2, Number.isFinite(maxConcurrency) ? Math.floor(maxConcurrency) : 2))
  const byEl = new Map()
  const visible = new Set()
  const queued = new Set()
  const done = new Set()
  let active = 0
  let cacheSettled = typeof resolveCached !== 'function'
  let authBlocked = false
  let disposed = false
  let observer = null

  const applyMeta = (item, meta) => {
    if (!meta || disposed || signal?.aborted) return
    if (meta.thumbnailUrl) item.row?.setThumbnail?.(meta.thumbnailUrl)
    if (typeof meta.duration === 'number' && Number.isFinite(meta.duration) && meta.duration > 0) {
      item.row?.setDuration?.(meta.duration)
    }
    if (validBytes(meta.bytes)) {
      item.row?.setBytes?.(meta.bytes)
    }
  }

  const pump = () => {
    if (disposed || signal?.aborted || !cacheSettled || authBlocked || typeof loadItem !== 'function') return
    while (!disposed && !signal?.aborted && !authBlocked && active < limit && queued.size > 0) {
      const next = queued.values().next().value
      queued.delete(next)
      if (!next || done.has(next) || !next.el?.isConnected) continue
      if (typeof next.needsProbe === 'function' && !next.needsProbe(next)) {
        done.add(next)
        continue
      }
      done.add(next)
      active += 1
      Promise.resolve()
        .then(() => loadItem(next, signal))
        .then((res) => {
          if (disposed || signal?.aborted) return
          if (res?.authBlocked) {
            authBlocked = true
            queued.clear()
            done.delete(next)
            return
          }
          if (res) applyMeta(next, res)
        })
        .catch(() => { /* Keep row fallback when optional probe fails. */ })
        .finally(() => {
          active -= 1
          pump()
        })
    }
  }

  const enqueueVisible = () => {
    if (disposed || signal?.aborted || !cacheSettled || authBlocked || typeof loadItem !== 'function') return
    for (const item of visible) {
      if (done.has(item) || queued.has(item)) continue
      if (typeof item.needsProbe === 'function' && !item.needsProbe(item)) {
        done.add(item)
        continue
      }
      queued.add(item)
    }
    pump()
  }

  for (const item of items) {
    if (!item?.el || !item?.row) continue
    byEl.set(item.el, item)
  }

  if (typeof loadItem === 'function' && typeof IntersectionObserver === 'function') {
    observer = new IntersectionObserver(
      (entries) => {
        if (disposed || signal?.aborted) return
        for (const entry of entries) {
          const item = byEl.get(entry.target)
          if (!item) continue
          if (entry.isIntersecting) visible.add(item)
          else visible.delete(item)
        }
        enqueueVisible()
      },
      { root: root || null, rootMargin: '120px' },
    )
    for (const item of byEl.keys()) observer.observe(item)
  }

  if (typeof resolveCached === 'function') {
    const names = [...new Set(items.map((it) => String(it?.name || '').trim()).filter(Boolean))]
    if (names.length === 0) {
      cacheSettled = true
      enqueueVisible()
    } else {
      Promise.resolve()
        .then(() => resolveCached(names))
        .then((map) => {
          if (disposed || signal?.aborted || !map || typeof map !== 'object') return
          for (const item of items) {
            const entry = item?.name ? map[item.name] : null
            if (entry) applyMeta(item, entry)
          }
        })
        .catch(() => { /* Offline or empty cache leaves fallback artwork. */ })
        .finally(() => {
          cacheSettled = true
          enqueueVisible()
        })
    }
  }

  const dispose = () => {
    if (disposed) return
    disposed = true
    observer?.disconnect()
    observer = null
    visible.clear()
    queued.clear()
    done.clear()
    byEl.clear()
  }

  const retryVisible = () => {
    if (disposed || signal?.aborted) return
    authBlocked = false
    for (const item of visible) {
      if (typeof item.needsProbe !== 'function' || item.needsProbe(item)) {
        done.delete(item)
      }
    }
    enqueueVisible()
  }

  signal?.addEventListener('abort', dispose, { once: true })

  return { retryVisible, dispose }
}

export function safeCameraThumbnailUrl(file) {
  if (!file || typeof file !== 'object') return null
  const src = file.sourceUrl || file.url || ''
  if (typeof src !== 'string' || !src) return null
  if (/^(?:file:\/\/|[a-z]:[\\/]|\\\\|\/(?!\/))/i.test(src)) return src
  const name = String(file.name || '')
  const isPhoto = file.kind === 'image' || /\.jpe?g$/i.test(name)
  if (isPhoto) {
    try {
      const u = new URL(src)
      if (/^https?:$/.test(u.protocol) && !u.username && !u.password) {
        const target = u.searchParams.get('path') || u.pathname
        if (/\.jpe?g$/i.test(target)) return u.href
      }
    } catch { /* Invalid photo URL. */ }
    return null
  }
  if (file.verifiedPreviewPair !== true || !file.previewUrl) return null
  try {
    const proxy = new URL(file.previewUrl)
    const original = new URL(src)
    if (
      /^https?:$/.test(proxy.protocol)
      && /^https?:$/.test(original.protocol)
      && !proxy.username
      && !proxy.password
      && proxy.origin === original.origin
      && /\.lrv$/i.test(proxy.searchParams.get('path') || proxy.pathname)
    ) {
      return proxy.href
    }
  } catch { /* Incomplete proxy pair. */ }
  return null
}

function waitForThumbnailEvent(key, signal, timeoutMs = 8000) {
  const existing = latestThumbnailReady(key)
  if (existing && (existing.thumbnailUrl || existing.duration != null)) {
    return Promise.resolve({
      thumbnailUrl: existing.thumbnailUrl ?? null,
      duration: typeof existing.duration === 'number' && Number.isFinite(existing.duration) && existing.duration > 0
        ? existing.duration
        : null,
    })
  }
  if (typeof window === 'undefined' || !window.luna?.cacheFile) {
    return Promise.resolve(null)
  }
  if (typeof window.luna.onThumbnailReady !== 'function') {
    void window.luna.cacheFile({ sourceUrl: key }).catch(() => {})
    return Promise.resolve(null)
  }
  return new Promise((resolve) => {
    let settled = false
    let timer = null
    let off = () => {}
    const finish = (val) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      off()
      signal?.removeEventListener('abort', onAbort)
      resolve(val)
    }
    const onAbort = () => finish(null)
    signal?.addEventListener('abort', onAbort, { once: true })
    off = subscribeThumbnailReady((event) => {
      if (event?.fileId !== key) return
      finish({
        thumbnailUrl: event.thumbnailUrl ?? null,
        duration: typeof event.duration === 'number' && Number.isFinite(event.duration) && event.duration > 0
          ? event.duration
          : null,
      })
    })
    timer = setTimeout(() => finish(null), timeoutMs)
    Promise.resolve()
      .then(() => window.luna.cacheFile({ sourceUrl: key }))
      .then((ok) => { if (ok === false) finish(null) })
      .catch(() => finish(null))
  })
}

export async function loadCameraItemMeta(file, signal, currentState = null) {
  if (!file || signal?.aborted) return null
  const out = { thumbnailUrl: null, duration: null, bytes: null }
  const tasks = []
  const proxyUrl = safeCameraThumbnailUrl(file)
  const hasThumb = Boolean(currentState?.thumbnailUrl || file.thumbnailUrl)
  const knownDur = currentState?.duration ?? file.duration
  const hasDur = typeof knownDur === 'number' && Number.isFinite(knownDur) && knownDur > 0
  const hasBytes = validBytes(currentState?.bytes) || validBytes(file.bytes)
  if (proxyUrl && (!hasThumb || (inferMediaKind(file.name, file.kind) === 'video' && !hasDur))) {
    tasks.push(
      waitForThumbnailEvent(proxyUrl, signal).then((ev) => {
        if (!ev) return
        if (ev.thumbnailUrl) out.thumbnailUrl = ev.thumbnailUrl
        if (ev.duration !== null) out.duration = ev.duration
      }),
    )
  }
  if (!hasBytes && file.sizeCatalog && file.id != null && typeof window !== 'undefined' && typeof window.personal?.catalogSize === 'function') {
    tasks.push(
      Promise.resolve()
        .then(() => window.personal.catalogSize(file.id, file.sizeCatalog))
        .then((bytes) => {
          if (validBytes(bytes)) {
            out.bytes = bytes
            file.bytes = bytes
          }
        })
        .catch(() => {}),
    )
  }
  if (!tasks.length) return null
  await Promise.all(tasks)
  return out
}
