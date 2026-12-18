// Shared 3-zone Live Workspace Shell used identically by Webcam and Shooting tabs:
// 1. Top HUD (session toggle, status pill, mode-specific controls)
// 2. Center (16:9 viewfinder + slim stage bar on left; unified 2D Gimbal on right)
// 3. Bottom Dock (unified 2x4 Camera Controls + Face Priority + status line)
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

export function cleanLiveError(err) {
  return String(err?.message ?? err ?? 'Operation failed')
    .replace(/^Error invoking remote method '[^']+': Error: /, '')
}

export function mountLiveWorkspace(article, config) {
  const {
    consumer,
    liveApi,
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
    mountHudRight = null,
    mountStageBar = null,
    onBeforeStart = null,
    onReadout = null,
    onStatus = null,
  } = config

  article.innerHTML =
    `<div class="live-workspace-shell" data-mode="${consumer}">`
    + '<div class="panel live-hud">'
    + '<div class="live-hud-left">'
    + `<button type="button" class="primary lw-session-btn">${startLabel}</button>`
    + '<span class="live-pill lw-status-pill" data-tone="off">Off</span>'
    + '<span class="live-pill lw-battery-pill" hidden title="Camera battery level"></span>'
    + (showRecPill ? '<span class="sh-rec-pill lw-rec-pill" hidden>&#9679; REC <span class="lw-rec-time">00:00</span></span>' : '')
    + '</div>'
    + '<div class="live-hud-right"></div>'
    + '</div>'
    + '<div class="live-center">'
    + '<div class="live-stage-wrap">'
    + '<div class="live-viewfinder-slot"></div>'
    + '<div class="live-stage-bar">'
    + '<label class="settings-check"><input type="checkbox" class="lw-mirror-preview"> Mirror preview</label>'
    + '<div class="live-stage-bar-extra"></div>'
    + '</div>'
    + '</div>'
    + '<div class="live-gimbal-slot"></div>'
    + '</div>'
    + '<div class="live-dock-slot"></div>'
    + '</div>'

  const sessionBtn = article.querySelector('.lw-session-btn')
  const statusPill = article.querySelector('.lw-status-pill')
  const batteryPill = article.querySelector('.lw-battery-pill')
  const recPill = article.querySelector('.lw-rec-pill')
  const recTime = article.querySelector('.lw-rec-time')
  const hudRight = article.querySelector('.live-hud-right')
  const viewfinderSlot = article.querySelector('.live-viewfinder-slot')
  const mirrorPreview = article.querySelector('.lw-mirror-preview')
  const stageBarExtra = article.querySelector('.live-stage-bar-extra')
  const gimbalSlot = article.querySelector('.live-gimbal-slot')
  const dockSlot = article.querySelector('.live-dock-slot')

  let currentStatus = { state: 'off', webcamActive: false, shootingActive: false, recording: false, recordingSec: 0 }
  let busy = false
  let disposed = false
  let syncedSettings = false
  let recTickTimer = null
  let localRecSec = 0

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

  gimbal = mountGimbalControl(gimbalSlot, {
    sendCmd,
    liveApi,
    setNote,
    isActive: () => isConsumerActive(),
  })

  controls = mountCameraControls(dockSlot, {
    sendCmd,
    showShutter,
    isPhotoMode,
    onShutter: async () => {
      if (!isConsumerActive()) return
      if (isPhotoMode()) {
        await sendCmd({ type: 'take-photo' })
      } else if (currentStatus.recording) {
        await sendCmd({ type: 'record-stop', mode: getRecordMode() })
      } else {
        await sendCmd({ type: 'record-start', mode: getRecordMode() })
      }
      controls.syncShutter(isConsumerActive(), currentStatus.recording === true)
    },
  })

  mirrorPreview.onchange = () => viewfinder.setMirrored(mirrorPreview.checked)

  function syncRecTimer(recording, serverSec) {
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
      onReadout?.(res.settings)
    }
    void sendCmd({ type: 'gimbal-get-angle' })
  }

  function paintStatus(status) {
    if (!status || disposed) return
    const wasRecording = currentStatus.recording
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

    if (batteryPill) {
      if (typeof status.batteryPercent === 'number' && Number.isFinite(status.batteryPercent)) {
        batteryPill.textContent = `Bat ${status.batteryPercent}%`
        batteryPill.dataset.tone = status.batteryPercent <= 20 ? 'warn' : 'off'
        batteryPill.hidden = false
      } else {
        batteryPill.hidden = true
      }
    }

    if (status.gimbalAngle) gimbal.setAngle(status.gimbalAngle)
    gimbal.setTrackingState(status.trackingBox?.state || 'idle')
    if (status.recording !== wasRecording) {
      syncRecTimer(status.recording === true, status.recordingSec)
    }
    controls.syncShutter(active, status.recording === true)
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

  const ctx = {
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

  const hudCleanup = mountHudRight?.(hudRight, ctx)
  const barCleanup = mountStageBar?.(stageBarExtra, ctx)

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
