// Unified two-zone Auto / PRO Camera Controls dock shared identically by Shooting and Webcam tabs.
// Top mode bar: Auto | PRO segmented toggle, live sub-mode badge, 1-click Reset to Auto, and status readout.
// Exposure zone adapts between Auto (EV, Auto ISO Max, Face Priority) and PRO (1/3-stop ISO, Shutter, WB, Sharpness, EV, Auto ISO Max, Face Priority).
// Image & Focus zone stays always visible (Color, Focus, Filter / Look, Filter Strength).

const ISO_VALUES = [0, 100, 125, 160, 200, 250, 320, 400, 500, 640, 800, 1000, 1250, 1600, 2000, 2500, 3200, 4000, 5000, 6400]
const SHUTTER_VALUES = [0, 5, 10, 15, 24, 25, 30, 40, 50, 60, 80, 100, 120, 160, 200, 250, 320, 400, 500, 640, 800, 1000, 1600, 3200, 5000, 6400, 8000]
const WB_VALUES = [2000, 2200, 2500, 2700, 3000, 3200, 3600, 4000, 4500, 5000, 5600, 6000, 6500, 7000, 8000, 9000, 10000]

function buildOptionsHtml(values, labelFn) {
  return values.map((v) => `<option value="${v}">${labelFn(v)}</option>`).join('')
}

function buildExposurePatch(isoVal, shutterVal, isPhoto) {
  const iso = Number(isoVal) || 0
  const shutter = Number(shutterVal) || 0
  if (iso > 0 && shutter > 0) return { exposureMode: 'manual', iso, shutterDenom: shutter, isPhoto }
  if (iso > 0) return { exposureMode: 'iso-priority', iso, isPhoto }
  if (shutter > 0) return { exposureMode: 'shutter-priority', shutterDenom: shutter, isPhoto }
  return { exposureMode: 'auto', isPhoto }
}

function formatProBadge(iso, shutter) {
  if (iso > 0 && shutter > 0) return 'PRO \u00b7 Manual'
  if (iso > 0) return 'PRO \u00b7 ISO'
  if (shutter > 0) return 'PRO \u00b7 Shutter'
  return 'PRO \u00b7 Auto'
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

  const isoOptions = buildOptionsHtml(ISO_VALUES, (v) => (v === 0 ? 'Auto' : String(v)))
  const shutterOptions = buildOptionsHtml(SHUTTER_VALUES, (v) => (v === 0 ? 'Auto' : `1/${v}`))
  const wbOptions = '<option value="auto">Auto</option>' + buildOptionsHtml(WB_VALUES, (v) => `${v}K`)

  const dock = document.createElement('div')
  dock.className = showShutter ? 'panel live-dock' : 'panel live-dock no-shutter'
  dock.innerHTML =
    (showShutter ? '<button type="button" class="sh-shutter-btn" disabled aria-pressed="false" title="Record or take photo">REC</button>' : '')
    + '<div class="live-dock-main">'
    + '<div class="cc-mode-bar">'
    + '<div class="cc-mode-seg" role="group" aria-label="Exposure mode">'
    + '<button type="button" class="cc-mode-btn" data-mode="auto" aria-pressed="true">Auto</button>'
    + '<button type="button" class="cc-mode-btn" data-mode="pro" aria-pressed="false">PRO</button>'
    + '</div>'
    + '<span class="cc-pro-badge" hidden>PRO \u00b7 Auto</span>'
    + '<button type="button" class="cc-reset-auto" hidden title="Reset exposure, EV, and white balance to Auto">Reset to Auto</button>'
    + '<span class="dim cc-note" role="status"></span>'
    + '</div>'
    + '<div class="live-dock-zones">'
    + '<div class="cc-exp-zone" data-pro="false">'
    + `<label class="live-field cc-pro-only" hidden><span>ISO</span><select class="cc-iso">${isoOptions}</select></label>`
    + `<label class="live-field cc-pro-only" hidden><span>Shutter</span><select class="cc-shutter">${shutterOptions}</select></label>`
    + `<label class="live-field cc-pro-only" hidden><span>WB</span><select class="cc-wb">${wbOptions}</select></label>`
    + '<label class="live-field cc-pro-only" hidden><span>Sharpness</span><select class="cc-sharp"><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option></select></label>'
    + '<label class="live-field cc-ev-field"><span>EV <b class="cc-ev-val">0.0</b></span><input type="range" class="cc-ev" min="-2" max="2" step="0.3" value="0"></label>'
    + '<label class="live-field cc-iso-max-field"><span>Auto ISO Max</span><select class="cc-iso-max"><option value="0">Auto</option><option value="400">400</option><option value="800">800</option><option value="1600">1600</option><option value="3200">3200</option><option value="6400">6400</option></select></label>'
    + '<div class="live-field cc-meter-field"><span>Metering</span><button type="button" class="cc-face-meter" aria-pressed="false">Face Priority</button></div>'
    + '</div>'
    + '<div class="cc-zone-divider" aria-hidden="true"></div>'
    + '<div class="cc-image-zone">'
    + '<label class="live-field"><span>Color</span><select class="cc-color" aria-label="Color encoding"><option value="standard">Standard</option><option value="ilog">I-Log</option><option value="dolby">Dolby Vision</option></select></label>'
    + '<label class="live-field"><span>Focus</span><select class="cc-focus"><option value="af-c">AF-C</option><option value="af-s">AF-S</option><option value="showcase">Showcase</option></select></label>'
    + '<label class="live-field"><span>Filter / Look</span><select class="cc-look">'
    + '<option value="standard">Standard</option><option value="leica-natural">Leica Natural</option>'
    + '<option value="leica-vivid">Leica Vivid</option><option value="leica-chrome">Leica Chrome</option>'
    + '<option value="gr-f">GR-F</option><option value="positive-film">Positive Film</option>'
    + '<option value="nc-film">NC Film</option><option value="cinematic">Cinematic</option><option value="fresh">Fresh</option>'
    + '</select></label>'
    + '<label class="live-field"><span>Filter Strength</span><select class="cc-filter-str"><option value="0">Off</option><option value="1">Low</option><option value="2">Medium</option><option value="3">High</option></select></label>'
    + '</div>'
    + '</div>'
    + '</div>'

  container.append(dock)

  const shutterBtn = dock.querySelector('.sh-shutter-btn')
  const modeAutoBtn = dock.querySelector('.cc-mode-btn[data-mode="auto"]')
  const modeProBtn = dock.querySelector('.cc-mode-btn[data-mode="pro"]')
  const proBadgeEl = dock.querySelector('.cc-pro-badge')
  const resetAutoBtn = dock.querySelector('.cc-reset-auto')
  const expZone = dock.querySelector('.cc-exp-zone')
  const proOnlyEls = [...dock.querySelectorAll('.cc-pro-only')]
  const evField = dock.querySelector('.cc-ev-field')
  const evEl = dock.querySelector('.cc-ev')
  const evValEl = dock.querySelector('.cc-ev-val')
  const isoEl = dock.querySelector('.cc-iso')
  const shutterSpdEl = dock.querySelector('.cc-shutter')
  const wbEl = dock.querySelector('.cc-wb')
  const sharpEl = dock.querySelector('.cc-sharp')
  const isoMaxField = dock.querySelector('.cc-iso-max-field')
  const isoMaxEl = dock.querySelector('.cc-iso-max')
  const faceMeterBtn = dock.querySelector('.cc-face-meter')
  const colorEl = dock.querySelector('.cc-color')
  const focusEl = dock.querySelector('.cc-focus')
  const lookEl = dock.querySelector('.cc-look')
  const filterStrEl = dock.querySelector('.cc-filter-str')
  const noteEl = dock.querySelector('.cc-note')

  let disposed = false
  let lastLive = false
  let proMode = false

  function syncModeUi() {
    const iso = Number(isoEl.value) || 0
    const shutter = Number(shutterSpdEl.value) || 0
    const evNum = Number(evEl.value) || 0

    modeAutoBtn.setAttribute('aria-pressed', String(!proMode))
    modeProBtn.setAttribute('aria-pressed', String(proMode))
    expZone.dataset.pro = String(proMode)
    for (const el of proOnlyEls) el.hidden = !proMode

    proBadgeEl.hidden = !proMode
    if (proMode) proBadgeEl.textContent = formatProBadge(iso, shutter)

    resetAutoBtn.hidden = !(proMode || Math.abs(evNum) >= 0.05)

    const evDisabled = proMode && iso > 0 && shutter > 0
    evEl.disabled = evDisabled
    evField.dataset.disabled = String(evDisabled)
    evField.title = evDisabled
      ? 'EV applies only when ISO or Shutter is Auto'
      : 'Exposure compensation (-2.0 to +2.0 EV)'

    const isoMaxDisabled = proMode && iso > 0
    isoMaxEl.disabled = isoMaxDisabled
    isoMaxField.dataset.disabled = String(isoMaxDisabled)
    isoMaxField.title = isoMaxDisabled
      ? 'ISO Max applies only when ISO is Auto'
      : 'Maximum ISO ceiling when ISO is Auto'
  }

  const sendExposure = () => {
    syncModeUi()
    const patch = buildExposurePatch(isoEl.value, shutterSpdEl.value, isPhotoMode())
    void sendCmd({ type: 'camera-options', patch })
  }

  modeAutoBtn.onclick = () => {
    if (!proMode) return
    proMode = false
    isoEl.value = '0'
    shutterSpdEl.value = '0'
    wbEl.value = 'auto'
    syncModeUi()
    void sendCmd({
      type: 'camera-options',
      patch: { exposureMode: 'auto', wbAuto: true, isPhoto: isPhotoMode() },
    })
  }

  modeProBtn.onclick = () => {
    if (proMode) return
    proMode = true
    syncModeUi()
  }

  resetAutoBtn.onclick = () => {
    proMode = false
    isoEl.value = '0'
    shutterSpdEl.value = '0'
    wbEl.value = 'auto'
    evEl.value = '0'
    evValEl.textContent = '0.0'
    syncModeUi()
    void sendCmd({
      type: 'camera-options',
      patch: { exposureMode: 'auto', ev: 0, wbAuto: true, isPhoto: isPhotoMode() },
    })
  }

  isoEl.onchange = sendExposure
  shutterSpdEl.onchange = sendExposure
  evEl.oninput = () => {
    evValEl.textContent = Number(evEl.value).toFixed(1)
    resetAutoBtn.hidden = !(proMode || Math.abs(Number(evEl.value) || 0) >= 0.05)
  }
  evEl.onchange = () => {
    syncModeUi()
    void sendCmd({ type: 'camera-options', patch: { ev: Number(evEl.value) } })
  }
  wbEl.onchange = () => {
    if (wbEl.value === 'auto') void sendCmd({ type: 'camera-options', patch: { wbAuto: true } })
    else void sendCmd({ type: 'camera-options', patch: { wbAuto: false, wbKelvin: Number(wbEl.value) } })
  }
  sharpEl.onchange = () => void sendCmd({ type: 'camera-options', patch: { sharpness: sharpEl.value } })
  isoMaxEl.onchange = () => void sendCmd({ type: 'camera-options', patch: { isoCeiling: Number(isoMaxEl.value) } })
  faceMeterBtn.onclick = () => {
    const next = faceMeterBtn.getAttribute('aria-pressed') !== 'true'
    faceMeterBtn.setAttribute('aria-pressed', String(next))
    void sendCmd({ type: 'camera-options', patch: { faceMetering: next } })
  }
  colorEl.onchange = () => void sendCmd({ type: 'camera-options', patch: { colorMode: colorEl.value } })
  focusEl.onchange = () => void sendCmd({ type: 'camera-options', patch: { focusMode: focusEl.value } })
  lookEl.onchange = () => void sendCmd({ type: 'camera-options', patch: { colorFilter: lookEl.value } })
  filterStrEl.onchange = () => void sendCmd({ type: 'camera-options', patch: { filterStrength: Number(filterStrEl.value) } })

  if (shutterBtn && onShutter) {
    shutterBtn.onclick = async () => {
      shutterBtn.disabled = true
      try {
        await onShutter()
      } finally {
        if (!disposed) shutterBtn.disabled = !lastLive
      }
    }
  }

  function syncShutter(live, recording) {
    if (!shutterBtn || disposed) return
    lastLive = Boolean(live)
    const photo = isPhotoMode()
    const activeRec = Boolean(lastLive && recording && !photo)
    shutterBtn.disabled = !lastLive
    shutterBtn.setAttribute('aria-pressed', String(activeRec))
    shutterBtn.classList.toggle('recording', activeRec)
    if (photo) {
      shutterBtn.textContent = 'PHOTO'
    } else if (activeRec) {
      shutterBtn.textContent = 'STOP'
    } else {
      shutterBtn.textContent = 'REC'
    }
  }

  function applyReadout(s) {
    if (!s || disposed) return
    if (s.exposureMode && s.exposureMode !== 'auto') proMode = true
    if (s.wbAuto === false) proMode = true

    if (typeof s.ev === 'number' && Number.isFinite(s.ev)) {
      evEl.value = String(Math.max(-2, Math.min(2, s.ev)))
      evValEl.textContent = s.ev.toFixed(1)
    }
    if (s.exposureMode === 'auto' || s.exposureMode === 'shutter-priority') isoEl.value = '0'
    else if (s.iso && s.iso > 0) ensureSelectOption(isoEl, s.iso, String(s.iso))

    if (s.exposureMode === 'auto' || s.exposureMode === 'iso-priority') shutterSpdEl.value = '0'
    else if (s.shutterDenom && s.shutterDenom > 0) ensureSelectOption(shutterSpdEl, s.shutterDenom, `1/${s.shutterDenom}`)

    if (s.wbAuto === true) wbEl.value = 'auto'
    else if (s.wbKelvin) ensureSelectOption(wbEl, s.wbKelvin, `${s.wbKelvin}K`)

    if (s.colorMode && [...colorEl.options].some((o) => o.value === s.colorMode)) colorEl.value = s.colorMode
    if (s.colorFilter && [...lookEl.options].some((o) => o.value === s.colorFilter)) lookEl.value = s.colorFilter
    if (s.focusMode && [...focusEl.options].some((o) => o.value === s.focusMode)) focusEl.value = s.focusMode
    if (typeof s.faceMetering === 'boolean') faceMeterBtn.setAttribute('aria-pressed', String(s.faceMetering))
    if (typeof s.isoCeiling === 'number') ensureSelectOption(isoMaxEl, s.isoCeiling, s.isoCeiling === 0 ? 'Auto' : String(s.isoCeiling))
    if (s.sharpness && [...sharpEl.options].some((o) => o.value === s.sharpness)) sharpEl.value = s.sharpness
    if (typeof s.filterStrength === 'number' && s.filterStrength >= 0 && s.filterStrength <= 3) {
      filterStrEl.value = String(s.filterStrength)
    }
    syncModeUi()
  }

  function setNote(text) {
    if (!disposed && noteEl) {
      noteEl.textContent = text
      noteEl.title = text || ''
    }
  }

  function destroy() {
    disposed = true
    dock.remove()
  }

  syncModeUi()

  return {
    el: dock,
    applyReadout,
    syncShutter,
    setNote,
    getNoteEl: () => noteEl,
    destroy,
  }
}
