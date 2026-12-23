const ignoreControls = '.camera-strip,.queue-heading,.partial-review-section,button:not(.queue-file),input,select,textarea,summary,a,[contenteditable=true]'
const clamp = (v, min, max) => Math.max(min, Math.min(max, v))

export function bindDownloadsBand(article, list, selectedJobs, repaint, lifetime) {
  const { signal } = lifetime
  let drag = null
  let frame = 0
  let released = null

  function paint(scroll = false) {
    const d = drag
    const view = article.getBoundingClientRect()
    const top = view.top
    const bottom = view.top + article.clientHeight
    const edge = Math.min(32, (bottom - top) / 2)
    const speed = d.y < top + edge ? -Math.min(18, Math.ceil((top + edge - d.y) / 2))
      : d.y > bottom - edge ? Math.min(18, Math.ceil((d.y - bottom + edge) / 2)) : 0
    if (scroll) article.scrollTop += speed

    const listRect = list.getBoundingClientRect()
    const x0 = listRect.left + d.offsetX
    const y0 = listRect.top + d.offsetY
    const x = clamp(d.x, view.left, view.left + article.clientWidth)
    const y = clamp(d.y, top, bottom)
    const l = Math.min(x0, x), r = Math.max(x0, x), t = Math.min(y0, y), b = Math.max(y0, y)
    const next = new Set(d.base)
    for (const [id, el] of list.rowsById) {
      if (el.hidden || !el.isConnected) continue
      const row = el.getBoundingClientRect()
      if (row.left < r && row.right > l && row.top < b && row.bottom > t) next.add(id)
    }
    if (next.size !== selectedJobs.size || [...next].some((id) => !selectedJobs.has(id))) {
      selectedJobs.clear()
      for (const id of next) selectedJobs.add(id)
      repaint()
    }
    const left = Math.max(view.left, l)
    const bandTop = Math.max(top, t)
    Object.assign(d.box.style, {
      left: `${left}px`,
      top: `${bandTop}px`,
      width: `${Math.max(0, Math.min(view.right, r) - left)}px`,
      height: `${Math.max(0, Math.min(bottom, b) - bandTop)}px`,
    })
    if (speed && !frame && (speed < 0 ? article.scrollTop > 0 : article.scrollTop + article.clientHeight < article.scrollHeight)) {
      frame = requestAnimationFrame(() => { frame = 0; paint(true) })
    }
  }

  function finish() {
    cancelAnimationFrame(frame)
    frame = 0
    if (!drag) return
    const { id, box } = drag
    drag = null
    box?.remove()
    if (box) released = id
    if (article.hasPointerCapture(id)) article.releasePointerCapture(id)
  }

  article.addEventListener('pointerdown', (e) => {
    released = null
    if (drag || !list.rowsById.size || e.button !== 0 || !e.isPrimary || e.defaultPrevented || e.target.closest(ignoreControls)) return
    const rect = list.getBoundingClientRect()
    drag = {
      id: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      offsetX: e.clientX - rect.left,
      offsetY: e.clientY - rect.top,
      base: e.ctrlKey || e.shiftKey ? new Set(selectedJobs) : new Set(),
    }
  }, { signal })

  window.addEventListener('pointermove', (e) => {
    if (drag?.id !== e.pointerId) return
    drag.x = e.clientX
    drag.y = e.clientY
    if (!drag.box) {
      if (Math.hypot(drag.x - drag.startX, drag.y - drag.startY) < 6) return
      article.setPointerCapture(e.pointerId)
      drag.box = document.createElement('div')
      drag.box.className = 'band'
      document.body.append(drag.box)
    }
    paint()
  }, { signal })

  article.addEventListener('dragstart', (e) => { if (drag) e.preventDefault() }, { signal })

  window.addEventListener('pointerup', (e) => {
    if (drag?.id !== e.pointerId) return
    if (drag.box) {
      drag.x = e.clientX
      drag.y = e.clientY
      paint()
      released = e.pointerId
    }
    finish()
  }, { capture: true, signal })

  article.addEventListener('click', (e) => {
    if (released !== null && e.pointerId === released) {
      released = null
      e.preventDefault()
      e.stopImmediatePropagation()
      return
    }
    if (e.button === 0 && !e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey && (e.target === list || e.target === article || e.target.classList?.contains('downloads-shell'))) {
      if (selectedJobs.size) { selectedJobs.clear(); repaint() }
    }
  }, { capture: true, signal })

  const cancel = (e) => { if (drag?.id === e.pointerId) finish() }
  window.addEventListener('pointercancel', cancel, { signal })
  article.addEventListener('lostpointercapture', (e) => { if (e.target === article) cancel(e) }, { signal })
  window.addEventListener('blur', finish, { signal })

  const observer = new MutationObserver(() => { if (!article.contains(list)) lifetime.abort() })
  observer.observe(article, { childList: true })
  signal.addEventListener('abort', () => { observer.disconnect(); finish() }, { once: true })
}
