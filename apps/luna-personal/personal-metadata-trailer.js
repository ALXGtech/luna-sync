// Wire field definitions: AdrianEddy/telemetry-parser@7ab3b3d, src/insta360/extra_info.rs
// (MIT OR Apache-2.0). Pure Uint8Array/DataView implementation shared by main & renderer.
const MAGIC = '8db42d694ccc418790edff439fe026bf';
const modes = [
  'Video', 'Bullet Time', 'Video timelapse', 'Photo', 'HDR photo', 'Interval photo',
  'HDR video', 'Burst photo', 'Static timelapse', 'TimeShift', 'Night AEB',
  'Super Normal video', 'Loop recording', 'Photo Starlapse', 'Panorama', 'FPV', 'Movie', 'Slow motion',
];
const colorProfiles = ['Unknown', 'Standard', 'I-Log', 'Dolby'];
const utf8 = new TextDecoder('utf-8', { fatal: true });

function toBytes(input) {
  if (input instanceof Uint8Array) return input;
  return new Uint8Array(input);
}

function viewOf(bytes) {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function asciiAt(bytes, start, end) {
  let out = '';
  for (let i = start; i < end; i++) out += String.fromCharCode(bytes[i]);
  return out;
}

export function formatShutterSeconds(sec) {
  if (!Number.isFinite(sec) || sec <= 0) return null;
  if (sec < 0.5) return `1/${Math.max(1, Math.round(1 / sec))} s`;
  return `${Number(sec.toFixed(2))} s`;
}

export function formatTrailerShutter(raw) {
  if (!Number.isFinite(raw)) return null;
  if (raw === 0) return 'Auto';
  if (raw < 0) {
    const denom = Math.round(-raw / 1000);
    return denom > 0 ? `1/${denom} s` : null;
  }
  return formatShutterSeconds(raw);
}

function formatDurationMs(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return null;
  const total = Math.round(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}

function formatCaptureDate(utcMs, tzOffsetSec) {
  if (!Number.isFinite(utcMs) || utcMs <= 0) return null;
  const off = Number.isFinite(tzOffsetSec) && Math.abs(tzOffsetSec) <= 50400 ? tzOffsetSec : 0;
  const d = new Date(utcMs + off * 1000);
  if (Number.isNaN(d.getTime())) return null;
  const pad = n => String(n).padStart(2, '0');
  const base = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
  if (!Number.isFinite(tzOffsetSec)) return base + ' UTC';
  const sign = off >= 0 ? '+' : '-';
  const abs = Math.abs(off);
  return `${base} (UTC${sign}${pad(Math.floor(abs / 3600))}:${pad(Math.floor((abs % 3600) / 60))})`;
}

export function parseTrailerIndex(tailInput, fileBytes) {
  const tail = toBytes(tailInput);
  if (tail.length < 78 || asciiAt(tail, tail.length - 32, tail.length) !== MAGIC) return null;
  const dv = viewOf(tail);
  const totalSize = dv.getUint32(tail.length - 40, true);
  if (totalSize < 78 || totalSize > fileBytes) return null;
  const trailerStart = fileBytes - totalSize;
  const end = tail.length - 72;
  const desc = end - 6;
  const records = new Map();
  // Insta360 v3 trailers end with Record 0: 10-byte index entries [id(1), fmt(1), size(4), offset(4)].
  if (desc >= 0 && tail[desc] === 0 && tail[desc + 1] === 0) {
    const idxSize = dv.getUint32(desc + 2, true);
    const idxStart = desc - idxSize;
    if (idxStart >= 0 && idxSize > 0 && idxSize % 10 === 0) {
      for (let off = idxStart; off + 10 <= desc; off += 10) {
        const id = tail[off];
        const fmt = tail[off + 1];
        const size = dv.getUint32(off + 2, true);
        const offset = dv.getUint32(off + 6, true);
        if (id > 0 && size > 0 && offset + size <= totalSize) {
          records.set(id, { id, fmt, size, offset, fileOffset: trailerStart + offset });
        }
      }
      if (records.size > 0) return { totalSize, trailerStart, indexed: true, records };
    }
  }
  return { totalSize, trailerStart, indexed: false, records };
}

export function parseExposureTrack(input) {
  const buf = toBytes(input);
  const stride = 18;
  const count = Math.floor(buf.length / stride);
  if (count <= 0) return null;
  const dv = viewOf(buf);
  let minSec = Infinity, maxSec = 0, valid = 0;
  for (let i = 0; i < count; i++) {
    const sec = dv.getFloat64(i * stride + 8, true);
    if (Number.isFinite(sec) && sec > 1e-6 && sec < 60) {
      if (sec < minSec) minSec = sec;
      if (sec > maxSec) maxSec = sec;
      valid++;
    }
  }
  if (!valid) return null;
  const slow = formatShutterSeconds(maxSec);
  const fast = formatShutterSeconds(minSec);
  if (!slow || !fast) return null;
  const formatted = slow === fast ? slow : `${slow} - ${fast}`;
  return { count: valid, minSec, maxSec, formatted };
}

const labels = {
  '0/1/2': 'SerialNumber',
  '0/2/2': 'Model',
  '0/3/2': 'FirmwareVersion',
  '0/22/2': 'GammaMode',
  '13/1/2': 'Filter',
  '13/9/2': 'LUTFilter',
  '26/1/0': 'CameraMode',
  '212/7/2': 'LUT',
  '212/8/0': 'ColorProfile',
  '212/9/0': 'LUTLevel',
};

export function decodeRecord1(dataInput, exposureTrack = null) {
  const data = toBytes(dataInput);
  const entries = [];
  let budget = 10000;
  const raw = {
    width: null, height: null, fps: null, durationSec: null, durationMs: null,
    frames: null, utcMs: null, tzOffset: null, fileSize: null,
    ev: null, wb: null, iso: null, shutter: null, hasShutter: false, hasIso: false,
  };

  function message(buf, parent) {
    const dv = viewOf(buf);
    let pos = 0;
    function integer() {
      let value = 0;
      for (let i = 0; i < 10 && pos < buf.length; i++) {
        const b = buf[pos++];
        value += (b & 127) * 2 ** (7 * i);
        if (!(b & 128)) return value;
      }
      throw Error('Invalid integer');
    }
    while (pos < buf.length) {
      if (--budget < 0) throw Error('Too many fields');
      const tag = integer(), field = Math.floor(tag / 8), wire = tag % 8;
      const n = wire === 0 ? integer() : 0;
      const length = wire === 2 ? integer() : wire === 1 ? 8 : wire === 5 ? 4 : 0;
      if (!field || ![0, 1, 2, 5].includes(wire) || length > buf.length - pos) throw Error('Invalid field');
      const bytes = buf.subarray(pos, pos + length);
      pos += length;
      if (!parent && wire === 2 && [13, 19, 26, 44, 109, 212].includes(field)) {
        message(bytes, field);
        continue;
      }
      const key = `${parent}/${field}/${wire}`;
      if (key === '19/1/0' && raw.width == null) raw.width = n;
      else if (key === '19/2/0' && raw.height == null) raw.height = n;
      else if (key === '44/1/0' && raw.width == null) raw.width = n;
      else if (key === '44/2/0' && raw.height == null) raw.height = n;
      else if (key === '0/20/0') raw.fps = n;
      else if (key === '0/10/0') raw.durationSec = n;
      else if (key === '0/93/0') raw.durationMs = n;
      else if (key === '0/40/0') raw.frames = n;
      else if (key === '0/36/0') raw.utcMs = n;
      else if (key === '0/117/0') raw.tzOffset = n;
      else if (key === '0/9/0') raw.fileSize = n;
      else if (key === '109/1/5') raw.ev = dv.getFloat32(pos - 4, true);
      else if (key === '109/2/0') raw.wb = n;
      else if (key === '109/3/0') { raw.iso = n; raw.hasIso = true; }
      else if (key === '109/4/5') { raw.shutter = dv.getFloat32(pos - 4, true); raw.hasShutter = true; }
      else {
        const label = labels[key];
        if (!label || (wire === 2 && length > 1024)) continue;
        let value = wire === 2 ? utf8.decode(bytes) : wire === 5 ? dv.getFloat32(pos - 4, true) : n;
        if (key === '26/1/0') value = modes[n] ?? `Code ${n}`;
        if (key === '212/8/0') value = colorProfiles[n] ?? `Code ${n}`;
        if (typeof value === 'number' && !Number.isFinite(value)) continue;
        if (String(value).trim()) entries.push({ key: label, value: String(value) });
      }
    }
  }

  message(data, 0);

  if (raw.width > 0 && raw.height > 0) entries.push({ key: 'Resolution', value: `${raw.width} x ${raw.height}` });
  if (raw.fps > 0) {
    const exact = raw.frames > 0 && raw.durationMs > 0 ? Number((raw.frames / (raw.durationMs / 1000)).toFixed(2)) : null;
    const fpsText = exact && Math.abs(exact - raw.fps) < 1 ? `${exact} fps` : `${raw.fps} fps`;
    entries.push({ key: 'FrameRate', value: fpsText });
  }
  const dur = formatDurationMs(raw.durationMs ?? (raw.durationSec ? raw.durationSec * 1000 : null));
  if (dur) entries.push({ key: 'Duration', value: dur });
  if (raw.frames > 0) entries.push({ key: 'FrameCount', value: String(raw.frames) });
  const captured = formatCaptureDate(raw.utcMs, raw.tzOffset);
  if (captured) entries.push({ key: 'CaptureDate', value: captured });

  // Format ExposureSettings (field 109) cleanly without raw float noise or raw 0s.
  if (raw.hasShutter) {
    const manualIso = raw.hasIso && raw.iso > 0;
    const manualShutter = Number.isFinite(raw.shutter) && raw.shutter !== 0;
    const expMode = manualIso && manualShutter ? 'Manual' : manualShutter ? 'Shutter priority' : manualIso ? 'ISO priority' : 'Auto';
    entries.push({ key: 'ExposureMode', value: expMode });
    const shutterText = formatTrailerShutter(raw.shutter);
    if (shutterText) {
      const value = shutterText === 'Auto' && exposureTrack?.formatted ? `Auto (${exposureTrack.formatted})` : shutterText;
      entries.push({ key: 'Shutter', value });
    }
  } else if (exposureTrack?.formatted) {
    entries.push({ key: 'Shutter', value: exposureTrack.formatted });
  }
  if (raw.hasIso && Number.isFinite(raw.iso)) {
    entries.push({ key: 'ISO', value: raw.iso === 0 ? 'Auto' : String(raw.iso) });
  }
  if (raw.ev !== null && Number.isFinite(raw.ev)) {
    const rounded = Math.round(raw.ev * 10) / 10;
    const evText = rounded === 0 ? '0 EV' : `${rounded > 0 ? '+' : ''}${rounded} EV`;
    entries.push({ key: 'EV', value: evText });
  }
  if (raw.wb !== null && Number.isFinite(raw.wb)) {
    entries.push({ key: 'WhiteBalance', value: raw.wb === 0 ? 'Auto' : `${raw.wb} K` });
  }

  return entries;
}

export function trailerEntries(tailInput, fileBytes, exposureBuf = null) {
  const tail = toBytes(tailInput);
  if (tail.length < 78 || asciiAt(tail, tail.length - 32, tail.length) !== MAGIC) return [];
  const dv = viewOf(tail);
  const size = dv.getUint32(tail.length - 40, true);
  if (size < 78 || size > fileBytes) return [];

  const tailFileStart = fileBytes - tail.length;
  const idx = parseTrailerIndex(tail, fileBytes);
  if (idx?.indexed) {
    const rec1 = idx.records.get(1);
    if (!rec1) return [];
    const r1Start = rec1.fileOffset - tailFileStart;
    if (r1Start < 0 || r1Start + rec1.size > tail.length) return [];
    let exp = exposureBuf ? parseExposureTrack(exposureBuf) : null;
    if (!exp) {
      const rec4 = idx.records.get(4);
      if (rec4) {
        const r4Start = rec4.fileOffset - tailFileStart;
        if (r4Start >= 0 && r4Start + rec4.size <= tail.length) {
          exp = parseExposureTrack(tail.subarray(r4Start, r4Start + rec4.size));
        }
      }
    }
    try { return decodeRecord1(tail.subarray(r1Start, r1Start + rec1.size), exp); } catch { return []; }
  }

  // Fallback: walk descriptors backward (v2 trailers and synthetic fixtures without Record 0).
  const lower = Math.max(0, tail.length - size);
  let end = tail.length - 72;
  let rec1Slice = null;
  let rec4Slice = exposureBuf ? toBytes(exposureBuf) : null;
  for (let i = 0; i < 256 && end - 6 >= lower; i++) {
    const descriptor = end - 6;
    const recSize = dv.getUint32(descriptor + 2, true);
    const start = descriptor - recSize;
    if (start < lower) break;
    const id = tail[descriptor + 1];
    if (id === 1 && !rec1Slice) rec1Slice = tail.subarray(start, descriptor);
    else if (id === 4 && !rec4Slice) rec4Slice = tail.subarray(start, descriptor);
    end = start;
  }
  if (!rec1Slice) return [];
  try { return decodeRecord1(rec1Slice, rec4Slice ? parseExposureTrack(rec4Slice) : null); } catch { return []; }
}
