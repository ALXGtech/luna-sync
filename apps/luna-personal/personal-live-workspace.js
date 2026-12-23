// Shared 3-zone Live Workspace Shell used identically by Webcam and Shooting tabs:
// 1. Top HUD (session toggle, status pill, mode-specific controls)
// 2. Center (16:9 viewfinder + shared assist bar on left; unified 2D Gimbal on right)
// 3. Bottom Dock (unified two-zone Auto / PRO Camera Controls + status line)
import { mountLiveViewfinder } from './personal-live-viewfinder.js'
import { mountGimbalControl } from './personal-gimbal-control.js'
import { mountCameraControls } from './personal-camera-controls.js'
import {
  computeDragGimbalTarget,
  formatRecTimer,
  shortestAngleDelta,
  stepSmoothGimbalDrag,
  wrapYaw180,
} from './personal-live-viewfinder-math.mjs'

export const ASPECT_FORMATS = {
  '16:9': {
    '8k': [24, 25, 30],
    '4k': [24, 25, 30, 48, 50, 60, 100, 120],
    '2.7k': [24, 25, 30, 48, 50, 60, 100, 120],
    '1080p': [24, 25, 30, 48, 50, 60, 100, 120, 200, 240],
  },
  '9:16': {
    '4k': [24, 25, 30],
    '3k': [24, 25, 30, 48, 50, 60],
    '2.7k': [24, 25, 30, 48, 50, 60],
    '1080p': [24, 25, 30, 48, 50, 60],
  },
  '2.35:1': {
    '8k': [24, 25, 30],
    '4k': [24, 25, 30, 48, 50, 60, 100, 120],
  },
  '1:1': {
    '3k': [24, 25, 30, 48, 50, 60],
  },
}

export const RES_LABELS = { '8k': '8K', '4k': '4K', '3k': '3K', '2.7k': '2.7K', '1080p': '1080p' }

export function createRecFormatControls(ctx, options = {}) {
  const { onChange = null } = options
  const modeEl = document.createElement('select')
  modeEl.className = 'sh-mode'
  modeEl.setAttribute('aria-label', 'Shooting mode')
  modeEl.innerHTML =
    '<option value="video">Video</option><option value="pure-video">PureVideo</option>'
    + '<option value="slow-motion">Slow Motion</option><option value="photo">Photo</option>'

  const aspectEl = document.createElement('select')
  aspectEl.className = 'sh-aspect'
  aspectEl.setAttribute('aria-label', 'Aspect ratio')
  aspectEl.innerHTML =
    '<option value="16:9" selected>16:9</option><option value="9:16">9:16</option>'
    + '<option value="2.35:1">2.35:1</option><option value="1:1">1:1</option>'

  const resEl = document.createElement('select')
  resEl.className = 'sh-res'
  resEl.setAttribute('aria-label', 'Resolution')

  const fpsEl = document.createElement('select')
  fpsEl.className = 'sh-fps'
  fpsEl.setAttribute('aria-label', 'Frame rate')

  function syncFormatSelectors(preferredRes, preferredFps) {
    const aspect = ASPECT_FORMATS[aspectEl.value] ? aspectEl.value : '16:9'
    const resMap = ASPECT_FORMATS[aspect]
    const resKeys = Object.keys(resMap)
    const chosenRes = resKeys.includes(preferredRes)
      ? preferredRes
      : (resKeys.includes(resEl.value) ? resEl.value : resKeys[0])
    resEl.innerHTML = resKeys.map((k) => `<option value="${k}">${RES_LABELS[k] || k}</option>`).join('')
    resEl.value = chosenRes

    const fpsList = resMap[chosenRes] || [30]
    const wantFps = Number(preferredFps ?? fpsEl.value)
    const chosenFps = fpsList.includes(wantFps) ? wantFps : (fpsList.includes(30) ? 30 : fpsList[0])
    fpsEl.innerHTML = fpsList.map((f) => `<option value="${f}">${f} fps</option>`).join('')
    fpsEl.value = String(chosenFps)
  }

  function formatSummary() {
    if (modeEl.value === 'photo') return 'Photo'
    const resLabel = RES_LABELS[resEl.value] || resEl.value
    return `${resLabel} ${fpsEl.value} ${aspectEl.value}`
  }

  syncFormatSelectors('4k', 30)

  modeEl.onchange = () => {
    ctx.syncShutter()
    onChange?.(formatSummary())
    void ctx.sendCmd({ type: 'shooting-mode', mode: modeEl.value })
  }
  const sendResolution = () => {
    syncFormatSelectors(resEl.value, Number(fpsEl.value))
    onChange?.(formatSummary())
    void ctx.sendCmd({
      type: 'camera-options',
      patch: { aspect: aspectEl.value, resolution: resEl.value, fps: Number(fpsEl.value) },
    })
  }
  aspectEl.onchange = sendResolution
  resEl.onchange = sendResolution
  fpsEl.onchange = sendResolution

  return {
    elements: [modeEl, aspectEl, resEl, fpsEl],
    modeEl,
    aspectEl,
    resEl,
    fpsEl,
    isPhotoMode: () => modeEl.value === 'photo',
    getRecordMode: () => modeEl.value || 'video',
    formatSummary,
    applyReadout(s, shootingMode) {
      if (shootingMode && [...modeEl.options].some((o) => o.value === shootingMode)) {
        modeEl.value = shootingMode
        ctx.syncShutter()
      }
      if (s) {
        if (s.aspect && ASPECT_FORMATS[s.aspect]) aspectEl.value = s.aspect
        if (s.resolution || s.fps) syncFormatSelectors(s.resolution, s.fps)
      }
      onChange?.(formatSummary())
    },
  }
}

export function createGimbalToggle(ctx) {
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.className = 'sh-gimbal-toggle'
  btn.setAttribute('aria-pressed', 'true')
  btn.textContent = 'Gimbal'
  btn.onclick = () => {
    const open = btn.getAttribute('aria-pressed') === 'true'
    btn.setAttribute('aria-pressed', String(!open))
    ctx.gimbal.setHidden(open)
    ctx.gimbalSlot.hidden = open
  }
  return btn
}

export function cleanLiveError(err) {
  return String(err?.message ?? err ?? 'Operation failed')
    .replace(/^Error invoking remote method '[^']+': Error: /, '')
}

export function mountLiveWorkspace(article, config) {
  const {
    consumer,
    liveApi,
    lunaApi,
    onOpenDownloads,
    onMessage,
    startLabel,
    stopLabel,
    placeholderText,
    showShutter = false,
    showRecPill = false,
    releaseOnUnmount = false,
    isPhotoMode = () => false,
    getRecordMode = () => 'video',
    mountHudLeft = null,
    mountHudRight = null,
    mountStageBar = null,
    onBeforeStart = null,
    onReadout = null,
    onStatus = null,
    onCaptureFinished = null,
  } = config

  article.innerHTML =
    `<div class="live-workspace-shell" data-mode="${consumer}">`
    + '<div class="panel live-hud">'
    + '<div class="live-hud-left">'
    + `<button type="button" class="primary lw-session-btn">${startLabel}</button>`
    + '<span class="live-pill lw-status-pill" data-tone="off">Off</span>'
    + (showRecPill ? '<span class="sh-rec-pill lw-rec-pill" hidden>&#9679; REC <span class="lw-rec-time">00:00</span></span>' : '')
    + '</div>'
    + '<div class="live-hud-right"></div>'
    + '</div>'
    + '<div class="live-center">'
    + '<div class="live-stage-wrap">'
    + '<div class="live-viewfinder-slot"></div>'
    + '<div class="live-stage-bar">'
    + '<label class="settings-check"><input type="checkbox" class="lw-mirror-preview"> Mirror preview</label>'
    + '<div class="sh-guide-group" role="group" aria-label="Framing guides">'
    + '<button type="button" class="sh-guide-btn" data-guide="off" aria-pressed="true">Off</button>'
    + '<button type="button" class="sh-guide-btn" data-guide="thirds" aria-pressed="false">Thirds</button>'
    + '<button type="button" class="sh-guide-btn" data-guide="crosshair" aria-pressed="false">Cross</button>'
    + '<button type="button" class="sh-guide-btn" data-guide="shorts916" aria-pressed="false">9:16</button>'
    + '</div>'
    + '<div class="sh-assist-group" role="group" aria-label="Viewfinder assists">'
    + '<button type="button" class="sh-assist-btn sh-hist-btn" aria-pressed="false" title="Toggle live luma histogram">Hist</button>'
    + '<button type="button" class="sh-assist-btn sh-zebra-btn" aria-pressed="false" title="Toggle overexposure zebra stripes (&gt;94%)">Zebra</button>'
    + '<button type="button" class="sh-assist-btn sh-peak-btn" aria-pressed="false" title="Toggle green focus peaking overlay (monitor only)">Peak</button>'
    + '<select class="sh-peak-level" aria-label="Focus peaking sensitivity" title="Focus peaking sensitivity"><option value="low">Low</option><option value="med" selected>Med</option><option value="high">High</option></select>'
    + '</div>'
    + '<div class="sh-lut-group">'
    + '<label class="sh-inline-label">LUT <select class="sh-lut-select"><option value="off">Off</option><option value="ilog-rec709">I-Log -&gt; Rec.709</option></select></label>'
    + '<button type="button" class="sh-lut-dir-btn" title="Choose folder containing .cube LUT files">LUT dir...</button>'
    + '</div>'
    + '<div class="live-stage-bar-extra"></div>'
    + '</div>'
    + '</div>'
    + '<div class="live-gimbal-slot"></div>'
    + '</div>'
    + '<div class="live-dock-slot"></div>'
    + '</div>'

  const sessionBtn = article.querySelector('.lw-session-btn')
  const statusPill = article.querySelector('.lw-status-pill')
  const recPill = article.querySelector('.lw-rec-pill')
  const recTime = article.querySelector('.lw-rec-time')
  const hudLeft = article.querySelector('.live-hud-left')
  const hudRight = article.querySelector('.live-hud-right')
  const viewfinderSlot = article.querySelector('.live-viewfinder-slot')
  const mirrorPreview = article.querySelector('.lw-mirror-preview')
  const guideBtns = [...article.querySelectorAll('.sh-guide-btn')]
  const histBtn = article.querySelector('.sh-hist-btn')
  const zebraBtn = article.querySelector('.sh-zebra-btn')
  const peakBtn = article.querySelector('.sh-peak-btn')
  const peakLevelEl = article.querySelector('.sh-peak-level')
  const lutSelect = article.querySelector('.sh-lut-select')
  const lutDirBtn = article.querySelector('.sh-lut-dir-btn')
  const stageBarExtra = article.querySelector('.live-stage-bar-extra')
  const gimbalSlot = article.querySelector('.live-gimbal-slot')
  const dockSlot = article.querySelector('.live-dock-slot')
  let customLuts = []

  let currentStatus = { state: 'off', webcamActive: false, shootingActive: false, recording: false, recordingSec: 0 }
  let busy = false
  let disposed = false
  let syncedSettings = false
  let recTickTimer = null
  let localRecSec = 0
  let savedShootingState = null

  const isConsumerActive = (st = currentStatus) =>
    consumer === 'webcam' ? st.webcamActive === true : st.shootingActive === true

  let controls = null
  let gimbal = null

  const setNote = (text) => {
    if (onMessage) onMessage(text)
    controls?.setNote(text)
  }

  const sendCmd = async (req) => {
    if (!liveApi?.command) return null
    try {
      const res = await liveApi.command(req)
      if (!disposed && res?.message && req.type !== 'gimbal-jog') setNote(res.message)
      if (!disposed && res?.angle) gimbal?.setAngle(res.angle)
      return res
    } catch (err) {
      if (!disposed) setNote(cleanLiveError(err))
      return null
    }
  }

  // Smooth closed-loop VirtualRC stick controller for RMB drag (0.05 deg/s jitter vs SET_ANGLE stream judder).
  let rmbLoopTimer = null
  let rmbState = null

  const stopRmbLoop = (sendStop = false) => {
    if (rmbLoopTimer) {
      clearInterval(rmbLoopTimer)
      rmbLoopTimer = null
    }
    const hadMotion = Boolean(rmbState?.sentMove)
    rmbState = null
    if (sendStop && hadMotion && !disposed) {
      void sendCmd({ type: 'gimbal-jog', pan: 0, tilt: 0, speed: 'fast' })
      setTimeout(() => {
        if (!disposed && isConsumerActive()) void sendCmd({ type: 'gimbal-get-angle' })
      }, 320)
    }
  }

  const ensureRmbLoop = () => {
    if (rmbLoopTimer) return
    rmbLoopTimer = setInterval(() => {
      if (disposed || !rmbState || !isConsumerActive()) {
        stopRmbLoop(true)
        return
      }
      const now = performance.now()
      const dtSec = (now - rmbState.lastTickAt) / 1000
      rmbState.lastTickAt = now
      rmbState.tickCount += 1

      const step = stepSmoothGimbalDrag(rmbState, rmbState.target, dtSec)
      rmbState.estYaw = step.estYaw
      rmbState.estPitch = step.estPitch
      rmbState.smoothPan = step.smoothPan
      rmbState.smoothTilt = step.smoothTilt
      gimbal?.setAngle({ yaw: step.estYaw, pitch: step.estPitch })

      if (step.pan !== 0 || step.tilt !== 0) {
        rmbState.sentMove = true
        void sendCmd({ type: 'gimbal-jog', pan: step.pan, tilt: step.tilt, speed: 'fast' })
      } else if (rmbState.sentMove) {
        rmbState.sentMove = false
        void sendCmd({ type: 'gimbal-jog', pan: 0, tilt: 0, speed: 'fast' })
      }

      // Periodically blend real GET_ANGLE feedback (~220 ms) without queuing up calls.
      if (rmbState.tickCount % 4 === 0 && !rmbState.pollingAngle) {
        rmbState.pollingAngle = true
        const activeState = rmbState
        void sendCmd({ type: 'gimbal-get-angle' }).then((res) => {
          activeState.pollingAngle = false
          const real = res?.angle
          if (!real || rmbState !== activeState) return
          activeState.estYaw = wrapYaw180(activeState.estYaw + shortestAngleDelta(activeState.estYaw, real.yaw) * 0.6)
          activeState.estPitch = activeState.estPitch + (real.pitch - activeState.estPitch) * 0.6
        }).catch(() => {
          activeState.pollingAngle = false
        })
      }

      // After mouse release, glide smoothly to target (max 750 ms) then stop cleanly.
      if (rmbState.releasedAt && (step.settled || now - rmbState.releasedAt > 750)) {
        const finalYaw = rmbState.target.yaw
        const finalPitch = rmbState.target.pitch
        stopRmbLoop(true)
        setNote(`Gimbal moved to Y ${finalYaw.toFixed(0)}°, P ${finalPitch.toFixed(0)}°.`)
      }
    }, 55)
  }

  const updateRmbDragTarget = (dxNorm, dyNorm, anchor, isFinal) => {
    const zoom = gimbal?.getZoom?.() ?? 1
    const target = computeDragGimbalTarget(anchor, dxNorm, dyNorm, zoom, mirrorPreview.checked)
    if (!rmbState) {
      rmbState = {
        estYaw: anchor.yaw,
        estPitch: anchor.pitch,
        smoothPan: 0,
        smoothTilt: 0,
        target,
        lastTickAt: performance.now(),
        tickCount: 0,
        sentMove: false,
        pollingAngle: false,
        releasedAt: 0,
      }
    } else {
      rmbState.target = target
    }
    if (isFinal) {
      rmbState.releasedAt = performance.now()
    }
    ensureRmbLoop()
    const sy = target.deltaYaw >= 0 ? `+${target.deltaYaw.toFixed(0)}` : target.deltaYaw.toFixed(0)
    const sp = target.deltaPitch >= 0 ? `+${target.deltaPitch.toFixed(0)}` : target.deltaPitch.toFixed(0)
    return `Gimbal ${sy}° / ${sp}°`
  }

  const viewfinder = mountLiveViewfinder(viewfinderSlot, {
    placeholderText,
    onTapFocus: (x, y) => void sendCmd({ type: 'tap-focus', x, y, functionMode: isPhotoMode() ? 6 : 7 }),
    onStartTrack: (x, y, w, h) => void sendCmd({ type: 'track-start', x, y, w, h }),
    onStopTrack: () => void sendCmd({ type: 'track-stop' }),
    onGimbalDragStart: async () => {
      stopRmbLoop(false)
      if (currentStatus.trackingBox && currentStatus.trackingBox.state !== 'idle') {
        await sendCmd({ type: 'track-stop' })
      }
      const res = await sendCmd({ type: 'gimbal-get-angle' })
      return res?.angle || currentStatus.gimbalAngle || { yaw: 0, pitch: 0 }
    },
    onGimbalDragMove: (dxNorm, dyNorm, anchor) => updateRmbDragTarget(dxNorm, dyNorm, anchor, false),
    onGimbalDragEnd: (dxNorm, dyNorm, anchor) => updateRmbDragTarget(dxNorm, dyNorm, anchor, true),
    onReconnect: () => void startSession(),
  })

  const refreshSavedShootingState = async () => {
    if (consumer !== 'shooting' || !liveApi?.getLastShootingState) return
    try {
      const saved = await liveApi.getLastShootingState()
      if (disposed) return
      savedShootingState = saved ?? null
      gimbal?.setResumeState?.(savedShootingState, isConsumerActive())
    } catch { /* ignore */ }
  }

  let ctx = null
  const handleResumeLastPosition = async () => {
    if (!liveApi?.resumeLastPosition || !isConsumerActive() || disposed) return
    stopRmbLoop(false)
    setNote('Restoring last shooting position...')
    try {
      const res = await liveApi.resumeLastPosition()
      if (disposed || !res) return
      if (res.angle) gimbal?.setAngle(res.angle)
      if (res.settings) {
        controls?.applyReadout(res.settings)
        gimbal?.syncSettings(res.settings)
      }
      if (res.settings || res.shootingMode) {
        onReadout?.(res.settings ?? {}, res.shootingMode ?? null, ctx)
      }
      if (res.message) setNote(res.message)
    } catch (err) {
      if (!disposed) setNote(cleanLiveError(err))
    }
  }

  gimbal = mountGimbalControl(gimbalSlot, {
    sendCmd,
    liveApi,
    setNote,
    isActive: () => isConsumerActive(),
    showResumeLastPosition: consumer === 'shooting',
    onResumeLastPosition: handleResumeLastPosition,
  })

  controls = mountCameraControls(dockSlot, {
    sendCmd,
    showShutter,
    isPhotoMode,
    onShutter: async () => {
      if (!isConsumerActive()) return
      if (isPhotoMode()) {
        const res = await sendCmd({ type: 'take-photo' })
        if (!disposed && res?.ok) onCaptureFinished?.('photo')
      } else if (currentStatus.recording) {
        const res = await sendCmd({ type: 'record-stop', mode: getRecordMode() })
        if (disposed) return
        if (res?.ok) {
          if (currentStatus.recording === true) {
            currentStatus = { ...currentStatus, recording: false, recordingSec: 0 }
            syncRecTimer(false, 0)
          }
          onCaptureFinished?.('video')
        }
      } else {
        const res = await sendCmd({ type: 'record-start', mode: getRecordMode() })
        if (disposed) return
        if (res?.ok && isConsumerActive() && currentStatus.recording !== true) {
          currentStatus = { ...currentStatus, recording: true, recordingSec: 0 }
          syncRecTimer(true, 0)
        }
      }
      if (!disposed) controls.syncShutter(isConsumerActive(), currentStatus.recording === true)
    },
  })

  mirrorPreview.onchange = () => viewfinder.setMirrored(mirrorPreview.checked)
  for (const btn of guideBtns) {
    btn.onclick = () => {
      for (const b of guideBtns) b.setAttribute('aria-pressed', String(b === btn))
      viewfinder.setGuide(btn.dataset.guide)
    }
  }
  histBtn.onclick = () => {
    const next = histBtn.getAttribute('aria-pressed') !== 'true'
    histBtn.setAttribute('aria-pressed', String(next))
    viewfinder.setHistogram(next)
  }
  zebraBtn.onclick = () => {
    const next = zebraBtn.getAttribute('aria-pressed') !== 'true'
    zebraBtn.setAttribute('aria-pressed', String(next))
    viewfinder.setZebra(next)
  }
  peakBtn.onclick = () => {
    const next = peakBtn.getAttribute('aria-pressed') !== 'true'
    peakBtn.setAttribute('aria-pressed', String(next))
    viewfinder.setPeaking(next, peakLevelEl.value)
  }
  peakLevelEl.onchange = () => {
    const active = peakBtn.getAttribute('aria-pressed') === 'true'
    viewfinder.setPeaking(active, peakLevelEl.value)
  }

  async function refreshCustomLuts() {
    if (!lunaApi?.listCustomLuts) return
    try {
      const list = await lunaApi.listCustomLuts()
      if (disposed || !Array.isArray(list)) return
      customLuts = list
      const prev = lutSelect.value
      lutSelect.innerHTML = '<option value="off">Off</option><option value="ilog-rec709">I-Log -&gt; Rec.709</option>'
      for (const lut of customLuts) {
        const opt = document.createElement('option')
        opt.value = `cube:${lut.path}`
        opt.textContent = lut.name || lut.fileName || lut.path
        lutSelect.append(opt)
      }
      if ([...lutSelect.options].some((o) => o.value === prev)) lutSelect.value = prev
    } catch { /* ignore */ }
  }

  lutSelect.onchange = () => {
    const val = lutSelect.value
    if (val === 'off') void viewfinder.setLut(null, '', false)
    else if (val === 'ilog-rec709') void viewfinder.setLut(null, '', true)
    else if (val.startsWith('cube:')) {
      const path = val.slice(5)
      const label = lutSelect.options[lutSelect.selectedIndex]?.textContent || 'Custom LUT'
      void viewfinder.setLut(path, label, false)
    }
  }

  lutDirBtn.onclick = async () => {
    if (!lunaApi?.chooseLutDir) return
    try {
      const chosen = await lunaApi.chooseLutDir()
      if (chosen && !disposed) {
        await refreshCustomLuts()
        setNote(`LUT folder updated (${customLuts.length} .cube files)`)
      }
    } catch (err) {
      if (!disposed) setNote(cleanLiveError(err))
    }
  }
  void refreshCustomLuts()

  function syncRecTimer(recording, serverSec) {
    if (disposed) return
    clearInterval(recTickTimer)
    recTickTimer = null
    if (!recPill) return
    if (!recording) {
      recPill.hidden = true
      localRecSec = 0
      return
    }
    localRecSec = Number.isFinite(serverSec) ? serverSec : localRecSec
    recPill.hidden = false
    recTime.textContent = formatRecTimer(localRecSec)
    recTickTimer = setInterval(() => {
      localRecSec += 1
      recTime.textContent = formatRecTimer(localRecSec)
    }, 1000)
  }

  async function syncFromCamera() {
    if (disposed || !isConsumerActive()) return
    if (showShutter) void sendCmd({ type: 'capture-status' })
    const res = await sendCmd({ type: 'camera-settings-get', functionMode: isPhotoMode() ? 6 : 7 })
    if (res?.settings && !disposed) {
      controls.applyReadout(res.settings)
      gimbal.syncSettings(res.settings)
      onReadout?.(res.settings, undefined, ctx)
    }
    void sendCmd({ type: 'gimbal-get-angle' })
  }

  function paintStatus(status) {
    if (!status || disposed) return
    const wasRecording = currentStatus.recording === true
    currentStatus = status
    viewfinder.updateStatus(status)

    const active = isConsumerActive(status)
    const sharedFromOther = !active && status.state === 'streaming' && (consumer === 'shooting' ? status.webcamActive : status.shootingActive)
    sessionBtn.textContent = active ? stopLabel : startLabel
    sessionBtn.classList.toggle('primary', !active)

    const labels = {
      off: ['Off', 'off'],
      starting: ['Starting', 'starting'],
      streaming: [sharedFromOther ? 'Shared (Webcam)' : (consumer === 'webcam' ? 'Streaming' : 'Live'), 'live'],
      stalled: ['Stalled', 'warn'],
      stopped: ['Stopped', 'off'],
      error: ['Disconnected', 'error'],
    }
    const [label, tone] = labels[status.state] ?? ['Off', 'off']
    statusPill.textContent = label
    statusPill.dataset.tone = tone

    if (status.gimbalAngle) gimbal.setAngle(status.gimbalAngle)
    gimbal.setTrackingState(status.trackingBox?.state || 'idle')
    gimbal.setResumeState?.(savedShootingState, active)
    const nextRecording = status.recording === true
    if (nextRecording !== wasRecording) {
      syncRecTimer(nextRecording, status.recordingSec)
    }
    controls.syncShutter(active, nextRecording)
    onStatus?.(status)

    if (active && status.state === 'streaming' && !syncedSettings) {
      syncedSettings = true
      void syncFromCamera()
    } else if (!active) {
      syncedSettings = false
    }
  }

  async function startSession() {
    if (busy || !liveApi?.start) return
    onBeforeStart?.()
    busy = true
    sessionBtn.disabled = true
    setNote(consumer === 'webcam' ? 'Starting webcam stream...' : 'Connecting live monitor...')
    try {
      const next = await liveApi.start(consumer)
      if (!disposed) {
        paintStatus(next)
        setNote(consumer === 'webcam' ? 'Webcam active.' : 'Live monitor active.')
        syncedSettings = true
        void refreshSavedShootingState()
        void syncFromCamera()
      }
    } catch (err) {
      if (!disposed) {
        const msg = cleanLiveError(err)
        setNote(msg)
        const noteEl = controls.getNoteEl()
        if (/Download transfer in progress/i.test(msg) && onOpenDownloads && noteEl) {
          const link = document.createElement('button')
          link.type = 'button'
          link.textContent = 'Open Downloads'
          link.style.marginLeft = '8px'
          link.onclick = () => onOpenDownloads()
          noteEl.append(' ', link)
        }
      }
    } finally {
      busy = false
      if (!disposed) sessionBtn.disabled = false
    }
  }

  async function stopSession() {
    if (busy || !liveApi?.stop) return
    busy = true
    sessionBtn.disabled = true
    try {
      const next = await liveApi.stop(consumer)
      if (!disposed) {
        paintStatus(next)
        void refreshSavedShootingState()
        if (consumer === 'shooting' && next.webcamActive) {
          setNote('Left Shooting monitor (Webcam stays live).')
        } else {
          setNote(consumer === 'webcam' ? 'Webcam stopped.' : 'Live monitor stopped.')
        }
      }
    } catch (err) {
      if (!disposed) setNote(cleanLiveError(err))
    } finally {
      busy = false
      if (!disposed) sessionBtn.disabled = false
    }
  }

  sessionBtn.onclick = () => {
    if (isConsumerActive()) void stopSession()
    else void startSession()
  }

  ctx = {
    sendCmd,
    setNote,
    viewfinder,
    gimbal,
    controls,
    gimbalSlot,
    getStatus: () => currentStatus,
    syncShutter: () => controls.syncShutter(isConsumerActive(), currentStatus.recording === true),
    isDisposed: () => disposed,
  }

  const hudLeftCleanup = mountHudLeft?.(hudLeft, ctx)
  const hudCleanup = mountHudRight?.(hudRight, ctx)
  const barCleanup = mountStageBar?.(stageBarExtra, ctx)

  void refreshSavedShootingState()
  const unsub = liveApi?.onStatus ? liveApi.onStatus(paintStatus) : () => {}
  if (liveApi?.status) {
    void liveApi.status().then(paintStatus).catch(() => {})
  } else {
    sessionBtn.disabled = true
  }

  return () => {
    disposed = true
    stopRmbLoop(true)
    clearInterval(recTickTimer)
    hudLeftCleanup?.()
    hudCleanup?.()
    barCleanup?.()
    unsub()
    controls.destroy()
    gimbal.destroy()
    viewfinder.destroy()
    if (releaseOnUnmount && isConsumerActive() && liveApi?.stop) {
      void liveApi.stop(consumer).catch(() => {})
    }
  }
}
