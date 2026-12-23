import {
  LIVE_CMD,
  buildCaptureStatusRequest,
  buildGetPhotographyOptionsBody,
  buildGimbalBackCenterBody,
  buildGimbalFlipBody,
  buildGimbalGetAngleBody,
  buildGimbalSetAngleBody,
  buildGimbalStickMoveBody,
  buildPhotographyOptionsBody,
  buildShootingModeBody,
  buildStartCaptureBody,
  buildStartTrackingBody,
  buildStopCaptureBody,
  buildTapFocusBody,
  parseCaptureStatusResponse,
  parseGimbalAngleResponse,
  parsePhotographyOptionsResponse,
  parseSetPhotographyOptionsResp,
  type CameraSettingsReadout,
  type GimbalAngle,
  type LiveCameraControlPatch,
  type ShootingModeName,
  type TrackingBox,
} from './lunaLiveProtocol.ts'
import type { CameraStorageInfo, CameraTelemetryInfo } from '../devices/insta360/lunaBleCodec.ts'

export type LiveConsumer = 'webcam' | 'shooting'
export type LiveSessionState = 'off' | 'starting' | 'streaming' | 'stalled' | 'stopped' | 'error'

export interface LiveSessionStatus {
  state: LiveSessionState
  consumers: LiveConsumer[]
  webcamActive: boolean
  shootingActive: boolean
  streamUrl: string | null
  mjpegUrl: string | null
  obsStreamUrl: string | null
  frames: number
  bytes: number
  fps: number
  lastFrameAt: number | null
  recording: boolean
  recordingSec: number
  gimbalAngle: GimbalAngle | null
  trackingBox: TrackingBox | null
  batteryPercent: number | null
  batteryCharging: boolean | null
  remoteBatteryPercent: number | null
  remoteBatteryCharging: boolean | null
  storage: CameraStorageInfo | null
  telemetryObservedAt: number | null
  message: string
  error: string | null
}

export type LiveCommandRequest =
  | { type: 'gimbal-recenter' }
  | { type: 'gimbal-level' }
  | { type: 'gimbal-flip' }
  | { type: 'gimbal-get-angle' }
  | { type: 'gimbal-set-angle'; roll: number; pitch: number; yaw: number }
  | { type: 'gimbal-jog'; pan: number; tilt: number; speed?: 'slow' | 'medium' | 'fast' }
  | { type: 'track-start'; x: number; y: number; w: number; h: number }
  | { type: 'track-stop' }
  | { type: 'tap-focus'; x: number; y: number; functionMode?: number }
  | { type: 'take-photo' }
  | { type: 'record-start'; mode?: ShootingModeName }
  | { type: 'record-stop'; mode?: ShootingModeName }
  | { type: 'capture-status' }
  | { type: 'wake-screen' }
  | { type: 'shooting-mode'; mode: ShootingModeName }
  | { type: 'camera-options'; patch: LiveCameraControlPatch; functionMode?: number }
  | { type: 'camera-settings-get'; functionMode?: number }

export interface LiveCommandResult {
  ok: boolean
  code?: number
  supported: boolean
  message: string
  angle?: GimbalAngle | null
  recording?: boolean
  recordingSec?: number
  appliedTypes?: number[]
  settings?: CameraSettingsReadout
}

export interface LiveTransportHandle {
  streamUrl: string
  mjpegUrl?: string | null
  obsStreamUrl: string | null
  sendCommand: (code: number, body: Buffer, timeoutMs?: number) => Promise<{ code: number; body: Buffer }>
  stop: () => Promise<void>
}

export interface LiveSessionOwnerDeps {
  hasActiveTransfer: () => boolean
  stopFileOwner: () => Promise<void>
  startTransport: (
    onFrame: (frame: Buffer) => void,
    onLost: (reason: string) => void,
    onTracking?: (box: TrackingBox) => void,
    onBattery?: (sample: number | { level: number; charging: boolean } | CameraTelemetryInfo | null) => void,
  ) => Promise<LiveTransportHandle>
  onStatusChanged?: (status: LiveSessionStatus) => void
  stallTimeoutMs?: number
  stallCheckIntervalMs?: number
}

const DEFAULT_STALL_TIMEOUT_MS = 6_000
const DEFAULT_STALL_CHECK_MS = 1_500

export function createLiveSessionOwner(deps: LiveSessionOwnerDeps) {
  const stallTimeoutMs = deps.stallTimeoutMs ?? DEFAULT_STALL_TIMEOUT_MS
  const stallCheckIntervalMs = deps.stallCheckIntervalMs ?? DEFAULT_STALL_CHECK_MS

  const consumers = new Set<LiveConsumer>()
  let transport: LiveTransportHandle | null = null
  let stallTimer: ReturnType<typeof setInterval> | null = null
  let releaseRetryTimer: ReturnType<typeof setTimeout> | null = null
  let queue: Promise<unknown> = Promise.resolve()
  let fpsWindowStart = 0
  let fpsWindowFrames = 0
  let activeRecordMode: ShootingModeName = 'video'
  let lastTrackPublishAt = 0
  let trackPendingTarget: { cx: number; cy: number; until: number } | null = null
  let pausedForReview = false
  let resumeGraceAt = 0

  let status: LiveSessionStatus = {
    state: 'off',
    consumers: [],
    webcamActive: false,
    shootingActive: false,
    streamUrl: null,
    mjpegUrl: null,
    obsStreamUrl: null,
    frames: 0,
    bytes: 0,
    fps: 0,
    lastFrameAt: null,
    recording: false,
    recordingSec: 0,
    gimbalAngle: null,
    trackingBox: null,
    batteryPercent: null,
    batteryCharging: null,
    remoteBatteryPercent: null,
    remoteBatteryCharging: null,
    storage: null,
    telemetryObservedAt: null,
    message: 'Live preview is off',
    error: null,
  }

  function serialize<T>(fn: () => Promise<T>): Promise<T> {
    const run = queue.then(fn, fn)
    queue = run.then(() => undefined, () => undefined)
    return run
  }

  function publish(patch: Partial<LiveSessionStatus>): LiveSessionStatus {
    const list = [...consumers]
    status = {
      ...status,
      ...patch,
      consumers: list,
      webcamActive: consumers.has('webcam'),
      shootingActive: consumers.has('shooting'),
    }
    deps.onStatusChanged?.({ ...status })
    return { ...status }
  }

  function clearStallTimer(): void {
    if (releaseRetryTimer) {
      clearTimeout(releaseRetryTimer)
      releaseRetryTimer = null
    }
    if (!stallTimer) return
    clearInterval(stallTimer)
    stallTimer = null
  }

  function startStallTimer(): void {
    clearStallTimer()
    stallTimer = setInterval(() => {
      if (!transport || consumers.size === 0 || pausedForReview) return
      const now = Date.now()
      const ref = Math.max(status.lastFrameAt ?? 0, fpsWindowStart, resumeGraceAt)
      if (ref > 0 && now - ref >= stallTimeoutMs && status.state !== 'stalled') {
        publish({
          state: 'stalled',
          fps: 0,
          message: 'No frames received. Wake the camera screen or click Reconnect.',
        })
      }
    }, stallCheckIntervalMs)
    stallTimer.unref()
  }

  function handleFrame(frame: Buffer): void {
    if (!transport || frame.length === 0) return
    const now = Date.now()
    if (fpsWindowStart === 0) fpsWindowStart = now
    fpsWindowFrames += 1
    let nextFps = status.fps
    const elapsed = now - fpsWindowStart
    if (elapsed >= 1000) {
      nextFps = Math.round((fpsWindowFrames * 1000) / elapsed)
      fpsWindowStart = now
      fpsWindowFrames = 0
    }
    const wasNotStreaming = status.state !== 'streaming'
    status = {
      ...status,
      state: 'streaming',
      frames: status.frames + 1,
      bytes: status.bytes + frame.length,
      fps: nextFps,
      lastFrameAt: now,
      message: 'Live stream connected',
      error: null,
    }
    if (wasNotStreaming || status.frames % 30 === 0) {
      deps.onStatusChanged?.({ ...status })
    }
  }

  function handleTracking(box: TrackingBox): void {
    if (!transport) return
    const nextBox = box.state === 'idle' ? null : box
    const now = Date.now()
    if (trackPendingTarget) {
      if (now > trackPendingTarget.until) {
        trackPendingTarget = null
      } else if (!nextBox) {
        return
      } else {
        const cx = nextBox.x + nextBox.w / 2
        const cy = nextBox.y + nextBox.h / 2
        const dist = Math.hypot(cx - trackPendingTarget.cx, cy - trackPendingTarget.cy)
        if (dist > 0.32) return
        trackPendingTarget = null
      }
    }
    const stateChanged = (status.trackingBox?.state ?? 'idle') !== (nextBox?.state ?? 'idle')
    if (!stateChanged && now - lastTrackPublishAt < 90) return
    lastTrackPublishAt = now
    publish({ trackingBox: nextBox })
  }

  function handleBattery(sample: number | { level: number; charging: boolean } | CameraTelemetryInfo | null): void {
    if (consumers.size === 0 || !sample) return
    const now = Date.now()
    if (typeof sample === 'number') {
      publish({ batteryPercent: sample, batteryCharging: null, telemetryObservedAt: now })
      return
    }
    if ('level' in sample) {
      publish({
        batteryPercent: sample.level,
        batteryCharging: sample.charging === true,
        telemetryObservedAt: now,
      })
      return
    }
    if (!sample.camera && !sample.remote && !sample.storage) return
    publish({
      batteryPercent: sample.camera ? sample.camera.level : status.batteryPercent,
      batteryCharging: sample.camera ? sample.camera.charging === true : status.batteryCharging,
      remoteBatteryPercent: sample.remote ? sample.remote.level : null,
      remoteBatteryCharging: sample.remote ? sample.remote.charging === true : null,
      storage: sample.storage ?? status.storage,
      telemetryObservedAt: now,
    })
  }

  function handleLost(reason: string): void {
    clearStallTimer()
    pausedForReview = false
    resumeGraceAt = 0
    const active = transport
    transport = null
    consumers.clear()
    void active?.stop().catch(() => {})
    publish({
      state: 'error',
      streamUrl: null,
      mjpegUrl: null,
      obsStreamUrl: null,
      fps: 0,
      trackingBox: null,
      batteryPercent: null,
      batteryCharging: null,
      remoteBatteryPercent: null,
      remoteBatteryCharging: null,
      storage: null,
      telemetryObservedAt: null,
      message: reason || 'Camera live connection lost',
      error: reason || 'Camera live connection lost',
    })
  }

  async function teardownTransport(nextState: LiveSessionState, message: string): Promise<LiveSessionStatus> {
    clearStallTimer()
    pausedForReview = false
    resumeGraceAt = 0
    const active = transport
    transport = null
    fpsWindowStart = 0
    fpsWindowFrames = 0
    if (active) {
      await active.stop().catch(() => {})
    }
    return publish({
      state: nextState,
      streamUrl: null,
      mjpegUrl: null,
      obsStreamUrl: null,
      frames: 0,
      bytes: 0,
      fps: 0,
      lastFrameAt: null,
      recording: false,
      recordingSec: 0,
      trackingBox: null,
      batteryPercent: null,
      batteryCharging: null,
      remoteBatteryPercent: null,
      remoteBatteryCharging: null,
      storage: null,
      telemetryObservedAt: null,
      message,
      error: null,
    })
  }

  async function acquire(consumer: LiveConsumer): Promise<LiveSessionStatus> {
    return serialize(async () => {
      if (deps.hasActiveTransfer()) {
        throw new Error('Download transfer in progress. Pause or finish downloads before starting Live View.')
      }
      consumers.add(consumer)
      if (transport) {
        return publish({})
      }
      fpsWindowStart = Date.now()
      fpsWindowFrames = 0
      publish({
        state: 'starting',
        frames: 0,
        bytes: 0,
        fps: 0,
        lastFrameAt: null,
        message: 'Starting camera live stream...',
        error: null,
      })
      try {
        await deps.stopFileOwner()
        const handle = await deps.startTransport(handleFrame, handleLost, handleTracking, handleBattery)
        transport = handle
        startStallTimer()
        return publish({
          state: status.frames > 0 ? 'streaming' : 'starting',
          streamUrl: handle.streamUrl,
          mjpegUrl: handle.mjpegUrl ?? null,
          obsStreamUrl: handle.obsStreamUrl,
          message: status.frames > 0 ? 'Live stream connected' : 'Waiting for camera video frames...',
          error: null,
        })
      } catch (err) {
        consumers.delete(consumer)
        const msg = err instanceof Error ? err.message : String(err)
        publish({
          state: 'error',
          streamUrl: null,
          obsStreamUrl: null,
          message: msg,
          error: msg,
        })
        throw err
      }
    })
  }

  async function release(consumer: LiveConsumer): Promise<LiveSessionStatus> {
    return serialize(async () => {
      consumers.delete(consumer)
      if (consumers.size > 0) {
        return publish({})
      }
      return teardownTransport('off', 'Live preview is off')
    })
  }

  async function stopAll(): Promise<LiveSessionStatus> {
    return serialize(async () => {
      consumers.clear()
      return teardownTransport('off', 'Live preview stopped')
    })
  }

  async function sendCommand(req: LiveCommandRequest): Promise<LiveCommandResult> {
    return serialize(async () => {
      if (!transport) {
        return { ok: false, supported: true, message: 'Live session is not active' }
      }
      try {
        if (req.type === 'gimbal-recenter') {
          if (releaseRetryTimer) { clearTimeout(releaseRetryTimer); releaseRetryTimer = null }
          await transport.sendCommand(LIVE_CMD.CANCEL_TRACKING, Buffer.alloc(0), 2000).catch(() => {})
          const res = await transport.sendCommand(LIVE_CMD.GIMBAL_CONTROL, buildGimbalBackCenterBody())
          let angle: GimbalAngle | null = null
          if (res.code === 200) {
            const angRes = await transport.sendCommand(LIVE_CMD.GIMBAL_CONTROL, buildGimbalGetAngleBody(), 2000).catch(() => null)
            if (angRes && angRes.code === 200) {
              angle = parseGimbalAngleResponse(angRes.body)
              if (angle) publish({ gimbalAngle: angle })
            }
          }
          return {
            ok: res.code === 200,
            code: res.code,
            supported: res.code !== 400 && res.code !== 501,
            angle,
            message: res.code === 200 ? 'Gimbal recentered' : `Camera returned ${res.code}`,
          }
        }
        if (req.type === 'gimbal-flip') {
          if (releaseRetryTimer) { clearTimeout(releaseRetryTimer); releaseRetryTimer = null }
          const res = await transport.sendCommand(LIVE_CMD.GIMBAL_CONTROL, buildGimbalFlipBody())
          return {
            ok: res.code === 200,
            code: res.code,
            supported: res.code !== 400 && res.code !== 501,
            message: res.code === 200 ? 'Gimbal flipped' : `Camera returned ${res.code}`,
          }
        }
        if (req.type === 'gimbal-level') {
          if (releaseRetryTimer) { clearTimeout(releaseRetryTimer); releaseRetryTimer = null }
          let keepYaw = 0
          const curRes = await transport.sendCommand(LIVE_CMD.GIMBAL_CONTROL, buildGimbalGetAngleBody(), 2000).catch(() => null)
          const cur = curRes && curRes.code === 200 ? parseGimbalAngleResponse(curRes.body) : null
          if (cur && Number.isFinite(cur.yaw)) keepYaw = cur.yaw
          const res = await transport.sendCommand(LIVE_CMD.GIMBAL_CONTROL, buildGimbalSetAngleBody(0, 0, keepYaw))
          const angle = res.code === 200 ? (parseGimbalAngleResponse(res.body) ?? (cur ? { ...cur, roll: 0, pitch: 0 } : null)) : null
          if (angle) publish({ gimbalAngle: angle })
          return {
            ok: res.code === 200,
            code: res.code,
            supported: res.code !== 400 && res.code !== 501,
            angle,
            message: res.code === 200 ? 'Gimbal leveled' : `Camera returned ${res.code}`,
          }
        }
        if (req.type === 'gimbal-get-angle') {
          const res = await transport.sendCommand(LIVE_CMD.GIMBAL_CONTROL, buildGimbalGetAngleBody())
          const angle = res.code === 200 ? parseGimbalAngleResponse(res.body) : null
          if (angle) publish({ gimbalAngle: angle })
          return {
            ok: res.code === 200 && angle !== null,
            code: res.code,
            supported: res.code !== 400 && res.code !== 501,
            angle,
            message: angle ? `Yaw ${angle.yaw.toFixed(1)}, Pitch ${angle.pitch.toFixed(1)}` : `Camera returned ${res.code}`,
          }
        }
        if (req.type === 'gimbal-set-angle') {
          if (releaseRetryTimer) { clearTimeout(releaseRetryTimer); releaseRetryTimer = null }
          const roll = Number.isFinite(req.roll) ? req.roll : 0
          const pitch = Number.isFinite(req.pitch) ? req.pitch : 0
          const yaw = Number.isFinite(req.yaw) ? req.yaw : 0
          const res = await transport.sendCommand(LIVE_CMD.GIMBAL_CONTROL, buildGimbalSetAngleBody(roll, pitch, yaw))
          const angle = res.code === 200 ? (parseGimbalAngleResponse(res.body) ?? { grf: 0, roll, pitch, yaw }) : null
          if (angle) publish({ gimbalAngle: angle })
          return {
            ok: res.code === 200,
            code: res.code,
            supported: res.code !== 400 && res.code !== 501,
            angle,
            message: res.code === 200 ? 'Gimbal angle updated' : `Camera returned ${res.code}`,
          }
        }
        if (req.type === 'gimbal-jog') {
          if (releaseRetryTimer) {
            clearTimeout(releaseRetryTimer)
            releaseRetryTimer = null
          }
          const isStop = Math.abs(req.pan) < 1e-3 && Math.abs(req.tilt) < 1e-3
          const body = buildGimbalStickMoveBody(req.pan, req.tilt, req.speed)
          const res = await transport.sendCommand(LIVE_CMD.GIMBAL_CONTROL, body)
          if (isStop && res.code === 200) {
            // OpenInstaCine controls.md: send stick release twice 150 ms apart so the head never coasts.
            const activeTransport = transport
            releaseRetryTimer = setTimeout(() => {
              releaseRetryTimer = null
              if (transport !== activeTransport || !transport) return
              void activeTransport.sendCommand(LIVE_CMD.GIMBAL_CONTROL, buildGimbalStickMoveBody(0, 0), 2000).catch(() => {})
            }, 150)
            releaseRetryTimer.unref()
          }
          return {
            ok: res.code === 200,
            code: res.code,
            supported: res.code !== 400 && res.code !== 501,
            message: res.code === 200 ? (isStop ? 'Gimbal stopped' : 'Gimbal moving') : `Camera returned ${res.code}`,
          }
        }
        if (req.type === 'track-start') {
          // Hardware-verified on Luna Ultra v1.2.7: cmd 237 while already tracking returns 200
          // but silently stays locked on the old target unless cmd 238 CANCEL_TRACKING runs first.
          if (status.trackingBox && status.trackingBox.state !== 'idle') {
            await transport.sendCommand(LIVE_CMD.CANCEL_TRACKING, Buffer.alloc(0), 2000).catch(() => {})
            publish({ trackingBox: null })
            await new Promise((r) => setTimeout(r, 180))
          }
          trackPendingTarget = {
            cx: req.x + req.w / 2,
            cy: req.y + req.h / 2,
            until: Date.now() + 450,
          }
          const res = await transport.sendCommand(
            LIVE_CMD.START_TRACKING,
            buildStartTrackingBody(req.x, req.y, req.w, req.h),
          )
          if (res.code === 200) {
            publish({ trackingBox: { state: 'tracking', x: req.x, y: req.y, w: req.w, h: req.h } })
          } else {
            trackPendingTarget = null
          }
          return {
            ok: res.code === 200,
            code: res.code,
            supported: res.code !== 400 && res.code !== 501,
            message: res.code === 200 ? 'Deep Track active' : `Deep Track returned ${res.code}`,
          }
        }
        if (req.type === 'track-stop') {
          trackPendingTarget = null
          const res = await transport.sendCommand(LIVE_CMD.CANCEL_TRACKING, Buffer.alloc(0))
          publish({ trackingBox: null })
          return {
            ok: res.code === 200,
            code: res.code,
            supported: res.code !== 400 && res.code !== 501,
            message: res.code === 200 ? 'Deep Track stopped' : `Cancel track returned ${res.code}`,
          }
        }
        if (req.type === 'tap-focus') {
          const res = await transport.sendCommand(
            LIVE_CMD.SET_PHOTOGRAPHY_OPTIONS,
            buildTapFocusBody(req.x, req.y, req.functionMode ?? 7),
          )
          const supported = res.code !== 400 && res.code !== 501
          return {
            ok: res.code === 200,
            code: res.code,
            supported,
            message: res.code === 200
              ? `Focus point (${Math.round(req.x * 100)}%, ${Math.round(req.y * 100)}%)`
              : supported ? `Focus returned ${res.code}` : 'Tap-to-Focus not supported by camera firmware',
          }
        }
        if (req.type === 'take-photo') {
          const res = await transport.sendCommand(LIVE_CMD.TAKE_PICTURE, Buffer.alloc(0))
          return {
            ok: res.code === 200,
            code: res.code,
            supported: res.code !== 400 && res.code !== 501,
            message: res.code === 200 ? 'Photo captured' : `Photo capture returned ${res.code}`,
          }
        }
        if (req.type === 'record-start') {
          activeRecordMode = req.mode ?? 'video'
          const res = await transport.sendCommand(LIVE_CMD.START_CAPTURE, buildStartCaptureBody(activeRecordMode))
          if (res.code === 200) publish({ recording: true, recordingSec: 0 })
          return {
            ok: res.code === 200,
            code: res.code,
            supported: res.code !== 400 && res.code !== 501,
            recording: res.code === 200,
            message: res.code === 200 ? 'Recording started' : `Start record returned ${res.code}`,
          }
        }
        if (req.type === 'record-stop') {
          const mode = req.mode ?? activeRecordMode
          const res = await transport.sendCommand(LIVE_CMD.STOP_CAPTURE, buildStopCaptureBody(mode))
          if (res.code === 200) publish({ recording: false, recordingSec: 0 })
          return {
            ok: res.code === 200,
            code: res.code,
            supported: res.code !== 400 && res.code !== 501,
            recording: false,
            message: res.code === 200 ? 'Recording stopped' : `Stop record returned ${res.code}`,
          }
        }
        if (req.type === 'capture-status') {
          const res = await transport.sendCommand(LIVE_CMD.GET_CAPTURE_STATUS, buildCaptureStatusRequest())
          const parsed = res.code === 200 ? parseCaptureStatusResponse(res.body) : { state: 0, captureTimeSec: 0, isRecording: false }
          if (res.code === 200) publish({ recording: parsed.isRecording, recordingSec: parsed.captureTimeSec })
          return {
            ok: res.code === 200,
            code: res.code,
            supported: true,
            recording: parsed.isRecording,
            recordingSec: parsed.captureTimeSec,
            message: parsed.isRecording ? `Recording (${parsed.captureTimeSec}s)` : 'Idle',
          }
        }
        if (req.type === 'wake-screen') {
          await transport.sendCommand(LIVE_CMD.REQUEST_WAKEUP, Buffer.from([0x08, 0x01])).catch(() => {})
          const res = await transport.sendCommand(LIVE_CMD.OPEN_OLED, Buffer.alloc(0))
          return {
            ok: res.code === 200,
            code: res.code,
            supported: res.code !== 400 && res.code !== 501,
            message: res.code === 200 ? 'Camera wake sent' : `Wake returned ${res.code}`,
          }
        }
        if (req.type === 'shooting-mode') {
          const res = await transport.sendCommand(LIVE_CMD.SET_OPTIONS, buildShootingModeBody(req.mode))
          return {
            ok: res.code === 200,
            code: res.code,
            supported: res.code !== 400 && res.code !== 501,
            message: res.code === 200 ? `Mode switched to ${req.mode}` : `Mode switch returned ${res.code}`,
          }
        }
        if (req.type === 'camera-settings-get') {
          const res = await transport.sendCommand(
            LIVE_CMD.GET_PHOTOGRAPHY_OPTIONS,
            buildGetPhotographyOptionsBody(undefined, req.functionMode ?? 7),
          )
          const settings = res.code === 200 ? parsePhotographyOptionsResponse(res.body) : undefined
          return {
            ok: res.code === 200,
            code: res.code,
            supported: res.code !== 400 && res.code !== 501,
            settings,
            message: res.code === 200 ? 'Camera settings synced' : `Read settings returned ${res.code}`,
          }
        }
        if (req.type === 'camera-options') {
          const res = await transport.sendCommand(
            LIVE_CMD.SET_PHOTOGRAPHY_OPTIONS,
            buildPhotographyOptionsBody(req.patch, req.functionMode ?? (req.patch.isPhoto ? 6 : 7)),
          )
          const appliedTypes = res.code === 200 ? parseSetPhotographyOptionsResp(res.body) : []
          const supported = res.code !== 400 && res.code !== 501
          let msg = 'Camera settings applied'
          if (res.code !== 200) {
            msg = supported ? `Camera returned ${res.code}` : 'Setting unavailable on this firmware'
          } else if (req.patch.wbAuto !== undefined || req.patch.wbKelvin !== undefined) {
            msg = 'White balance sent (camera applies in ~4s)'
          } else if (req.patch.faceMetering !== undefined) {
            msg = 'Metering sent (camera applies in ~4s)'
          } else if (req.patch.colorMode !== undefined) {
            msg = 'Color mode sent (switching pipeline ~1s)'
          }
          return {
            ok: res.code === 200,
            code: res.code,
            supported,
            appliedTypes,
            message: msg,
          }
        }
        return { ok: false, supported: false, message: 'Unknown command' }
      } catch (err) {
        return {
          ok: false,
          supported: true,
          message: err instanceof Error ? err.message : String(err),
        }
      }
    })
  }

  function setPausedForReview(paused: boolean): void {
    pausedForReview = paused
    if (!paused) {
      const now = Date.now()
      fpsWindowStart = now
      resumeGraceAt = now
    }
  }

  return {
    getStatus: (): LiveSessionStatus => ({ ...status }),
    getConsumers: (): LiveConsumer[] => [...consumers],
    acquire,
    release,
    stopAll,
    sendCommand,
    setPausedForReview,
    dispose: stopAll,
  }
}
