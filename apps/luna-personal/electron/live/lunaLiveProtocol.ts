// Live UCD2 protobuf encoders/decoders and NV12 FrameRing header layout.
// Donors:
// - OpenInstaCine (Apache-2.0): tools/luna_wire.py, tools/test_luna_wire.py,
//   handbook/src/content/docs/devices/luna-ultra/{controls,settings,modes}.md
// - LunaBridge (e037b70, Apache-2.0): LunaProtocol.cs, LunaGimbal.cs, FrameRing.cs
// - insta360-nas (MIT): insta360-server/insta360_messages.proto

export const LIVE_CMD = {
  START_LIVE_STREAM: 1,
  STOP_LIVE_STREAM: 2,
  TAKE_PICTURE: 3,
  START_CAPTURE: 4,
  STOP_CAPTURE: 5,
  SET_OPTIONS: 7,
  GET_OPTIONS: 8,
  SET_PHOTOGRAPHY_OPTIONS: 9,
  GET_PHOTOGRAPHY_OPTIONS: 10,
  GET_CAPTURE_STATUS: 15,
  OPEN_OLED: 49,
  STREAM_IFRAME: 105,
  WAKE_GIMBAL: 118,
  GIMBAL_CONTROL: 226,
  START_TRACKING: 237,
  CANCEL_TRACKING: 238,
  REQUEST_WAKEUP: 248,
} as const

export const GIMBAL_ACTION = {
  MOVE: 1,
  BACK_CENTER: 2,
  FLIP: 3,
  CALI: 4,
  SET_ANGLE: 5,
  GET_ANGLE: 6,
} as const

export const PHOTO_OPT = {
  SHARPNESS: 6,
  EXPOSURE_BIAS: 7,
  GAMMA_FILTER: 18,
  STILL_EXPOSURE: 20,
  VIDEO_EXPOSURE: 21,
  ISO_CEILING: 24,
  RECORD_RESOLUTION: 31,
  COLOR_MODE: 35,
  WHITE_BALANCE_KELVIN: 39,
  METERING_FACE: 46,
  ZOOM_SCALE: 53,
  HDR_SWITCH: 63,
  GIMBAL_OPTIONS: 91,
  AF_MODE: 93,
  AF_TRIGGER: 94,
  IQ_3A_MODE: 100,
  FILTER_STRENGTH: 104,
} as const

export const FRAME_RING_MAGIC = 0x3142524c // 'LBR1' (LunaBridgeVirtualCam.cpp)
export const FRAME_RING_VERSION = 1
export const FRAME_RING_HEADER_BYTES = 4096

export type GimbalModeName = 'follow' | 'pitch-lock' | 'fpv' | 'fpv-v' | 'lock'
export type GimbalSpeedName = 'slow' | 'medium' | 'fast'
export type ColorModeName = 'standard' | 'ilog' | 'dolby'
export type ColorFilterName =
  | 'standard'
  | 'leica-natural'
  | 'leica-vivid'
  | 'nc-film'
  | 'gr-f'
  | 'positive-film'
  | 'leica-chrome'
  | 'cinematic'
  | 'fresh'
export type FocusModeName = 'af-c' | 'af-s' | 'showcase'
export type ShootingModeName = 'video' | 'pure-video' | 'slow-motion' | 'photo'
export type SharpnessName = 'low' | 'medium' | 'high'
export type RecordAspectName = '16:9' | '9:16' | '2.35:1' | '1:1'

export interface TrackingBox {
  state: 'idle' | 'tracking' | 'lost'
  x: number
  y: number
  w: number
  h: number
}

export interface GimbalAngle {
  grf: number
  roll: number
  pitch: number
  yaw: number
}

export interface CaptureStatus {
  state: number
  captureTimeSec: number
  isRecording: boolean
}

export interface LiveCameraControlPatch {
  exposureMode?: 'auto' | 'manual' | 'iso-priority' | 'shutter-priority'
  ev?: number
  iso?: number
  isoCeiling?: number
  shutterDenom?: number
  wbAuto?: boolean
  wbKelvin?: number
  colorMode?: ColorModeName
  colorFilter?: ColorFilterName
  filterStrength?: number
  sharpness?: SharpnessName
  focusMode?: FocusModeName
  faceMetering?: boolean
  zoom?: number
  aspect?: RecordAspectName
  resolution?: '8k' | '4k' | '3k' | '2.7k' | '1080p'
  fps?: number
  recordResolutionEnum?: number
  gimbalMode?: GimbalModeName
  gimbalSpeed?: GimbalSpeedName
  isPhoto?: boolean
}

export interface CameraSettingsReadout {
  ev?: number
  exposureMode?: 'auto' | 'manual' | 'iso-priority' | 'shutter-priority'
  iso?: number
  isoCeiling?: number
  shutterDenom?: number
  wbAuto?: boolean
  wbKelvin?: number
  colorMode?: ColorModeName
  colorFilter?: ColorFilterName
  filterStrength?: number
  sharpness?: SharpnessName
  focusMode?: FocusModeName
  faceMetering?: boolean
  zoom?: number
  aspect?: RecordAspectName
  resolution?: '8k' | '4k' | '3k' | '2.7k' | '1080p'
  fps?: number
  gimbalMode?: GimbalModeName
  gimbalSpeed?: GimbalSpeedName
}

// Verified Luna Ultra video resolution enum values (OpenInstaCine handbook/modes.md).
export const RECORD_RESOLUTION_MAP: Record<'8k' | '4k' | '2.7k' | '1080p', Record<number, number>> = {
  '8k': { 24: 210, 25: 211, 30: 154 },
  '4k': { 24: 49, 25: 48, 30: 24, 48: 258, 50: 92, 60: 23, 100: 220, 120: 214 },
  '2.7k': { 24: 248, 25: 247, 30: 246, 48: 331, 50: 245, 60: 244, 100: 243, 120: 242 },
  '1080p': { 24: 53, 25: 52, 30: 29, 48: 260, 50: 81, 60: 40, 100: 150, 120: 28, 200: 26, 240: 27 },
}

export const RECORD_RESOLUTION_BY_ASPECT: Record<RecordAspectName, Record<string, Record<number, number>>> = {
  '16:9': RECORD_RESOLUTION_MAP,
  '9:16': {
    '4k': { 24: 126, 25: 125, 30: 124 },
    '3k': { 24: 455, 25: 454, 30: 453, 48: 452, 50: 451, 60: 450 },
    '2.7k': { 24: 445, 25: 444, 30: 443, 48: 468, 50: 442, 60: 441 },
    '1080p': { 24: 85, 25: 71, 30: 64, 48: 298, 50: 82, 60: 68 },
  },
  '2.35:1': {
    '8k': { 24: 219, 25: 212, 30: 213 },
    '4k': { 24: 440, 25: 439, 30: 438, 48: 437, 50: 436, 60: 435, 100: 434, 120: 433 },
  },
  '1:1': {
    '3k': { 24: 119, 25: 120, 30: 121, 48: 446, 50: 447, 60: 448 },
  },
}

const SHARPNESS_TO_WIRE: Record<SharpnessName, number> = { low: 0, medium: 1, high: 2 }
const WIRE_TO_SHARPNESS: Record<number, SharpnessName> = { 0: 'low', 1: 'medium', 2: 'high' }

const COLOR_MODE_TO_WIRE: Record<ColorModeName, number> = {
  standard: 1,
  ilog: 2,
  dolby: 5,
}
const WIRE_TO_COLOR_MODE: Record<number, ColorModeName> = {
  1: 'standard',
  2: 'ilog',
  5: 'dolby',
}

const COLOR_FILTER_TO_WIRE: Record<ColorFilterName, number> = {
  standard: 0,
  'leica-natural': 15,
  'leica-vivid': 16,
  'nc-film': 24,
  'gr-f': 26,
  'positive-film': 34,
  'leica-chrome': 36,
  cinematic: 37,
  fresh: 38,
}
const WIRE_TO_COLOR_FILTER: Record<number, ColorFilterName> = Object.fromEntries(
  Object.entries(COLOR_FILTER_TO_WIRE).map(([k, v]) => [v, k as ColorFilterName]),
) as Record<number, ColorFilterName>

const FOCUS_TO_WIRE: Record<FocusModeName, number> = {
  'af-s': 1,
  'af-c': 3,
  showcase: 6,
}
const WIRE_TO_FOCUS: Record<number, FocusModeName> = {
  1: 'af-s',
  3: 'af-c',
  6: 'showcase',
}

const GIMBAL_MODE_TO_WIRE: Record<GimbalModeName, number> = {
  fpv: 1,
  follow: 2,
  'pitch-lock': 3,
  'fpv-v': 4,
  lock: 5,
}
const WIRE_TO_GIMBAL_MODE: Record<number, GimbalModeName> = {
  1: 'fpv',
  2: 'follow',
  3: 'pitch-lock',
  4: 'fpv-v',
  5: 'lock',
}

const GIMBAL_SPEED_TO_WIRE: Record<GimbalSpeedName, number> = {
  slow: 1,
  medium: 2,
  fast: 3,
}
const WIRE_TO_GIMBAL_SPEED: Record<number, GimbalSpeedName> = {
  1: 'slow',
  2: 'medium',
  3: 'fast',
  4: 'fast',
}

export function resolveRecordResolutionEnum(
  resolution?: string,
  fps?: number,
  aspect: RecordAspectName = '16:9',
): number | null {
  if (!resolution || !Number.isFinite(fps)) return null
  const byAspect = RECORD_RESOLUTION_BY_ASPECT[aspect] ?? RECORD_RESOLUTION_BY_ASPECT['16:9']
  const table = byAspect[resolution]
  if (!table) return null
  return table[Math.round(fps!)] ?? null
}

export function lookupResolutionFps(
  enumVal: number,
): { aspect: RecordAspectName; resolution: '8k' | '4k' | '3k' | '2.7k' | '1080p'; fps: number } | null {
  for (const [aspect, resMap] of Object.entries(RECORD_RESOLUTION_BY_ASPECT)) {
    for (const [resolution, fpsMap] of Object.entries(resMap)) {
      for (const [fpsStr, code] of Object.entries(fpsMap)) {
        if (code === enumVal) {
          return {
            aspect: aspect as RecordAspectName,
            resolution: resolution as '8k' | '4k' | '3k' | '2.7k' | '1080p',
            fps: Number(fpsStr),
          }
        }
      }
    }
  }
  return null
}

export function encodeZigZag32(value: number): number {
  const v = Math.trunc(value)
  return ((v << 1) ^ (v >> 31)) >>> 0
}

export function decodeZigZag32(value: number): number {
  const v = value >>> 0
  return (v >>> 1) ^ -(v & 1)
}

function encodeVarint(value: number): Buffer {
  let v = BigInt.asUintN(64, BigInt(Math.trunc(value)))
  const out: number[] = []
  while (v > 0x7fn) {
    out.push(Number((v & 0x7fn) | 0x80n))
    v >>= 7n
  }
  out.push(Number(v))
  return Buffer.from(out)
}

function encodeTag(field: number, wire: number): Buffer {
  return encodeVarint((field << 3) | wire)
}

function encodeVarintField(field: number, value: number): Buffer {
  return Buffer.concat([encodeTag(field, 0), encodeVarint(value)])
}

function encodeSInt32Field(field: number, value: number): Buffer {
  return encodeVarintField(field, encodeZigZag32(value))
}

function encodeFloatField(field: number, value: number): Buffer {
  const buf = Buffer.alloc(4)
  buf.writeFloatLE(value, 0)
  return Buffer.concat([encodeTag(field, 5), buf])
}

function encodeDoubleField(field: number, value: number): Buffer {
  const buf = Buffer.alloc(8)
  buf.writeDoubleLE(value, 0)
  return Buffer.concat([encodeTag(field, 1), buf])
}

function encodeBytesField(field: number, payload: Buffer): Buffer {
  return Buffer.concat([encodeTag(field, 2), encodeVarint(payload.length), payload])
}

function encodePackedVarintsField(field: number, values: number[]): Buffer {
  return encodeBytesField(field, Buffer.concat(values.map((v) => encodeVarint(v))))
}

function readVarint(buf: Buffer, offset: number): { value: number; next: number } | null {
  let value = 0
  let shift = 0
  let pos = offset
  while (pos < buf.length && shift <= 56) {
    const b = buf[pos++]!
    value += (b & 0x7f) * 2 ** shift
    if ((b & 0x80) === 0) return { value, next: pos }
    shift += 7
  }
  return null
}

/** cmd 226 BACK_CENTER: GimbalControl{1: 2, 2: {}} (08 02 12 00, OpenInstaCine test_luna_wire.py) */
export function buildGimbalBackCenterBody(): Buffer {
  return Buffer.concat([
    encodeVarintField(1, GIMBAL_ACTION.BACK_CENTER),
    encodeBytesField(2, Buffer.alloc(0)),
  ])
}

/** cmd 226 FLIP: GimbalControl{1: 3, 2: {}} (08 03 12 00, OpenInstaCine test_luna_wire.py) */
export function buildGimbalFlipBody(): Buffer {
  return Buffer.concat([
    encodeVarintField(1, GIMBAL_ACTION.FLIP),
    encodeBytesField(2, Buffer.alloc(0)),
  ])
}

/** cmd 226 GET_ANGLE: GimbalControl{1: 6} (08 06) */
export function buildGimbalGetAngleBody(): Buffer {
  return encodeVarintField(1, GIMBAL_ACTION.GET_ANGLE)
}

/** cmd 226 SET_ANGLE: GimbalControl{1: 5, 5: Angle{1: roll, 2: pitch, 3: yaw}} */
export function buildGimbalSetAngleBody(roll: number, pitch: number, yaw: number): Buffer {
  const safe = (v: number) => (Number.isFinite(v) ? v : 0)
  const inner = Buffer.concat([
    encodeFloatField(1, safe(roll)),
    encodeFloatField(2, safe(pitch)),
    encodeFloatField(3, safe(yaw)),
  ])
  return Buffer.concat([
    encodeVarintField(1, GIMBAL_ACTION.SET_ANGLE),
    encodeBytesField(5, inner),
  ])
}

/**
 * cmd 226 MOVE: GimbalControl{1: 1, 2: VirtualRC{1: sint32 up_down, 2: sint32 left_right}}
 * Matches official Insta360 app / OpenInstaCine test_luna_wire.py:
 * - pan (+right/-left) -> left_right (field 2), tilt (+up/-down) -> up_down (field 1)
 * - range -99..99 sint32 zigzag; zero axes omitted; release sends empty VirtualRC (08 01 12 00).
 */
export function buildGimbalStickMoveBody(
  pan: number,
  tilt: number,
  speed: GimbalSpeedName = 'medium',
): Buffer {
  const clamp = (n: number) => Math.max(-1, Math.min(1, Number.isFinite(n) ? n : 0))
  const scale = speed === 'slow' ? 45 : speed === 'fast' ? 99 : 75
  const upDown = Math.max(-99, Math.min(99, Math.round(clamp(tilt) * scale)))
  const leftRight = Math.max(-99, Math.min(99, Math.round(clamp(pan) * scale)))
  const parts: Buffer[] = []
  if (upDown !== 0) parts.push(encodeSInt32Field(1, upDown))
  if (leftRight !== 0) parts.push(encodeSInt32Field(2, leftRight))
  return Buffer.concat([
    encodeVarintField(1, GIMBAL_ACTION.MOVE),
    encodeBytesField(2, Buffer.concat(parts)),
  ])
}

/** Parse GimbalControlResp{1: grf, 2: roll, 3: pitch, 4: yaw} (LunaBridge LunaGimbal.cs). */
export function parseGimbalAngleResponse(payload: Buffer): GimbalAngle | null {
  if (!payload || payload.length === 0) return null
  let grf = 0
  let roll = 0
  let pitch = 0
  let yaw = 0
  let any = false
  let pos = 0

  while (pos < payload.length) {
    const tag = readVarint(payload, pos)
    if (!tag) return null
    pos = tag.next
    const field = Math.floor(tag.value / 8)
    const wire = tag.value & 7
    if (wire === 0) {
      const val = readVarint(payload, pos)
      if (!val) return null
      pos = val.next
      if (field === 1) { grf = val.value; any = true }
    } else if (wire === 5) {
      if (pos + 4 > payload.length) return null
      const f = payload.readFloatLE(pos)
      pos += 4
      if (field === 2) { roll = f; any = true }
      else if (field === 3) { pitch = f; any = true }
      else if (field === 4) { yaw = f; any = true }
    } else if (wire === 2) {
      const len = readVarint(payload, pos)
      if (!len || pos + len.value > payload.length) return null
      pos = len.next + len.value
    } else if (wire === 1) {
      if (pos + 8 > payload.length) return null
      pos += 8
    } else {
      return null
    }
  }
  return any ? { grf, roll, pitch, yaw } : null
}

/** cmd 4 START_CAPTURE body: {1: mode} (Video/PureVideo = 1, SlowMotion = 9). */
export function buildStartCaptureBody(mode: ShootingModeName = 'video'): Buffer {
  const code = mode === 'slow-motion' ? 9 : 1
  return encodeVarintField(1, code)
}

/** cmd 5 STOP_CAPTURE body: {2: mode} (Video/PureVideo = 1, SlowMotion = 9). */
export function buildStopCaptureBody(mode: ShootingModeName = 'video'): Buffer {
  const code = mode === 'slow-motion' ? 9 : 1
  return encodeVarintField(2, code)
}

/** cmd 237 OPEN_TRACKING_WITH_RECT: {1: timestampMs, 2: float x, 3: float y, 4: float w, 5: float h}. */
export function buildStartTrackingBody(x: number, y: number, w: number, h: number, timestampMs = Date.now()): Buffer {
  const clamp01 = (v: number) => Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0))
  const rw = Math.max(0.05, Math.min(1, Number.isFinite(w) ? w : 0.25))
  const rh = Math.max(0.05, Math.min(1, Number.isFinite(h) ? h : 0.25))
  const rx = clamp01(Math.min(x, 1 - rw))
  const ry = clamp01(Math.min(y, 1 - rh))
  return Buffer.concat([
    encodeVarintField(1, Math.max(0, Math.trunc(timestampMs) & 0x7fffffff)),
    encodeFloatField(2, rx),
    encodeFloatField(3, ry),
    encodeFloatField(4, rw),
    encodeFloatField(5, rh),
  ])
}

/** Parse Deep Track media subtype 0x85: {1: ms, 2: state (2=tracking, 3=lost, 5=idle), 4: {1:x, 2:y, 3:w, 4:h}}. */
export function parseTrackingFrame(payload: Buffer): TrackingBox | null {
  if (!payload || payload.length === 0) return null
  let stateCode = 5
  let boxBuf: Buffer | null = null
  let pos = 0
  while (pos < payload.length) {
    const tag = readVarint(payload, pos)
    if (!tag) break
    pos = tag.next
    const field = Math.floor(tag.value / 8)
    const wire = tag.value & 7
    if (wire === 0) {
      const v = readVarint(payload, pos)
      if (!v) break
      pos = v.next
      if (field === 2) stateCode = v.value
    } else if (wire === 2) {
      const len = readVarint(payload, pos)
      if (!len || len.next + len.value > payload.length) break
      if (field === 4) boxBuf = payload.subarray(len.next, len.next + len.value)
      pos = len.next + len.value
    } else if (wire === 1) {
      pos += 8
    } else if (wire === 5) {
      pos += 4
    } else {
      break
    }
  }
  let x = 0, y = 0, w = 0, h = 0
  if (boxBuf) {
    let bpos = 0
    while (bpos < boxBuf.length) {
      const tag = readVarint(boxBuf, bpos)
      if (!tag) break
      bpos = tag.next
      const field = Math.floor(tag.value / 8)
      const wire = tag.value & 7
      if (wire === 5 && bpos + 4 <= boxBuf.length) {
        const fl = boxBuf.readFloatLE(bpos)
        bpos += 4
        if (field === 1) x = fl
        else if (field === 2) y = fl
        else if (field === 3) w = fl
        else if (field === 4) h = fl
      } else if (wire === 0) {
        const v = readVarint(boxBuf, bpos)
        if (!v) break
        bpos = v.next
      } else if (wire === 2) {
        const len = readVarint(boxBuf, bpos)
        if (!len) break
        bpos = len.next + len.value
      } else if (wire === 1) {
        bpos += 8
      } else {
        break
      }
    }
  }
  const state: TrackingBox['state'] = stateCode === 2 ? 'tracking' : stateCode === 3 ? 'lost' : 'idle'
  return { state, x, y, w, h }
}

/** cmd 7 SET_OPTIONS clock sync: options [12, 13] -> {12: unixSec, 13: tzSecondsEastOfGmt}. */
export function buildSyncClockBody(nowMs = Date.now()): Buffer {
  const unixSec = Math.floor(nowMs / 1000)
  const tzEastSec = -new Date(nowMs).getTimezoneOffset() * 60
  const nested = Buffer.concat([
    encodeVarintField(12, unixSec),
    encodeVarintField(13, tzEastSec),
  ])
  return Buffer.concat([
    encodePackedVarintsField(1, [12, 13]),
    encodeBytesField(2, nested),
  ])
}

export function buildCaptureStatusRequest(): Buffer {
  return Buffer.alloc(0)
}

/**
 * Parse GetCurrentCaptureStatusResp{1: CameraCaptureStatus{1: state, 2: capture_time}}
 * (also accepts bare CameraCaptureStatus{1: state, 2: capture_time}).
 * State != 0 means active capture.
 */
export function parseCaptureStatusResponse(payload: Buffer): CaptureStatus {
  const parseInner = (buf: Buffer): CaptureStatus => {
    let state = 0
    let captureTimeSec = 0
    let pos = 0
    while (pos < buf.length) {
      const tag = readVarint(buf, pos)
      if (!tag) break
      pos = tag.next
      const field = Math.floor(tag.value / 8)
      const wire = tag.value & 7
      if (wire === 0) {
        const val = readVarint(buf, pos)
        if (!val) break
        pos = val.next
        if (field === 1) state = val.value
        else if (field === 2) captureTimeSec = val.value
      } else if (wire === 2) {
        const len = readVarint(buf, pos)
        if (!len) break
        pos = len.next + len.value
      } else if (wire === 1) {
        pos += 8
      } else if (wire === 5) {
        pos += 4
      } else {
        break
      }
    }
    return { state, captureTimeSec, isRecording: state !== 0 }
  }

  let pos = 0
  while (pos < payload.length) {
    const tag = readVarint(payload, pos)
    if (!tag) break
    pos = tag.next
    const field = Math.floor(tag.value / 8)
    const wire = tag.value & 7
    if (field === 1 && wire === 2) {
      const len = readVarint(payload, pos)
      if (!len || len.next + len.value > payload.length) break
      return parseInner(payload.subarray(len.next, len.next + len.value))
    } else if (wire === 0) {
      const val = readVarint(payload, pos)
      if (!val) break
      pos = val.next
    } else if (wire === 2) {
      const len = readVarint(payload, pos)
      if (!len) break
      pos = len.next + len.value
    } else if (wire === 1) {
      pos += 8
    } else if (wire === 5) {
      pos += 4
    } else {
      break
    }
  }
  return parseInner(payload)
}

/**
 * Wrap PhotographyOptions into SetPhotographyOptions (cmd 9):
 * field 1 = packed option_types, field 2 = nested PhotographyOptions, field 3 = function_mode (7=video).
 * Matches OpenInstaCine tools/luna_wire.py:photography_set and insta360_messages.proto:7418.
 */
export function wrapSetPhotographyOptions(types: number[], nested: Buffer, functionMode = 7): Buffer {
  const uniqueTypes = [...new Set(types)].filter((t) => t > 0)
  return Buffer.concat([
    encodePackedVarintsField(1, uniqueTypes),
    encodeBytesField(2, nested),
    encodeVarintField(3, functionMode),
  ])
}

/** Parse SetPhotographyOptionsResp{1: repeated success_types} (packed or unpacked). */
export function parseSetPhotographyOptionsResp(payload: Buffer): number[] {
  const out: number[] = []
  if (!payload || payload.length === 0) return out
  let pos = 0
  while (pos < payload.length) {
    const tag = readVarint(payload, pos)
    if (!tag) break
    pos = tag.next
    const field = Math.floor(tag.value / 8)
    const wire = tag.value & 7
    if (field === 1 && wire === 0) {
      const v = readVarint(payload, pos)
      if (!v) break
      pos = v.next
      out.push(v.value)
    } else if (field === 1 && wire === 2) {
      const len = readVarint(payload, pos)
      if (!len) break
      let sub = len.next
      const end = Math.min(payload.length, sub + len.value)
      while (sub < end) {
        const v = readVarint(payload, sub)
        if (!v) break
        sub = v.next
        out.push(v.value)
      }
      pos = end
    } else if (wire === 0) {
      const v = readVarint(payload, pos)
      if (!v) break
      pos = v.next
    } else if (wire === 2) {
      const len = readVarint(payload, pos)
      if (!len) break
      pos = len.next + len.value
    } else if (wire === 1) {
      pos += 8
    } else if (wire === 5) {
      pos += 4
    } else {
      break
    }
  }
  return out
}

/** Build SetPhotographyOptions (cmd 9) body matching verified Luna Ultra wire schemas. */
export function buildPhotographyOptionsBody(patch: LiveCameraControlPatch, functionMode = 7): Buffer {
  const optionTypes: number[] = []
  const fields: Buffer[] = []

  // Exposure: option 21 (VIDEO_EXPOSURE_OPTIONS) + 100 (IQ_3A_MODE=2), and option 20 in photo mode.
  // Caution (OpenInstaCine settings.md): never include option 24 sentinel with Manual+ISO.
  if (patch.exposureMode !== undefined || patch.iso !== undefined || patch.shutterDenom !== undefined) {
    const hasIso = patch.iso !== undefined && Number.isFinite(patch.iso) && patch.iso > 0
    const hasShutter = patch.shutterDenom !== undefined && Number.isFinite(patch.shutterDenom) && patch.shutterDenom > 0
    let program = 0
    if (patch.exposureMode === 'auto') {
      program = 0
    } else if (patch.exposureMode === 'iso-priority') {
      program = 1
    } else if (patch.exposureMode === 'shutter-priority') {
      program = 2
    } else if (patch.exposureMode === 'manual') {
      program = 3
    } else if (hasIso && hasShutter) {
      program = 3
    } else if (hasIso) {
      program = 1
    } else if (hasShutter) {
      program = 2
    }

    const expParts: Buffer[] = []
    if (program !== 0) expParts.push(encodeVarintField(1, program))
    if (program !== 0 && hasIso) expParts.push(encodeVarintField(2, Math.round(patch.iso!)))
    if (program !== 0 && hasShutter) expParts.push(encodeDoubleField(3, 1 / patch.shutterDenom!))
    const expBuf = Buffer.concat(expParts)

    if (patch.isPhoto) {
      optionTypes.push(PHOTO_OPT.STILL_EXPOSURE)
      fields.push(encodeBytesField(PHOTO_OPT.STILL_EXPOSURE, expBuf))
    }
    optionTypes.push(PHOTO_OPT.VIDEO_EXPOSURE, PHOTO_OPT.IQ_3A_MODE)
    fields.push(encodeBytesField(PHOTO_OPT.VIDEO_EXPOSURE, expBuf))
    fields.push(encodeVarintField(PHOTO_OPT.IQ_3A_MODE, 2))
  }

  // EV bias: option 7, sint32 tenths of a stop (+0.3 -> 3 -> zigzag 6; -0.7 -> -7 -> zigzag 13).
  if (patch.ev !== undefined && Number.isFinite(patch.ev)) {
    const clamped = Math.max(-2, Math.min(2, patch.ev))
    const tenths = Math.round(clamped * 10)
    optionTypes.push(PHOTO_OPT.EXPOSURE_BIAS)
    fields.push(encodeSInt32Field(PHOTO_OPT.EXPOSURE_BIAS, tenths))
  }

  // White balance Kelvin: option 39 (0 = Auto, 2000..10000 K). Camera applies ~3.5-3.9 s after SET.
  if (patch.wbAuto !== undefined || patch.wbKelvin !== undefined) {
    optionTypes.push(PHOTO_OPT.WHITE_BALANCE_KELVIN)
    if (patch.wbAuto === true) {
      fields.push(encodeVarintField(PHOTO_OPT.WHITE_BALANCE_KELVIN, 0))
    } else if (patch.wbKelvin !== undefined && Number.isFinite(patch.wbKelvin)) {
      const k = Math.max(2000, Math.min(10000, Math.round(patch.wbKelvin)))
      fields.push(encodeVarintField(PHOTO_OPT.WHITE_BALANCE_KELVIN, k))
    }
  }

  // Color mode: option 35 (1 Standard, 2 I-Log, 5 Dolby Vision).
  if (patch.colorMode !== undefined) {
    const code = COLOR_MODE_TO_WIRE[patch.colorMode]
    if (code !== undefined) {
      optionTypes.push(PHOTO_OPT.COLOR_MODE)
      fields.push(encodeVarintField(PHOTO_OPT.COLOR_MODE, code))
    }
  }

  // Color filter / look: option 18 (gamma_mode).
  if (patch.colorFilter !== undefined) {
    const code = COLOR_FILTER_TO_WIRE[patch.colorFilter]
    if (code !== undefined) {
      optionTypes.push(PHOTO_OPT.GAMMA_FILTER)
      fields.push(encodeVarintField(PHOTO_OPT.GAMMA_FILTER, code))
    }
  }

  // AF mode: option 93 (1 AF-S, 3 AF-C, 6 Product Showcase).
  if (patch.focusMode !== undefined) {
    const code = FOCUS_TO_WIRE[patch.focusMode]
    if (code !== undefined) {
      optionTypes.push(PHOTO_OPT.AF_MODE)
      fields.push(encodeVarintField(PHOTO_OPT.AF_MODE, code))
    }
  }

  // Metering: option 46 (0 Matrix, 1 Face Priority).
  if (patch.faceMetering !== undefined) {
    optionTypes.push(PHOTO_OPT.METERING_FACE)
    fields.push(encodeVarintField(PHOTO_OPT.METERING_FACE, patch.faceMetering ? 1 : 0))
  }

  // Zoom: option 53 (double, range 1.0..15.0).
  if (patch.zoom !== undefined && Number.isFinite(patch.zoom)) {
    const z = Math.max(1, Math.min(15, patch.zoom))
    optionTypes.push(PHOTO_OPT.ZOOM_SCALE)
    fields.push(encodeDoubleField(PHOTO_OPT.ZOOM_SCALE, z))
  }

  // Record resolution & fps: option 31 + 63 (OpenInstaCine modes.md:52).
  const resEnum =
    patch.recordResolutionEnum ?? resolveRecordResolutionEnum(patch.resolution, patch.fps, patch.aspect ?? '16:9')
  if (resEnum !== null) {
    optionTypes.push(PHOTO_OPT.RECORD_RESOLUTION, PHOTO_OPT.HDR_SWITCH)
    fields.push(encodeVarintField(PHOTO_OPT.RECORD_RESOLUTION, resEnum))
  }

  // Sharpness: option 6 (0 Low, 1 Medium, 2 High).
  if (patch.sharpness !== undefined) {
    const code = SHARPNESS_TO_WIRE[patch.sharpness]
    if (code !== undefined) {
      optionTypes.push(PHOTO_OPT.SHARPNESS)
      fields.push(encodeVarintField(PHOTO_OPT.SHARPNESS, code))
    }
  }

  // Auto ISO ceiling: option 24 (0=Auto, 400, 800, 1600, 3200, 6400).
  // Never sent together with manual, iso-priority, or fixed ISO to avoid firmware sentinel conflict.
  if (
    patch.isoCeiling !== undefined
    && Number.isFinite(patch.isoCeiling)
    && patch.exposureMode !== 'manual'
    && patch.exposureMode !== 'iso-priority'
    && !(patch.iso !== undefined && Number.isFinite(patch.iso) && patch.iso > 0)
  ) {
    const ceil = Math.max(0, Math.min(12800, Math.round(patch.isoCeiling)))
    optionTypes.push(PHOTO_OPT.ISO_CEILING)
    fields.push(encodeVarintField(PHOTO_OPT.ISO_CEILING, ceil))
  }

  // Filter strength: option 104 (0..3 on v1.2.7).
  if (patch.filterStrength !== undefined && Number.isFinite(patch.filterStrength)) {
    const str = Math.max(0, Math.min(3, Math.round(patch.filterStrength)))
    optionTypes.push(PHOTO_OPT.FILTER_STRENGTH)
    fields.push(encodeVarintField(PHOTO_OPT.FILTER_STRENGTH, str))
  }

  // Gimbal mode & speed: option 91 (GimbalOptions{1: rc_speed, 2: follow_speed, 4: gimbal_mode}).
  if (patch.gimbalMode !== undefined || patch.gimbalSpeed !== undefined) {
    const gParts: Buffer[] = []
    if (patch.gimbalSpeed !== undefined) {
      const s = GIMBAL_SPEED_TO_WIRE[patch.gimbalSpeed]
      gParts.push(encodeVarintField(1, s))
      gParts.push(encodeVarintField(2, s))
    }
    if (patch.gimbalMode !== undefined) {
      const m = GIMBAL_MODE_TO_WIRE[patch.gimbalMode]
      gParts.push(encodeVarintField(4, m))
    }
    if (gParts.length > 0) {
      optionTypes.push(PHOTO_OPT.GIMBAL_OPTIONS)
      fields.push(encodeBytesField(PHOTO_OPT.GIMBAL_OPTIONS, Buffer.concat(gParts)))
    }
  }

  return wrapSetPhotographyOptions(optionTypes, Buffer.concat(fields), functionMode)
}

/**
 * Tap-to-focus: SetPhotographyOptions (cmd 9) type 94 (AF_TRIGGER_PARAMS).
 * Nested {1: 1 (START), 2: float roi_x, 3: float roi_y, 4: float roi_w, 5: float roi_h}.
 * Official Luna Ultra upright box is 0.1545 x 0.2727 (OpenInstaCine settings.md:86).
 */
export function buildTapFocusBody(x: number, y: number, functionMode = 7): Buffer {
  const nx = Math.max(0, Math.min(1, Number.isFinite(x) ? x : 0.5))
  const ny = Math.max(0, Math.min(1, Number.isFinite(y) ? y : 0.5))
  const afTrigger = Buffer.concat([
    encodeVarintField(1, 1), // AF_TRIGGER_START
    encodeFloatField(2, nx),
    encodeFloatField(3, ny),
    encodeFloatField(4, 0.1545),
    encodeFloatField(5, 0.2727),
  ])
  return wrapSetPhotographyOptions(
    [PHOTO_OPT.AF_TRIGGER],
    encodeBytesField(PHOTO_OPT.AF_TRIGGER, afTrigger),
    functionMode,
  )
}

/**
 * Shooting mode switch via cmd 7 (SET_OPTIONS):
 * Video-family uses option 41 (VIDEO_SUB_MODE: 0 Video, 9 Slow Motion, 11 PureVideo);
 * Photo-family uses option 40 (PHOTO_SUB_MODE: 0 Photo).
 */
export function buildShootingModeBody(mode: ShootingModeName): Buffer {
  if (mode === 'photo') {
    return Buffer.concat([
      encodePackedVarintsField(1, [40]),
      encodeBytesField(2, encodeVarintField(40, 0)),
    ])
  }
  const sub = mode === 'pure-video' ? 11 : mode === 'slow-motion' ? 9 : 0
  const val = sub === 0 ? Buffer.alloc(0) : encodeVarintField(41, sub)
  return Buffer.concat([
    encodePackedVarintsField(1, [41]),
    encodeBytesField(2, val),
  ])
}

/**
 * GET_PHOTOGRAPHY_OPTIONS (cmd 10) for syncing UI state on connect.
 * Deliberately omits option 13 (WB preset), which clobbers option 39 (kelvin) on Luna Ultra.
 */
export function buildGetPhotographyOptionsBody(
  types: number[] = [
    PHOTO_OPT.SHARPNESS,
    PHOTO_OPT.EXPOSURE_BIAS,
    PHOTO_OPT.GAMMA_FILTER,
    PHOTO_OPT.VIDEO_EXPOSURE,
    PHOTO_OPT.ISO_CEILING,
    PHOTO_OPT.RECORD_RESOLUTION,
    PHOTO_OPT.COLOR_MODE,
    PHOTO_OPT.WHITE_BALANCE_KELVIN,
    PHOTO_OPT.METERING_FACE,
    PHOTO_OPT.ZOOM_SCALE,
    PHOTO_OPT.GIMBAL_OPTIONS,
    PHOTO_OPT.AF_MODE,
    PHOTO_OPT.FILTER_STRENGTH,
  ],
  functionMode = 7,
): Buffer {
  return Buffer.concat([
    ...types.map((t) => encodeVarintField(1, t)),
    encodeVarintField(2, functionMode),
  ])
}

function parseExposureOptions(buf: Buffer): { mode: CameraSettingsReadout['exposureMode']; iso?: number; shutterDenom?: number } {
  let program = 0
  let iso = 0
  let shutterSec = 0
  let pos = 0
  while (pos < buf.length) {
    const tag = readVarint(buf, pos)
    if (!tag) break
    pos = tag.next
    const field = Math.floor(tag.value / 8)
    const wire = tag.value & 7
    if (wire === 0) {
      const v = readVarint(buf, pos)
      if (!v) break
      pos = v.next
      if (field === 1) program = v.value
      else if (field === 2) iso = v.value
    } else if (wire === 1) {
      if (pos + 8 > buf.length) break
      const d = buf.readDoubleLE(pos)
      pos += 8
      if (field === 3) shutterSec = d
    } else if (wire === 2) {
      const len = readVarint(buf, pos)
      if (!len) break
      pos = len.next + len.value
    } else if (wire === 5) {
      pos += 4
    } else {
      break
    }
  }
  const mode: CameraSettingsReadout['exposureMode'] =
    program === 3 ? 'manual' : program === 1 ? 'iso-priority' : program === 2 ? 'shutter-priority' : 'auto'
  const out: { mode: CameraSettingsReadout['exposureMode']; iso?: number; shutterDenom?: number } = { mode }
  if (iso > 0) out.iso = iso
  if (shutterSec > 0 && Number.isFinite(shutterSec)) out.shutterDenom = Math.round(1 / shutterSec)
  return out
}

function parseGimbalOptions(buf: Buffer): { gimbalMode?: GimbalModeName; gimbalSpeed?: GimbalSpeedName } {
  const out: { gimbalMode?: GimbalModeName; gimbalSpeed?: GimbalSpeedName } = {}
  let pos = 0
  while (pos < buf.length) {
    const tag = readVarint(buf, pos)
    if (!tag) break
    pos = tag.next
    const field = Math.floor(tag.value / 8)
    const wire = tag.value & 7
    if (wire === 0) {
      const v = readVarint(buf, pos)
      if (!v) break
      pos = v.next
      if (field === 2 && WIRE_TO_GIMBAL_SPEED[v.value]) out.gimbalSpeed = WIRE_TO_GIMBAL_SPEED[v.value]
      else if (field === 4 && WIRE_TO_GIMBAL_MODE[v.value]) out.gimbalMode = WIRE_TO_GIMBAL_MODE[v.value]
    } else if (wire === 2) {
      const len = readVarint(buf, pos)
      if (!len) break
      pos = len.next + len.value
    } else if (wire === 1) {
      pos += 8
    } else if (wire === 5) {
      pos += 4
    } else {
      break
    }
  }
  return out
}

/** Parse GetPhotographyOptionsResp{1: types, 2: PhotographyOptions, 3: function_mode}. */
export function parsePhotographyOptionsResponse(payload: Buffer): CameraSettingsReadout {
  const out: CameraSettingsReadout = {}
  if (!payload || payload.length === 0) return out
  let nested: Buffer | null = null
  let pos = 0
  while (pos < payload.length) {
    const tag = readVarint(payload, pos)
    if (!tag) break
    pos = tag.next
    const field = Math.floor(tag.value / 8)
    const wire = tag.value & 7
    if (wire === 2) {
      const len = readVarint(payload, pos)
      if (!len || len.next + len.value > payload.length) break
      if (field === 2) nested = payload.subarray(len.next, len.next + len.value)
      pos = len.next + len.value
    } else if (wire === 0) {
      const v = readVarint(payload, pos)
      if (!v) break
      pos = v.next
    } else if (wire === 1) {
      pos += 8
    } else if (wire === 5) {
      pos += 4
    } else {
      break
    }
  }
  if (!nested) return out

  pos = 0
  while (pos < nested.length) {
    const tag = readVarint(nested, pos)
    if (!tag) break
    pos = tag.next
    const field = Math.floor(tag.value / 8)
    const wire = tag.value & 7
    if (wire === 0) {
      const v = readVarint(nested, pos)
      if (!v) break
      pos = v.next
      if (field === PHOTO_OPT.SHARPNESS && WIRE_TO_SHARPNESS[v.value]) out.sharpness = WIRE_TO_SHARPNESS[v.value]
      else if (field === PHOTO_OPT.EXPOSURE_BIAS) out.ev = decodeZigZag32(v.value) / 10
      else if (field === PHOTO_OPT.ISO_CEILING && v.value <= 12800) out.isoCeiling = v.value
      else if (field === PHOTO_OPT.GAMMA_FILTER && WIRE_TO_COLOR_FILTER[v.value]) out.colorFilter = WIRE_TO_COLOR_FILTER[v.value]
      else if (field === PHOTO_OPT.FILTER_STRENGTH && v.value <= 100) out.filterStrength = v.value
      else if (field === PHOTO_OPT.RECORD_RESOLUTION) {
        const mapped = lookupResolutionFps(v.value)
        if (mapped) { out.aspect = mapped.aspect; out.resolution = mapped.resolution; out.fps = mapped.fps }
      } else if (field === PHOTO_OPT.COLOR_MODE && WIRE_TO_COLOR_MODE[v.value]) out.colorMode = WIRE_TO_COLOR_MODE[v.value]
      else if (field === PHOTO_OPT.WHITE_BALANCE_KELVIN) {
        out.wbAuto = v.value === 0
        if (v.value > 0) out.wbKelvin = v.value
      } else if (field === PHOTO_OPT.METERING_FACE) out.faceMetering = v.value !== 0
      else if (field === PHOTO_OPT.AF_MODE && WIRE_TO_FOCUS[v.value]) out.focusMode = WIRE_TO_FOCUS[v.value]
    } else if (wire === 1) {
      if (pos + 8 > nested.length) break
      const d = nested.readDoubleLE(pos)
      pos += 8
      if (field === PHOTO_OPT.ZOOM_SCALE && d >= 1 && d <= 15) out.zoom = Math.round(d * 10) / 10
    } else if (wire === 2) {
      const len = readVarint(nested, pos)
      if (!len || len.next + len.value > nested.length) break
      const sub = nested.subarray(len.next, len.next + len.value)
      pos = len.next + len.value
      if (field === PHOTO_OPT.VIDEO_EXPOSURE) {
        const exp = parseExposureOptions(sub)
        out.exposureMode = exp.mode
        if (exp.iso) out.iso = exp.iso
        if (exp.shutterDenom) out.shutterDenom = exp.shutterDenom
      } else if (field === PHOTO_OPT.GIMBAL_OPTIONS) {
        const g = parseGimbalOptions(sub)
        if (g.gimbalMode) out.gimbalMode = g.gimbalMode
        if (g.gimbalSpeed) out.gimbalSpeed = g.gimbalSpeed
      }
    } else if (wire === 5) {
      pos += 4
    } else {
      break
    }
  }
  return out
}

/**
 * Build the 4096-byte NV12 FrameRing header matching LunaBridgeVirtualCam.cpp
 * (magic 'LBR1', formatVersion 1, little-endian offsets 0..48).
 */
export function buildFrameRingHeader(
  width: number,
  height: number,
  slots: number,
  writeSeq: bigint,
  timestampMs: bigint,
  frameIndex: bigint,
): Buffer {
  const header = Buffer.alloc(FRAME_RING_HEADER_BYTES)
  const stride = width
  const frameBytes = Math.trunc((stride * height * 3) / 2)
  header.writeInt32LE(FRAME_RING_MAGIC, 0)
  header.writeInt32LE(FRAME_RING_VERSION, 4)
  header.writeInt32LE(width, 8)
  header.writeInt32LE(height, 12)
  header.writeInt32LE(stride, 16)
  header.writeInt32LE(frameBytes, 20)
  header.writeInt32LE(slots, 24)
  header.writeInt32LE(0, 28)
  header.writeBigInt64LE(writeSeq, 32)
  header.writeBigInt64LE(timestampMs, 40)
  header.writeBigInt64LE(frameIndex, 48)
  return header
}
