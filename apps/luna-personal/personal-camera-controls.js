// Unified bottom Camera Controls dock shared by BOTH Webcam and Shooting tabs.
// Identical 2x4 control grid (Exposure, EV, ISO, Shutter / WB, Focus, Filter-Look, Filter Strength) + Face Priority & status bar.
// Shooting optionally displays the round REC/PHOTO shutter button on the left.

function buildExposurePatch(mode, isoVal, shutterVal, isPhoto) {
  if (mode === 'auto') return { exposureMode: 'auto', isPhoto }
  const iso = Number(isoVal) || 0
  const shutter = Number(shutterVal) || 0
  if (iso > 0 && shutter > 0) return { exposureMode: 'manual', iso, shutterDenom: shutter, isPhoto }
  if (iso > 0) return { exposureMode: 'iso-priority', iso, isPhoto }
  if (shutter > 0) return { exposureMode: 'shutter-priority', shutterDenom: shutter, isPhoto }
  return { exposureMode: 'manual', iso: 400, shutterDenom: 50, isPhoto }
}

function ensureSelectOption(selectEl, value, label) {
  const str = String(value)
  if (![...selectEl.options].some((o) => o.value === str)) {
    const opt = document.createElement('option')
    opt.value = str
    opt.textContent = label
    selectEl.append(opt)
  }
  selectEl.value = str
}

export function mountCameraControls(container, options = {}) {
  const {
    sendCmd,
    showShutter = false,
    onShutter = null,
    isPhotoMode = () => false,
  } = options

  const dock = document.createElement('div')
  dock.className = showShutter ? 'panel live-dock' : 'panel live-dock no-shutter'
  dock.innerHTML =
    (showShutter ? '<button type="button" class="sh-shutter-btn" disabled title="Record or take photo">&#9679; REC</button>' : '')
    + '<div class="live-dock-grid">'
    + '<label class="live-field"><span>Exposure</span><select class="cc-exp"><option value="auto">Auto</option><option value="manual">Manual</option></select></label>'
    + '<label class="live-field"><span>EV <b class="cc-ev-val">0.0</b></span><input type="range" class="cc-ev" min="-2" max="2" step="0.3" value="0"></label>'
    + '<label class="live-field"><span>ISO</span><select class="cc-iso"><option value="0">Auto</option><option value="100">100</option><option value="200">200</option><option value="400">400</option><option value="800">800</option><option value="1600">1600</option><option value="3200">3200</option><option value="6400">6400</option></select></label>'
    + '<label class="live-field"><span>Shutter</span><select class="cc-shutter"><option value="0">Auto</option><option value="24">1/24</option><option value="25">1/25</option><option value="30">1/30</option><option value="50">1/50</option><option value="60">1/60</option><option value="100">1/100</option><option value="120">1/120</option><option value="250">1/250</option><option value="500">1/500</option><option value="1000">1/1000</option></select></label>'
    + '<label class="live-field"><span>WB</span><select class="cc-wb"><option value="auto">Auto</option><option value="2700">2700K</option><option value="3200">3200K</option><option value="4000">4000K</option><option value="4500">4500K</option><option value="5000">5000K</option><option value="5600">5600K</option><option value="6500">6500K</option><option value="8000">8000K</option></select></label>'
    + '<label class="live-field"><span>Focus</span><select class="cc-focus"><option value="af-c">AF-C</option><option value="af-s">AF-S</option><option value="showcase">Showcase</option></select></label>'
    + '<label class="live-field"><span>Filter / Look</span><select class="cc-look">'
    + '<option value="standard">Standard</option><option value="leica-natural">Leica Natural</option>'
    + '<option value="leica-vivid">Leica Vivid</option><option value="leica-chrome">Leica Chrome</option>'
    + '<option value="gr-f">GR-F</option><option value="positive-film">Positive Film</option>'
    + '<option value="nc-film">NC Film</option><option value="cinematic">Cinematic</option><option value="fresh">Fresh</option>'
    + '</select></label>'
    + '<label class="live-field"><span>Filter Strength</span><select class="cc-filter-str"><option value="0">Off</option><option value="1">Low</option><option value="2">Medium</option><option value="3">High</option></select></label>'
    + '</div>'
    + '<div class="live-dock-footer">'
    + '<button type="button" class="cc-face-meter" aria-pressed="false">Face Priority</button>'
    + '<label class="cc-mini-field">ISO Max <select class="cc-iso-max"><option value="0">Auto</option><option value="400">400</option><option value="800">800</option><option value="1600">1600</option><option value="3200">3200</option><option value="6400">6400</option></select></label>'
    + '<label class="cc-mini-field">Sharpness <select class="cc-sharp"><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option></select></label>'
    + '<span class="dim cc-note" role="status"></span>'
    + '</div>'

  container.append(dock)

  const shutterBtn = dock.querySelector('.sh-shutter-btn')
  const expEl = dock.querySelector('.cc-exp')
  const evEl = dock.querySelector('.cc-ev')
  const evValEl = dock.querySelector('.cc-ev-val')
  const isoEl = dock.querySelector('.cc-iso')
  const shutterSpdEl = dock.querySelector('.cc-shutter')
  const wbEl = dock.querySelector('.cc-wb')
  const lookEl = dock.querySelector('.cc-look')
  const focusEl = dock.querySelector('.cc-focus')
  const faceMeterBtn = dock.querySelector('.cc-face-meter')
  const isoMaxEl = dock.querySelector('.cc-iso-max')
  const sharpEl = dock.querySelector('.cc-sharp')
  const filterStrEl = dock.querySelector('.cc-filter-str')
  const noteEl = dock.querySelector('.cc-note')

  let disposed = false

  const sendExposure = () => {
    const patch = buildExposurePatch(expEl.value, isoEl.value, shutterSpdEl.value, isPhotoMode())
    if (patch.exposureMode === 'manual') {
      if (patch.iso && Number(isoEl.value) === 0) isoEl.value = String(patch.iso)
      if (patch.shutterDenom && Number(shutterSpdEl.value) === 0) shutterSpdEl.value = String(patch.shutterDenom)
    }
    void sendCmd({ type: 'camera-options', patch })
  }

  expEl.onchange = sendExposure
  isoEl.onchange = () => {
    expEl.value = Number(isoEl.value) > 0 || Number(shutterSpdEl.value) > 0 ? 'manual' : 'auto'
    sendExposure()
  }
  shutterSpdEl.onchange = () => {
    expEl.value = Number(isoEl.value) > 0 || Number(shutterSpdEl.value) > 0 ? 'manual' : 'auto'
    sendExposure()
  }
  evEl.oninput = () => { evValEl.textContent = Number(evEl.value).toFixed(1) }
  evEl.onchange = () => void sendCmd({ type: 'camera-options', patch: { ev: Number(evEl.value) } })
  wbEl.onchange = () => {
    if (wbEl.value === 'auto') void sendCmd({ type: 'camera-options', patch: { wbAuto: true } })
    else void sendCmd({ type: 'camera-options', patch: { wbAuto: false, wbKelvin: Number(wbEl.value) } })
  }
  lookEl.onchange = () => void sendCmd({ type: 'camera-options', patch: { colorFilter: lookEl.value } })
  focusEl.onchange = () => void sendCmd({ type: 'camera-options', patch: { focusMode: focusEl.value } })

  faceMeterBtn.onclick = () => {
    const next = faceMeterBtn.getAttribute('aria-pressed') !== 'true'
    faceMeterBtn.setAttribute('aria-pressed', String(next))
    void sendCmd({ type: 'camera-options', patch: { faceMetering: next } })
  }
  isoMaxEl.onchange = () => void sendCmd({ type: 'camera-options', patch: { isoCeiling: Number(isoMaxEl.value) } })
  sharpEl.onchange = () => void sendCmd({ type: 'camera-options', patch: { sharpness: sharpEl.value } })
  filterStrEl.onchange = () => void sendCmd({ type: 'camera-options', patch: { filterStrength: Number(filterStrEl.value) } })

  if (shutterBtn && onShutter) {
    shutterBtn.onclick = async () => {
      shutterBtn.disabled = true
      try {
        await onShutter()
      } finally {
        if (!disposed) shutterBtn.disabled = false
      }
    }
  }

  function syncShutter(live, recording) {
    if (!shutterBtn || disposed) return
    shutterBtn.disabled = !live
    if (isPhotoMode()) {
      shutterBtn.textContent = 'PHOTO'
      shutterBtn.classList.remove('recording')
    } else if (recording) {
      shutterBtn.textContent = 'STOP'
      shutterBtn.classList.add('recording')
    } else {
      shutterBtn.textContent = 'REC'
      shutterBtn.classList.remove('recording')
    }
  }

  function applyReadout(s) {
    if (!s || disposed) return
    if (s.exposureMode) expEl.value = s.exposureMode === 'auto' ? 'auto' : 'manual'
    if (typeof s.ev === 'number' && Number.isFinite(s.ev)) {
      evEl.value = String(Math.max(-2, Math.min(2, s.ev)))
      evValEl.textContent = s.ev.toFixed(1)
    }
    if (s.iso) ensureSelectOption(isoEl, s.iso, String(s.iso))
    else if (s.exposureMode === 'auto') isoEl.value = '0'
    if (s.shutterDenom) ensureSelectOption(shutterSpdEl, s.shutterDenom, `1/${s.shutterDenom}`)
    else if (s.exposureMode === 'auto') shutterSpdEl.value = '0'
    if (s.wbAuto) wbEl.value = 'auto'
    else if (s.wbKelvin) ensureSelectOption(wbEl, s.wbKelvin, `${s.wbKelvin}K`)
    if (s.colorFilter && [...lookEl.options].some((o) => o.value === s.colorFilter)) lookEl.value = s.colorFilter
    if (s.focusMode && [...focusEl.options].some((o) => o.value === s.focusMode)) focusEl.value = s.focusMode
    if (typeof s.faceMetering === 'boolean') faceMeterBtn.setAttribute('aria-pressed', String(s.faceMetering))
    if (typeof s.isoCeiling === 'number') ensureSelectOption(isoMaxEl, s.isoCeiling, s.isoCeiling === 0 ? 'Auto' : String(s.isoCeiling))
    if (s.sharpness && [...sharpEl.options].some((o) => o.value === s.sharpness)) sharpEl.value = s.sharpness
    if (typeof s.filterStrength === 'number' && s.filterStrength >= 0 && s.filterStrength <= 3) {
      filterStrEl.value = String(s.filterStrength)
    }
  }

  function setNote(text) {
    if (!disposed && noteEl) noteEl.textContent = text
  }

  function destroy() {
    disposed = true
    dock.remove()
  }

  return {
    el: dock,
    applyReadout,
    syncShutter,
    setNote,
    getNoteEl: () => noteEl,
    destroy,
  }
}
