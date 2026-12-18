// Pure geometry and formatting helpers for the shared Live Viewfinder (Webcam + Shooting).

/**
 * Compute centered 9:16 vertical safe-zone rectangle in normalized [0..1] coordinates
 * inside a container of given aspect ratio (default 16:9).
 */
export function shortsSafeZoneRect(aspectWidth = 16, aspectHeight = 9) {
  const frameAspect = aspectWidth / aspectHeight
  const targetAspect = 9 / 16
  if (!Number.isFinite(frameAspect) || frameAspect <= 0) {
    return { x: 0, y: 0, width: 1, height: 1 }
  }
  if (frameAspect >= targetAspect) {
    const width = targetAspect / frameAspect
    return { x: (1 - width) / 2, y: 0, width, height: 1 }
  }
  const height = frameAspect / targetAspect
  return { x: 0, y: (1 - height) / 2, width: 1, height }
}

/**
 * Convert a click position inside a bounding box to normalized [0..1] camera coordinates.
 * When preview is horizontally mirrored, flip X back so the camera focuses on the real scene point.
 */
export function normalizeTapPoint(clientX, clientY, rect, mirrored = false) {
  if (!rect || rect.width <= 0 || rect.height <= 0) return { x: 0.5, y: 0.5 }
  const rawX = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width))
  const rawY = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height))
  return { x: mirrored ? 1 - rawX : rawX, y: rawY }
}

export function clampZoom(value) {
  if (!Number.isFinite(value)) return 1
  return Math.round(Math.max(1, Math.min(15, value)) * 10) / 10
}

export function formatRecTimer(totalSeconds) {
  const secs = Math.max(0, Math.floor(Number.isFinite(totalSeconds) ? totalSeconds : 0))
  const h = Math.floor(secs / 3600)
  const m = Math.floor((secs % 3600) / 60)
  const s = secs % 60
  const pad = n => String(n).padStart(2, '0')
  return h > 0 ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`
}

export function wrapYaw180(deg) {
  if (!Number.isFinite(deg)) return 0
  let v = ((deg + 180) % 360 + 360) % 360 - 180
  if (v === -180 && deg > 0) v = 180
  return Math.round(v * 10) / 10
}

export function shortestAngleDelta(fromDeg, toDeg) {
  if (!Number.isFinite(fromDeg) || !Number.isFinite(toDeg)) return 0
  let d = ((toDeg - fromDeg + 180) % 360 + 360) % 360 - 180
  if (d === -180 && toDeg > fromDeg) d = 180
  return d
}

/**
 * Closed-loop smooth VirtualRC stick controller for RMB drag.
 * Luna Ultra hardware measurements (OpenInstaCine):
 * - SET_ANGLE streams judder at the send rate (7..16 deg/s jitter);
 * - MOVE stick (cmd 226 action 1) has 0.05 deg/s jitter (~63 deg/s pan, ~53 deg/s tilt at full stick, ~0.23 s lag).
 * Critically damped proportional velocity + EMA stick smoothing glides cleanly to targetYaw/targetPitch.
 */
export function stepSmoothGimbalDrag(state, target, dtSec = 0.055) {
  const MAX_YAW_DPS = 63
  const MAX_PITCH_DPS = 53
  const KP = 2.4
  const DEADZONE_DEG = 0.7
  const dt = Math.max(0.01, Math.min(0.2, Number.isFinite(dtSec) ? dtSec : 0.055))

  const estYaw = Number.isFinite(state?.estYaw) ? state.estYaw : 0
  const estPitch = Number.isFinite(state?.estPitch) ? state.estPitch : 0
  const prevPan = Number.isFinite(state?.smoothPan) ? state.smoothPan : 0
  const prevTilt = Number.isFinite(state?.smoothTilt) ? state.smoothTilt : 0

  const errYaw = shortestAngleDelta(estYaw, target.yaw)
  const errPitch = target.pitch - estPitch

  const rawPan = Math.abs(errYaw) < DEADZONE_DEG ? 0 : Math.max(-1, Math.min(1, (errYaw * KP) / MAX_YAW_DPS))
  const rawTilt = Math.abs(errPitch) < DEADZONE_DEG ? 0 : Math.max(-1, Math.min(1, (errPitch * KP) / MAX_PITCH_DPS))

  const panAlpha = rawPan === 0 ? 0.7 : 0.45
  const tiltAlpha = rawTilt === 0 ? 0.7 : 0.45
  let smoothPan = prevPan + (rawPan - prevPan) * panAlpha
  let smoothTilt = prevTilt + (rawTilt - prevTilt) * tiltAlpha
  if (rawPan === 0 && Math.abs(smoothPan) < 0.03) smoothPan = 0
  if (rawTilt === 0 && Math.abs(smoothTilt) < 0.03) smoothTilt = 0

  const nextYaw = wrapYaw180(estYaw + smoothPan * MAX_YAW_DPS * dt)
  const nextPitch = Math.max(-55, Math.min(85, estPitch + smoothTilt * MAX_PITCH_DPS * dt))
  const settled = Math.abs(errYaw) < 1.0 && Math.abs(errPitch) < 1.0 && smoothPan === 0 && smoothTilt === 0

  return {
    pan: Math.round(smoothPan * 1000) / 1000,
    tilt: Math.round(smoothTilt * 1000) / 1000,
    estYaw: nextYaw,
    estPitch: Math.round(nextPitch * 10) / 10,
    smoothPan,
    smoothTilt,
    errYaw,
    errPitch,
    settled,
  }
}

/**
 * Map a normalized viewfinder drag (dxNorm, dyNorm in [-1..1]) to an absolute gimbal target angle.
 * Luna Ultra hardware convention: +yaw = clockwise from above, +pitch = up, yaw in [-180, 180], pitch in [-55, 85].
 * Uses inverted ("grab the scene") drag with hemisphere awareness:
 * - Pitch is always inverted: drag up (-dyNorm) -> pitch down (-dPitch), drag down (+dyNorm) -> pitch up (+dPitch).
 * - Front hemisphere (|yaw| <= 90 deg, facing away from screen): drag right (+dxNorm) -> -dYaw (inverted).
 * - Screen/selfie hemisphere (|yaw| > 90 deg, flipped toward screen): yaw is already reversed relative to the screen,
 *   so drag right (+dxNorm) -> +dYaw keeps the same inverted feel.
 * - Mirror preview flips horizontal sign in both hemispheres. Scaled inversely by zoom.
 */
export function computeDragGimbalTarget(startAngle, dxNorm, dyNorm, zoom = 1, mirrored = false) {
  const baseYaw = wrapYaw180(Number.isFinite(startAngle?.yaw) ? startAngle.yaw : 0)
  const basePitch = Number.isFinite(startAngle?.pitch) ? startAngle.pitch : 0
  const z = clampZoom(zoom)
  const fovH = 72 / z
  const fovV = 42 / z
  const inScreenHemisphere = Math.abs(baseYaw) > 90
  const hemisphereSign = inScreenHemisphere ? 1 : -1
  const yawSign = mirrored ? -hemisphereSign : hemisphereSign
  const dYaw = (Number.isFinite(dxNorm) ? dxNorm : 0) * fovH * yawSign
  const dPitch = (Number.isFinite(dyNorm) ? dyNorm : 0) * fovV
  const yaw = wrapYaw180(baseYaw + dYaw)
  const pitch = Math.round(Math.max(-55, Math.min(85, basePitch + dPitch)) * 10) / 10
  return {
    yaw,
    pitch,
    deltaYaw: Math.round(dYaw * 10) / 10,
    deltaPitch: Math.round(dPitch * 10) / 10,
    hemisphere: inScreenHemisphere ? 'screen' : 'front',
  }
}
