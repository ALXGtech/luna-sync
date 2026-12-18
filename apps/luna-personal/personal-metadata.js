import {displayEntry, groupLabel} from './personal-metadata-labels.js';
import {formatShutterSeconds, trailerEntries} from './personal-metadata-trailer.js';
import {formatSize, validBytes} from './personal-gallery-size.js';

// Keep original tags, including vendor tags hidden by the upstream compact UI.
const shootingFields = [
  ['Camera mode', ['CameraMode', 'ShootingMode', 'CaptureMode', 'SceneCaptureType']],
  ['LUT', ['LUT', 'LUTFilter', 'LUTName', 'LookUpTable', 'LUT3DFileName']],
  ['Color profile', ['ColorProfile', 'GammaMode', 'PictureProfile', 'ProfileDescription', 'ICCProfileName']],
  ['Exposure mode', ['ExposureMode', 'ExposureProgram']],
  ['Exposure time', ['ExposureTime', 'Shutter']],
  ['ISO', ['ISO', 'ISOSpeedRatings', 'PhotographicSensitivity']],
  ['Aperture (f-number)', ['FNumber']],
  ['Focal length', ['FocalLengthIn35mmFormat', 'FocalLength']],
  ['Exposure compensation', ['ExposureCompensation', 'ExposureBiasValue', 'EV']],
  ['White balance', ['WhiteBalance']],
];

function formatShootingValue(key, raw, sourceTag) {
  if (raw == null || raw === '') return null;
  if (key === 'Exposure time') {
    const num = Number(raw);
    if (Number.isFinite(num) && num > 0 && /^\d+(?:\.\d+)?$/.test(raw.trim())) {
      return formatShutterSeconds(num) ?? raw;
    }
    return raw;
  }
  if (key === 'Aperture (f-number)') {
    const num = Number(raw);
    if (Number.isFinite(num) && num > 0 && /^\d+(?:\.\d+)?$/.test(raw.trim())) {
      return `f/${Number(num.toFixed(2))}`;
    }
    return raw;
  }
  if (key === 'Focal length') {
    const num = Number(raw);
    if (Number.isFinite(num) && num > 0 && /^\d+(?:\.\d+)?$/.test(raw.trim())) {
      return sourceTag === 'focallengthin35mmformat' ? `${num} mm (35mm eq)` : `${num} mm`;
    }
    return raw;
  }
  return raw;
}

export function captureGroups(file, groups) {
  const isPhoto = /\.(?:jpe?g|dng|heic|heif|png|tiff?)$/i.test(file.name ?? '');
  const isVideo = /\.(?:mp4|mov|lrv)$/i.test(file.name ?? '');
  const filteredGroups = isPhoto ? groups.filter(g => !/^video$/i.test(g.name)) : groups;
  const entries = Object.entries({
    'Camera type': file.cameraType,
    'Camera serial': file.cameraSerial,
    'Catalog capture date': file.capturedAt,
    ...(isPhoto ? {} : {
      'Frame rate (fps)': file.frameRate,
      'Duration (s)': file.duration,
      'Dolby Vision': file.dolbyVision,
      'Dolby Vision profile': file.dolbyVisionProfile,
      'I-Log': file.iLog,
    }),
  }).filter(([, v]) => v != null && v !== '').map(([key, v]) => ({key, value: String(v)}));
  const values = new Map();
  for (const group of filteredGroups) {
    for (const {key, value} of group.entries) {
      const tag = key.split(' · ').pop().split(/[:.]/).pop().replace(/[ _-]/g, '').toLowerCase();
      if (value != null && value !== '' && value !== '-' && !values.has(tag)) values.set(tag, String(value));
    }
  }
  const shooting = [];
  for (const [key, aliases] of shootingFields) {
    const matchedTag = aliases.map(a => a.toLowerCase()).find(a => values.has(a));
    const found = matchedTag ? formatShootingValue(key, values.get(matchedTag), matchedTag) : null;
    if (found != null) {
      shooting.push({key, value: found});
      continue;
    }
    // Luna Ultra MP4 files physically do not store aperture or focal length.
    if (key === 'Focal length') continue;
    if (key === 'Aperture (f-number)' && isVideo) continue;
    shooting.push({
      key,
      value: !isPhoto && key === 'Color profile' && file.iLog === true ? 'I-Log' : 'Unknown',
    });
  }
  return [{name: 'Shooting', entries: shooting}, ...(entries.length ? [{name: 'Catalog', entries}] : []), ...filteredGroups];
}

function formatDateText(raw) {
  if (!raw) return null;
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(raw)) return raw;
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return raw;
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

const normKey = k => String(k).toLowerCase().replace(/[^a-z0-9]/g, '');

// Build a clean, zero-duplicate layout for the interactive viewer panel:
// top File extras (Captured, Resolution for photos), then Shooting, Camera, Video, Audio,
// and a collapsed Technical details drawer for raw container / EXIF / ICC tags.
export function organizeViewerMetadata(file, rawGroups) {
  const isPhoto = /\.(?:jpe?g|dng|heic|heif|png|tiff?)$/i.test(file.name ?? '');
  const all = captureGroups(file, rawGroups);
  const shootingGroup = all[0];

  // Collect normalized key -> value map from display-translated entries (first wins).
  const byNorm = new Map();
  const translated = all.slice(1).map(group => {
    const title = groupLabel(group.name);
    const entries = group.entries.map(entry => {
      const [key, value] = displayEntry(group.name, entry);
      const nk = normKey(key);
      if (value != null && value !== '' && value !== '-' && !byNorm.has(nk)) byNorm.set(nk, String(value));
      return {key, value: String(value), rawKey: entry.key};
    });
    return {rawName: group.name, title, entries};
  });

  const pick = (...keys) => keys.map(k => byNorm.get(normKey(k))).find(Boolean) ?? null;

  // 1. Extra fields merged into the existing top File <dl>.
  const fileExtras = [];
  const captureDate = formatDateText(pick('Capture date', 'DateTimeOriginal', 'CreateDate', 'Catalog capture date'));
  if (captureDate) fileExtras.push({key: 'Captured', value: captureDate});
  if (isPhoto) {
    const res = pick('Resolution') ?? (pick('ExifImageWidth') && pick('ExifImageHeight') ? `${pick('ExifImageWidth')} x ${pick('ExifImageHeight')}` : null);
    if (res) fileExtras.push({key: 'Resolution', value: res});
  }

  // 2. Single deduplicated Camera section.
  const cameraEntries = [];
  const make = pick('Make');
  const model = pick('Model', 'Camera type');
  if (model) {
    const fullModel = make && !model.toLowerCase().includes(make.toLowerCase()) ? `${make} ${model}` : model;
    cameraEntries.push({key: 'Model', value: fullModel});
  } else if (make) {
    cameraEntries.push({key: 'Make', value: make});
  }
  const firmware = pick('Firmware', 'FirmwareVersion', 'Software');
  if (firmware) cameraEntries.push({key: 'Firmware', value: firmware});
  const serial = pick('Serial number', 'SerialNumber', 'Camera serial');
  if (serial) cameraEntries.push({key: 'Serial number', value: serial});

  // 3. Primary Video & Audio sections (deduplicated). Omit empty 'Unknown' shooting placeholders in viewer.
  const knownShooting = shootingGroup.entries.filter(e => e.value && e.value !== 'Unknown');
  const primary = knownShooting.length ? [{name: shootingGroup.name, entries: knownShooting}] : [];
  if (cameraEntries.length) primary.push({name: 'Camera', entries: cameraEntries});

  const technical = [];
  const videoGroup = translated.find(g => g.title === 'Video');
  const videoTech = [];
  if (!isPhoto) {
    const videoPrimary = [];
    const seenVideo = new Set();
    const addVideo = (key, value) => {
      if (!value || value === '-' || seenVideo.has(normKey(key))) return;
      seenVideo.add(normKey(key));
      videoPrimary.push({key, value});
    };
    const coreVideoKeys = new Set(['resolution', 'framerate', 'duration', 'videocodec', 'codecprofile', 'pixelformat', 'bitrate', 'colorspace', 'colortransfer', 'colorprimaries', 'colorrange', 'framecount', 'displayaspectratio']);
    const cameraDupKeys = new Set(['make', 'model', 'firmware', 'firmwareversion', 'serialnumber']);
    if (videoGroup) {
      const fpsVal = videoGroup.entries.find(e => normKey(e.key) === 'framerate')?.value;
      for (const e of videoGroup.entries) {
        const nk = normKey(e.key);
        if (cameraDupKeys.has(nk)) continue;
        if ((nk === 'averageframerate' || nk === 'nominalframerate') && e.value === fpsVal) continue;
        if (coreVideoKeys.has(nk)) addVideo(e.key, e.value);
        else videoTech.push({key: e.key, value: e.value});
      }
    }
    // Supplement missing core video fields from Record 1 trailer (e.g. if camera ffprobe timed out).
    addVideo('Resolution', pick('Resolution'));
    addVideo('Frame rate', pick('Frame rate', 'FrameRate'));
    addVideo('Duration', pick('Duration'));
    addVideo('Frame count', pick('Frame count', 'FrameCount'));
    if (file.dolbyVision === true) addVideo('Dolby Vision', file.dolbyVisionProfile != null ? `Profile ${file.dolbyVisionProfile}` : 'Yes');
    if (videoPrimary.length) primary.push({name: 'Video', entries: videoPrimary});
  }

  const audioGroup = translated.find(g => g.title === 'Audio');
  if (audioGroup && !isPhoto) {
    const audioPrimary = [], audioTech = [];
    for (const e of audioGroup.entries) {
      if (/^Tag · /i.test(e.key) || /Tag · /i.test(e.key)) audioTech.push({key: e.key, value: e.value});
      else audioPrimary.push({key: e.key, value: e.value});
    }
    if (audioPrimary.length) primary.push({name: 'Audio', entries: audioPrimary});
    if (audioTech.length) technical.push({name: 'Audio tags', entries: audioTech});
  }

  if (videoTech.length) technical.push({name: 'Video details', entries: videoTech});

  // 4. Everything else (Container, Chapters, raw EXIF/TIFF/ICC/JFIF, unmapped trailer tags) -> Technical details.
  const shownNorms = new Set([
    ...fileExtras.map(e => normKey(e.key)),
    ...primary.flatMap(g => g.entries.map(e => normKey(e.key))),
    'size', 'filesize', 'datetimeoriginal', 'createdate', 'modifydate', 'capturedate',
    'make', 'model', 'firmware', 'firmwareversion', 'software', 'serialnumber', 'cameraserial', 'cameratype',
    'cameramode', 'lut', 'gammamode', 'colorprofile', 'exposuremode', 'exposuretime', 'shutter',
    'iso', 'ev', 'exposurecompensation', 'whitebalance', 'resolution', 'framerate', 'duration', 'framecount',
  ]);
  for (const g of translated) {
    if (g.title === 'File' || g.title === 'Video' || g.title === 'Audio' || g.title === 'Catalog') continue;
    if (/trailer|supplementary shooting tags/i.test(g.rawName)) {
      const extra = g.entries.filter(e => !shownNorms.has(normKey(e.key)));
      if (extra.length) technical.push({name: g.title, entries: extra});
      continue;
    }
    const clean = g.entries.filter(e => e.value && e.value !== '-');
    if (clean.length) technical.push({name: g.title, entries: clean});
  }

  return {fileExtras, primary, technical};
}

function updateDiscoveredSize(dlg, file, groups) {
  if (validBytes(file.bytes)) return;
  for (const group of groups) {
    const sizeEntry = group.entries.find(e => e.key === 'size');
    const parsed = sizeEntry ? Number(sizeEntry.value) : NaN;
    if (validBytes(parsed) && parsed > 0) {
      file.bytes = parsed;
      const text = formatSize(parsed);
      const dd = dlg.querySelector('.file-size-dd');
      if (dd) dd.textContent = text;
      const summary = dlg.querySelector('.clip-summary');
      if (summary && summary.children.length < 3) {
        const span = document.createElement('span');
        span.textContent = text;
        summary.append(span);
      }
      return;
    }
  }
}

async function parsePhotoBytes(bytes) {
  const {default: exifr} = await import('exifr');
  const parsed = await exifr.parse(bytes, {
    mergeOutput: false, tiff: true, ifd1: true, exif: true, gps: true,
    interop: true, xmp: true, icc: true, jfif: true, ihdr: true,
  });
  const groups = Object.entries(parsed ?? {}).map(([name, tags]) => ({
    name,
    entries: Object.entries(tags).map(([key, v]) => ({
      key,
      value: ArrayBuffer.isView(v) ? `Binary (${v.byteLength} bytes)` : v instanceof Date ? v.toISOString() : String(v),
    })),
  }));
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const trailer = trailerEntries(u8, u8.byteLength);
  if (trailer.length) groups.push({name: 'Camera trailer', entries: trailer});
  return groups;
}

function renderGroupInto(container, title, entries) {
  const heading = document.createElement('h4'), list = document.createElement('dl');
  heading.textContent = title;
  for (const {key, value} of entries) {
    const term = document.createElement('dt'), description = document.createElement('dd');
    term.textContent = key;
    description.textContent = value;
    list.append(term, description);
  }
  container.append(heading, list);
}

export async function showCaptureMetadata(dlg, file, alive, photoBytes = null) {
  if (!alive()) return;
  const pane = dlg.querySelector('.metadata-pane');
  pane.querySelector('.capture-metadata')?.remove();
  const block = document.createElement('section');
  block.className = 'capture-metadata';
  pane.append(block);
  block.textContent = 'Reading capture metadata...';
  let groups = [];
  try {
    if (photoBytes) {
      groups = await parsePhotoBytes(photoBytes);
    } else if (dlg.dataset.source === 'folder' && typeof File !== 'undefined' && file instanceof File && /\.(?:jpe?g|heic|heif|png|tiff?)$/i.test(file.name)) {
      groups = await parsePhotoBytes(await file.arrayBuffer());
    } else if (file.id && (dlg.dataset.source !== 'camera' || /\.(?:mp4|jpe?g|png|webp|heic|heif|tiff?)$/i.test(file.name))) {
      groups = (await window.luna.captureMetadata(file.id, dlg.dataset.source)).groups;
    }
  } catch { /* Catalog fields remain available when the original cannot be read. */ }
  if (!alive() || block.parentNode !== pane) return;
  updateDiscoveredSize(dlg, file, groups);
  block.replaceChildren();

  // In the interactive Viewer (which already has a top File <dl>), deduplicate into clean sections.
  const topFileHeading = pane.querySelector?.(':scope > h4');
  const topFileDl = topFileHeading?.textContent === 'File' ? topFileHeading.nextElementSibling : null;
  if (topFileDl?.tagName === 'DL') {
    topFileDl.querySelectorAll('[data-meta-extra]').forEach(el => el.remove());
    const {fileExtras, primary, technical} = organizeViewerMetadata(file, groups);
    for (const {key, value} of fileExtras) {
      const dt = document.createElement('dt'), dd = document.createElement('dd');
      dt.dataset.metaExtra = dd.dataset.metaExtra = '1';
      dt.textContent = key;
      dd.textContent = value;
      topFileDl.append(dt, dd);
    }
    for (const group of primary) renderGroupInto(block, group.name, group.entries);
    if (technical.length) {
      const details = document.createElement('details');
      details.className = 'meta-more';
      const summary = document.createElement('summary');
      summary.textContent = 'Technical details';
      details.append(summary);
      for (const group of technical) renderGroupInto(details, group.name, group.entries);
      block.append(details);
    }
    return;
  }

  for (const group of captureGroups(file, groups)) {
    renderGroupInto(block, groupLabel(group.name), group.entries.map(entry => {
      const [key, value] = displayEntry(group.name, entry);
      return {key, value};
    }));
  }
}
