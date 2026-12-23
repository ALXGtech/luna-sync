// Unified 2D Gimbal control panel shared by both Webcam and Shooting tabs.
// Uses official UCD2 VirtualRC stick cadence (55 ms while held + double release on stop)
// and reuses MIT liveGimbalKeyboard.ts for WASD / Arrow steering.
import { bindLiveGimbalKeyboard } from './src/lib/liveGimbalKeyboard.ts'
import { clampZoom } from './personal-live-viewfinder-math.mjs'

export function mountGimbalControl(container, options = {}) {
  const {
    sendCmd,
    liveApi,
    setNote,
    isActive = () => true,
    showResumeLastPosition = false,
    onResumeLastPosition = null,
  } = options

  const panel = document.createElement('div')
  panel.className = 'panel live-gimbal-panel'
  panel.innerHTML =
    '<div class="live-card-head"><h3>Gimbal</h3><small class="dim gm-angle">WASD / Drag</small></div>'
    + '<div class="sh-joy-pad" tabindex="0" aria-label="Gimbal joystick pad (drag or use WASD/arrows)">'
    + '<div class="sh-joy-cross"></div>'
    + '<div class="sh-joy-knob"></div>'
    + '</div>'
    + '<div class="gm-btn-row">'
    + '<button type="button" class="gm-recenter" title="Return gimbal to center">Recenter</button>'
    + '<button type="button" class="gm-level" title="Level horizon keeping yaw">Level</button>'
    + '<button type="button" class="gm-flip" title="Flip camera 180 degrees">Flip</button>'
    + '</div>'
    + '<div class="gm-preset-row">'
    + '<button type="button" class="gm-track-btn" aria-pressed="false" title="Start or stop Auto-Track (or drag a box on the video)">Auto-Track</button>'
    + '<button type="button" class="gm-preset-btn" data-slot="A" title="Click to move to preset A; Shift+Click or Right-Click to save current angle">A</button>'
    + '<button type="button" class="gm-preset-btn" data-slot="B" title="Click to move to preset B; Shift+Click or Right-Click to save current angle">B</button>'
    + '<button type="button" class="gm-preset-btn" data-slot="C" title="Click to move to preset C; Shift+Click or Right-Click to save current angle">C</button>'
    + '</div>'
    + (showResumeLastPosition
      ? '<button type="button" class="gm-resume-btn" disabled title="No saved shooting position yet">Resume last position</button>'
      : '')
    + '<div class="live-grid-2">'
    + '<label class="live-field"><span>Mode</span><select class="gm-mode">'
    + '<option value="follow">Roll Lock</option>'
    + '<option value="pitch-lock">Roll &amp; Tilt</option>'
    + '<option value="fpv">FPV</option>'
    + '<option value="fpv-v">FPV-V</option>'
    + '</select></label>'
    + '<label class="live-field"><span>Speed</span><select class="gm-speed">'
    + '<option value="slow">Slow</option>'
    + '<option value="medium" selected>Medium</option>'
    + '<option value="fast">Fast</option>'
    + '</select></label>'
    + '</div>'
    + '<div class="live-field gm-zoom-field">'
    + '<span class="gm-zoom-head"><span>Zoom</span><b class="cc-zoom-val">1.0x</b></span>'
    + '<input type="range" class="cc-zoom" min="1" max="15" step="0.1" value="1" aria-label="Zoom">'
    + '<div class="sh-zoom-row">'
    + '<button type="button" class="sh-zoom-stop cc-zoom-stop" data-z="1" aria-pressed="true">1x</button>'
    + '<button type="button" class="sh-zoom-stop cc-zoom-stop" data-z="2" aria-pressed="false">2x</button>'
    + '<button type="button" class="sh-zoom-stop cc-zoom-stop" data-z="3" aria-pressed="false">3x</button>'
    + '<button type="button" class="sh-zoom-stop cc-zoom-stop" data-z="6" aria-pressed="false">6x</button>'
    + '<button type="button" class="sh-zoom-stop cc-zoom-stop" data-z="15" aria-pressed="false">15x</button>'
    + '</div></div>'

  container.append(panel)

  const joyPad = panel.querySelector('.sh-joy-pad')
  const joyKnob = panel.querySelector('.sh-joy-knob')
  const recenterBtn = panel.querySelector('.gm-recenter')
  const levelBtn = panel.querySelector('.gm-level')
  const flipBtn = panel.querySelector('.gm-flip')
  const trackBtn = panel.querySelector('.gm-track-btn')
  const presetBtns = [...panel.querySelectorAll('.gm-preset-btn')]
  const resumeBtn = panel.querySelector('.gm-resume-btn')
  const modeEl = panel.querySelector('.gm-mode')
  const speedEl = panel.querySelector('.gm-speed')
  const angleEl = panel.querySelector('.gm-angle')
  const zoomEl = panel.querySelector('.cc-zoom')
  const zoomValEl = panel.querySelector('.cc-zoom-val')
  const zoomStopBtns = [...panel.querySelectorAll('.cc-zoom-stop')]

  let pointerDragging = false
  let activeVec = { x: 0, y: 0 }
  let repeatTimer = null
  let disposed = false
  let trackingActive = false
  let presets = { A: null, B: null, C: null }
  let resumeSavedState = null
  let resumeInFlight = false

  function paintPresets() {
    for (const btn of presetBtns) {
      const slot = btn.dataset.slot
      const p = presets[slot]
      btn.dataset.saved = p ? 'true' : 'false'
      btn.title = p
        ? `Preset ${slot} (Y ${p.yaw.toFixed(0)}°, P ${p.pitch.toFixed(0)}°): Click to recall; Shift+Click or Right-Click to overwrite`
        : `Preset ${slot} (empty): Click or Shift+Click to save current gimbal angle`
    }
  }

  if (liveApi?.getGimbalPresets) {
    void liveApi.getGimbalPresets().then((saved) => {
      if (!disposed && saved) {
        presets = { ...presets, ...saved }
        paintPresets()
      }
    }).catch(() => {})
  }

  function paintKnob(nx, ny) {
    joyKnob.style.transform = `translate(${(nx * 40).toFixed(1)}px, ${(-ny * 40).toFixed(1)}px)`
  }

  function stopRepeat() {
    if (repeatTimer) {
      clearInterval(repeatTimer)
      repeatTimer = null
    }
  }

  function pushStick(nx, ny) {
    if (disposed || !isActive()) return
    void sendCmd({ type: 'gimbal-jog', pan: nx, tilt: ny, speed: speedEl.value })
  }

  function setVector(nx, ny, sendImmediately = true) {
    const wasMoving = Math.abs(activeVec.x) >= 0.04 || Math.abs(activeVec.y) >= 0.04 || repeatTimer !== null
    activeVec = { x: nx, y: ny }
    paintKnob(nx, ny)
    const moving = Math.abs(nx) >= 0.04 || Math.abs(ny) >= 0.04
    if (!moving) {
      stopRepeat()
      if (sendImmediately) pushStick(0, 0)
      if (wasMoving && !disposed && isActive()) scheduleAngleRefresh(300)
      return
    }
    if (sendImmediately) pushStick(nx, ny)
    if (!repeatTimer) {
      repeatTimer = setInterval(() => {
        if (disposed || !isActive()) {
          stopRepeat()
          return
        }
        pushStick(activeVec.x, activeVec.y)
      }, 55)
    }
  }

  function updateFromPointer(ev) {
    const r = joyPad.getBoundingClientRect()
    const cx = r.left + r.width / 2
    const cy = r.top + r.height / 2
    const maxR = Math.max(16, r.width / 2 - 14)
    let dx = (ev.clientX - cx) / maxR
    let dy = (cy - ev.clientY) / maxR
    const mag = Math.hypot(dx, dy)
    if (mag > 1) { dx /= mag; dy /= mag }
    const sendNow = !repeatTimer
    setVector(dx, dy, sendNow)
  }

  joyPad.onpointerdown = (ev) => {
    pointerDragging = true
    joyPad.setPointerCapture(ev.pointerId)
    joyPad.focus()
    updateFromPointer(ev)
  }
  joyPad.onpointermove = (ev) => {
    if (pointerDragging) updateFromPointer(ev)
  }
  const endDrag = () => {
    if (!pointerDragging) return
    pointerDragging = false
    setVector(0, 0, true)
  }
  joyPad.onpointerup = endDrag
  joyPad.onpointercancel = endDrag

  const unbindKeys = bindLiveGimbalKeyboard({
    window,
    document,
    isPadTarget: (target) => target === joyPad || Boolean(target?.closest?.('.live-gimbal-panel')),
    isPointerActive: () => pointerDragging,
    onMove: (pos) => { if (isActive()) setVector(pos.x, pos.y, true) },
    onStop: () => { if (isActive()) setVector(0, 0, true) },
  })

  let angleRefreshTimer = null
  function scheduleAngleRefresh(delayMs = 1100) {
    clearTimeout(angleRefreshTimer)
    angleRefreshTimer = setTimeout(() => {
      if (!disposed && isActive()) void sendCmd({ type: 'gimbal-get-angle' })
    }, delayMs)
  }

  recenterBtn.onclick = () => {
    stopRepeat()
    paintKnob(0, 0)
    void sendCmd({ type: 'gimbal-recenter' })
    scheduleAngleRefresh(1100)
  }
  levelBtn.onclick = () => {
    stopRepeat()
    paintKnob(0, 0)
    void sendCmd({ type: 'gimbal-level' })
    scheduleAngleRefresh(1100)
  }
  flipBtn.onclick = () => {
    stopRepeat()
    paintKnob(0, 0)
    void sendCmd({ type: 'gimbal-flip' })
    scheduleAngleRefresh(1200)
  }
  trackBtn.onclick = () => {
    if (!isActive()) return
    if (trackingActive) {
      void sendCmd({ type: 'track-stop' })
    } else {
      void sendCmd({ type: 'track-start', x: 0.35, y: 0.30, w: 0.30, h: 0.40 })
    }
  }

  const savePresetSlot = async (slot) => {
    if (!isActive()) return
    const res = await sendCmd({ type: 'gimbal-get-angle' })
    const ang = res?.angle
    if (!ang) {
      setNote?.('Could not read current gimbal angle.')
      return
    }
    presets[slot] = { pitch: Math.round(ang.pitch * 10) / 10, yaw: Math.round(ang.yaw * 10) / 10 }
    paintPresets()
    if (liveApi?.saveGimbalPreset) {
      await liveApi.saveGimbalPreset(slot, presets[slot]).catch(() => {})
    }
    setNote?.(`Saved gimbal preset ${slot} (Y ${ang.yaw.toFixed(0)}°, P ${ang.pitch.toFixed(0)}°).`)
  }

  for (const btn of presetBtns) {
    const slot = btn.dataset.slot
    btn.onclick = (ev) => {
      if (!isActive()) return
      if (ev.shiftKey || !presets[slot]) {
        void savePresetSlot(slot)
      } else {
        const p = presets[slot]
        stopRepeat()
        paintKnob(0, 0)
        void sendCmd({ type: 'gimbal-set-angle', roll: 0, pitch: p.pitch, yaw: p.yaw })
        setNote?.(`Moving gimbal to preset ${slot} (Y ${p.yaw.toFixed(0)}°, P ${p.pitch.toFixed(0)}°).`)
      }
    }
    btn.oncontextmenu = (ev) => {
      ev.preventDefault()
      void savePresetSlot(slot)
    }
  }

  modeEl.onchange = () => {
    void sendCmd({ type: 'camera-options', patch: { gimbalMode: modeEl.value } })
  }
  speedEl.onchange = () => {
    void sendCmd({ type: 'camera-options', patch: { gimbalSpeed: speedEl.value } })
  }

  const paintZoom = (raw) => {
    const z = clampZoom(raw)
    zoomEl.value = String(z)
    zoomValEl.textContent = `${z.toFixed(1)}x`
    for (const b of zoomStopBtns) {
      b.setAttribute('aria-pressed', String(Math.abs(z - Number(b.dataset.z)) < 0.05))
    }
    return z
  }
  const applyZoom = (raw) => {
    const z = paintZoom(raw)
    void sendCmd({ type: 'camera-options', patch: { zoom: z } })
  }
  zoomEl.oninput = () => { paintZoom(Number(zoomEl.value)) }
  zoomEl.onchange = () => applyZoom(Number(zoomEl.value))
  for (const b of zoomStopBtns) b.onclick = () => applyZoom(Number(b.dataset.z))

  if (resumeBtn) {
    resumeBtn.onclick = async () => {
      if (resumeInFlight || !isActive() || !onResumeLastPosition) return
      resumeInFlight = true
      resumeBtn.disabled = true
      try {
        await onResumeLastPosition()
      } finally {
        resumeInFlight = false
        if (!disposed) {
          resumeBtn.disabled = resumeInFlight || !(isActive() && resumeSavedState)
        }
      }
    }
  }

  function formatResumeTooltip(savedState) {
    if (!savedState) return 'No saved shooting position yet'
    const parts = []
    if (savedState.angle && Number.isFinite(savedState.angle.yaw) && Number.isFinite(savedState.angle.pitch)) {
      parts.push(`Y ${savedState.angle.yaw.toFixed(0)}° P ${savedState.angle.pitch.toFixed(0)}°`)
    }
    const z = typeof savedState.zoom === 'number' ? savedState.zoom : savedState.settings?.zoom
    if (typeof z === 'number' && Number.isFinite(z)) {
      parts.push(`${z.toFixed(1)}x`)
    }
    const fmt = []
    if (savedState.settings?.aspect) fmt.push(savedState.settings.aspect)
    if (savedState.settings?.resolution) fmt.push(savedState.settings.resolution.toUpperCase())
    if (savedState.settings?.fps) fmt.push(String(savedState.settings.fps))
    if (fmt.length > 0) parts.push(fmt.join(' '))
    return parts.length > 0
      ? `Restore saved position: ${parts.join(' · ')}`
      : 'Restore saved shooting position'
  }

  function setResumeState(savedState, active) {
    resumeSavedState = savedState ?? null
    if (!resumeBtn || disposed) return
    resumeBtn.disabled = resumeInFlight || !(active && resumeSavedState)
    resumeBtn.title = formatResumeTooltip(resumeSavedState)
  }

  function setAngle(angle) {
    if (!angle || disposed) return
    angleEl.textContent = `Y ${angle.yaw.toFixed(0)}° P ${angle.pitch.toFixed(0)}°`
  }

  function setTrackingState(state) {
    if (disposed || !trackBtn) return
    trackingActive = state === 'tracking' || state === 'lost'
    trackBtn.setAttribute('aria-pressed', String(trackingActive))
    trackBtn.textContent = trackingActive ? 'Stop Track' : 'Auto-Track'
  }

  function syncSettings(settings) {
    if (!settings || disposed) return
    if (settings.gimbalMode && [...modeEl.options].some((o) => o.value === settings.gimbalMode)) {
      modeEl.value = settings.gimbalMode
    }
    if (settings.gimbalSpeed && [...speedEl.options].some((o) => o.value === settings.gimbalSpeed)) {
      speedEl.value = settings.gimbalSpeed
    }
    if (typeof settings.zoom === 'number') {
      paintZoom(settings.zoom)
    }
  }

  function setHidden(hidden) {
    panel.hidden = Boolean(hidden)
  }

  function destroy() {
    disposed = true
    clearTimeout(angleRefreshTimer)
    stopRepeat()
    unbindKeys()
    panel.remove()
  }

  return {
    el: panel,
    setAngle,
    setTrackingState,
    setResumeState,
    syncSettings,
    getZoom: () => clampZoom(Number(zoomEl.value)),
    setHidden,
    destroy,
  }
}
