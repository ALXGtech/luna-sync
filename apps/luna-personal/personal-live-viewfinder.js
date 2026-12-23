// Shared 16:9 Live Viewfinder for Webcam and Shooting tabs.
// Reuses pinned MIT luna-ai-cut modules: src/lib/annexB.ts, LiveVideoWebGpuRenderer.ts & parseWebGpuCube.
// Adds WebGL2 3D .cube LUT + Zebra + live Histogram that work on file:// (MJPEG) without Secure Context,
// plus live Deep Track overlay box and Shift+Drag tracking selection.
import { buildCodecString, detectCodec, drainAccessUnits, nalType, splitNalUnits } from './src/lib/annexB.ts'
import { LiveVideoWebGpuRenderer } from './src/components/LiveVideoWebGpuRenderer.ts'
import { parseWebGpuCube } from './src/components/webgpuPreviewMath.ts'
import { normalizeTapPoint, shortsSafeZoneRect } from './personal-live-viewfinder-math.mjs'

const GL2_VERT = `#version 300 es
out vec2 vUv;
void main() {
  vec2 pos = vec2((gl_VertexID == 1) ? 3.0 : -1.0, (gl_VertexID == 2) ? 3.0 : -1.0);
  vUv = vec2(pos.x * 0.5 + 0.5, 0.5 - pos.y * 0.5);
  gl_Position = vec4(pos, 0.0, 1.0);
}
`

const GL2_FRAG = `#version 300 es
precision highp float;
precision highp sampler3D;
in vec2 vUv;
uniform sampler2D uFrame;
uniform sampler3D uLut;
uniform float uUseLut;
uniform float uLutSize;
uniform float uIlogBoost;
uniform float uZebra;
uniform float uPeaking;
uniform float uPeakingThreshold;
uniform vec2 uTexelSize;
uniform float uTime;
out vec4 outColor;

float rawLuma(vec2 uv) {
  vec3 rgb = texture(uFrame, clamp(uv, 0.0, 1.0)).rgb;
  return dot(rgb, vec3(0.2126, 0.7152, 0.0722));
}

void main() {
  vec3 c = texture(uFrame, vUv).rgb;
  float edge = 0.0;
  if (uPeaking > 0.5) {
    vec2 t = uTexelSize;
    float tl = rawLuma(vUv + vec2(-t.x, -t.y));
    float tc = rawLuma(vUv + vec2( 0.0, -t.y));
    float tr = rawLuma(vUv + vec2( t.x, -t.y));
    float ml = rawLuma(vUv + vec2(-t.x,  0.0));
    float mr = rawLuma(vUv + vec2( t.x,  0.0));
    float bl = rawLuma(vUv + vec2(-t.x,  t.y));
    float bc = rawLuma(vUv + vec2( 0.0,  t.y));
    float br = rawLuma(vUv + vec2( t.x,  t.y));
    float gx = -tl - 2.0 * ml - bl + tr + 2.0 * mr + br;
    float gy = -tl - 2.0 * tc - tr + bl + 2.0 * bc + br;
    edge = length(vec2(gx, gy));
  }
  if (uUseLut > 0.5 && uLutSize > 1.0) {
    float scale = (uLutSize - 1.0) / uLutSize;
    float offset = 0.5 / uLutSize;
    c = texture(uLut, clamp(c, 0.0, 1.0) * scale + offset).rgb;
  } else if (uIlogBoost > 0.5) {
    vec3 lifted = clamp((c - 0.06) * 1.24 + 0.04, 0.0, 1.0);
    float luma = dot(lifted, vec3(0.2126, 0.7152, 0.0722));
    c = clamp(mix(vec3(luma), lifted, 1.28), 0.0, 1.0);
  }
  float postLutLum = dot(c, vec3(0.2126, 0.7152, 0.0722));
  if (uPeaking > 0.5 && edge > uPeakingThreshold) {
    float peakMix = smoothstep(uPeakingThreshold, uPeakingThreshold * 1.8, edge) * 0.9;
    c = mix(c, vec3(0.13, 1.0, 0.40), peakMix);
  }
  if (uZebra > 0.5 && postLutLum > 0.94) {
    float stripe = mod(floor((gl_FragCoord.x + gl_FragCoord.y + uTime * 24.0) / 6.0), 2.0);
    c = mix(vec3(0.95, 0.25, 0.25), vec3(1.0, 1.0, 1.0), stripe);
  }
  outColor = vec4(c, 1.0);
}
`

function createWebGl2Processor(canvas) {
  const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, preserveDrawingBuffer: false })
  if (!gl) return null

  const compile = (type, src) => {
    const sh = gl.createShader(type)
    gl.shaderSource(sh, src)
    gl.compileShader(sh)
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      gl.deleteShader(sh)
      return null
    }
    return sh
  }

  const vs = compile(gl.VERTEX_SHADER, GL2_VERT)
  const fs = compile(gl.FRAGMENT_SHADER, GL2_FRAG)
  if (!vs || !fs) return null
  const prog = gl.createProgram()
  gl.attachShader(prog, vs)
  gl.attachShader(prog, fs)
  gl.linkProgram(prog)
  gl.deleteShader(vs)
  gl.deleteShader(fs)
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    gl.deleteProgram(prog)
    return null
  }

  const frameTex = gl.createTexture()
  gl.bindTexture(gl.TEXTURE_2D, frameTex)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)

  const lutTex = gl.createTexture()
  gl.bindTexture(gl.TEXTURE_3D, lutTex)
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE)
  const identity = new Uint8Array([
    0, 0, 0, 255, 255, 0, 0, 255, 0, 255, 0, 255, 255, 255, 0, 255,
    0, 0, 255, 255, 255, 0, 255, 255, 0, 255, 255, 255, 255, 255, 255, 255,
  ])
  gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, 2, 2, 2, 0, gl.RGBA, gl.UNSIGNED_BYTE, identity)

  const locs = {
    frame: gl.getUniformLocation(prog, 'uFrame'),
    lut: gl.getUniformLocation(prog, 'uLut'),
    useLut: gl.getUniformLocation(prog, 'uUseLut'),
    lutSize: gl.getUniformLocation(prog, 'uLutSize'),
    ilogBoost: gl.getUniformLocation(prog, 'uIlogBoost'),
    zebra: gl.getUniformLocation(prog, 'uZebra'),
    peaking: gl.getUniformLocation(prog, 'uPeaking'),
    peakingThreshold: gl.getUniformLocation(prog, 'uPeakingThreshold'),
    texelSize: gl.getUniformLocation(prog, 'uTexelSize'),
    time: gl.getUniformLocation(prog, 'uTime'),
  }
  let lutSize = 0
  let useLut = false

  return {
    uploadCube(parsed) {
      if (!parsed || !parsed.size || !parsed.rgba) {
        useLut = false
        lutSize = 0
        return
      }
      gl.bindTexture(gl.TEXTURE_3D, lutTex)
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
      gl.texImage3D(
        gl.TEXTURE_3D, 0, gl.RGBA8,
        parsed.size, parsed.size, parsed.size, 0,
        gl.RGBA, gl.UNSIGNED_BYTE, parsed.rgba,
      )
      lutSize = parsed.size
      useLut = true
    },
    clearLut() {
      useLut = false
      lutSize = 0
    },
    render(source, width, height, { ilogBoost, zebra, peaking, peakingThreshold, timeSec }) {
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width
        canvas.height = height
      }
      gl.viewport(0, 0, width, height)
      gl.useProgram(prog)
      gl.activeTexture(gl.TEXTURE0)
      gl.bindTexture(gl.TEXTURE_2D, frameTex)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source)
      gl.uniform1i(locs.frame, 0)

      gl.activeTexture(gl.TEXTURE1)
      gl.bindTexture(gl.TEXTURE_3D, lutTex)
      gl.uniform1i(locs.lut, 1)

      gl.uniform1f(locs.useLut, useLut ? 1.0 : 0.0)
      gl.uniform1f(locs.lutSize, lutSize)
      gl.uniform1f(locs.ilogBoost, ilogBoost ? 1.0 : 0.0)
      gl.uniform1f(locs.zebra, zebra ? 1.0 : 0.0)
      gl.uniform1f(locs.peaking, peaking ? 1.0 : 0.0)
      gl.uniform1f(locs.peakingThreshold, Number.isFinite(peakingThreshold) ? peakingThreshold : 0.16)
      gl.uniform2f(locs.texelSize, 1 / Math.max(1, width), 1 / Math.max(1, height))
      gl.uniform1f(locs.time, timeSec)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
    },
    dispose() {
      gl.deleteTexture(frameTex)
      gl.deleteTexture(lutTex)
      gl.deleteProgram(prog)
    },
  }
}

function buildGuideSvg(mode) {
  if (mode === 'thirds') {
    return '<svg viewBox="0 0 160 90" preserveAspectRatio="none" aria-hidden="true">'
      + '<line x1="53.33" y1="0" x2="53.33" y2="90"/><line x1="106.66" y1="0" x2="106.66" y2="90"/>'
      + '<line x1="0" y1="30" x2="160" y2="30"/><line x1="0" y1="60" x2="160" y2="60"/>'
      + '</svg>'
  }
  if (mode === 'crosshair') {
    return '<svg viewBox="0 0 160 90" preserveAspectRatio="none" aria-hidden="true">'
      + '<line x1="80" y1="36" x2="80" y2="54"/><line x1="71" y1="45" x2="89" y2="45"/>'
      + '<circle cx="80" cy="45" r="14" fill="none"/>'
      + '</svg>'
  }
  if (mode === 'shorts916') {
    const r = shortsSafeZoneRect(16, 9)
    const x = (r.x * 160).toFixed(2)
    const w = (r.width * 160).toFixed(2)
    const rightX = ((r.x + r.width) * 160).toFixed(2)
    const rightW = (r.x * 160).toFixed(2)
    return '<svg viewBox="0 0 160 90" preserveAspectRatio="none" aria-hidden="true">'
      + `<rect class="guide-mask" x="0" y="0" width="${x}" height="90"/>`
      + `<rect class="guide-mask" x="${rightX}" y="0" width="${rightW}" height="90"/>`
      + `<rect class="guide-box" x="${x}" y="0.5" width="${w}" height="89" fill="none"/>`
      + '<text class="guide-label" x="80" y="7" text-anchor="middle">9:16 SHORTS</text>'
      + '</svg>'
  }
  return ''
}

export function mountLiveViewfinder(container, options = {}) {
  const {
    onTapFocus,
    onStartTrack,
    onStopTrack,
    onGimbalDragStart,
    onGimbalDragMove,
    onGimbalDragEnd,
    onReconnect,
    placeholderText = 'Camera live view is off',
  } = options

  const root = document.createElement('div')
  root.className = 'live-viewfinder'
  root.innerHTML =
    '<div class="live-stage">'
    + '<img class="live-canvas live-mjpeg" crossorigin="anonymous" draggable="false" alt="" hidden>'
    + '<canvas class="live-canvas live-canvas-gpu" hidden></canvas>'
    + '<canvas class="live-canvas live-canvas-gl2" hidden></canvas>'
    + '<canvas class="live-canvas live-canvas-2d"></canvas>'
    + '<div class="live-guide-overlay"></div>'
    + '<div class="live-track-box" hidden></div>'
    + '<div class="live-track-drag" hidden></div>'
    + '<div class="live-focus-reticle" hidden></div>'
    + '<canvas class="live-hist-canvas" width="160" height="56" hidden></canvas>'
    + '<div class="live-hud-top">'
    + '<span class="live-badge live-codec-badge">Off</span>'
    + '<span class="live-badge live-lut-badge" hidden></span>'
    + '<button type="button" class="live-track-stop-btn" hidden title="Stop Auto-Track">Tracking &times; Stop</button>'
    + '<span class="live-badge live-gimbal-drag-badge" hidden></span>'
    + '</div>'
    + '<div class="live-placeholder"><p class="live-placeholder-msg"></p></div>'
    + '<div class="live-stall-banner" hidden>'
    + '<span>Stream stalled. Tap the camera screen or reconnect.</span>'
    + '<button type="button" class="live-reconnect-btn">Reconnect</button>'
    + '</div>'
    + '</div>'
  container.append(root)

  const stage = root.querySelector('.live-stage')
  const mjpegImg = root.querySelector('.live-mjpeg')
  const gpuCanvas = root.querySelector('.live-canvas-gpu')
  const gl2Canvas = root.querySelector('.live-canvas-gl2')
  const canvas2d = root.querySelector('.live-canvas-2d')
  const guideLayer = root.querySelector('.live-guide-overlay')
  const trackBoxEl = root.querySelector('.live-track-box')
  const trackDragEl = root.querySelector('.live-track-drag')
  const reticle = root.querySelector('.live-focus-reticle')
  const histCanvas = root.querySelector('.live-hist-canvas')
  const codecBadge = root.querySelector('.live-codec-badge')
  const lutBadge = root.querySelector('.live-lut-badge')
  const trackStopBtn = root.querySelector('.live-track-stop-btn')
  const gimbalDragBadge = root.querySelector('.live-gimbal-drag-badge')
  const placeholder = root.querySelector('.live-placeholder')
  const placeholderMsg = root.querySelector('.live-placeholder-msg')
  const stallBanner = root.querySelector('.live-stall-banner')
  const reconnectBtn = root.querySelector('.live-reconnect-btn')
  placeholderMsg.textContent = placeholderText

  const histSampleCanvas = document.createElement('canvas')
  histSampleCanvas.width = 128
  histSampleCanvas.height = 72
  const histSampleCtx = histSampleCanvas.getContext('2d', { willReadFrequently: true })
  const histDrawCtx = histCanvas.getContext('2d')

  let mirrored = false
  let guideMode = 'off'
  let lutPath = null
  let lutLabel = ''
  let ilogPreviewFilter = false
  let colorAdjust = { brightness: 0, contrast: 1, saturation: 1, ilogBoost: false }
  const PEAKING_THRESHOLDS = { low: 0.26, med: 0.16, high: 0.09 }
  let zebraEnabled = false
  let peakingEnabled = false
  let peakingLevel = 'med'
  let peakingThreshold = PEAKING_THRESHOLDS.med
  let histogramEnabled = false
  let activeUrl = null
  let isMjpegMode = false
  let abortController = null
  let decoder = null
  let gpuRenderer = null
  let gpuActive = false
  let gl2 = null
  let rafId = 0
  let lastHistAt = 0
  let disposed = false
  let reticleTimer = null
  let frameWidth = 0
  let frameHeight = 0
  let detectedCodec = null
  let lastTrackingBox = null
  let lastDecodedAt = 0
  let decodedFrames = 0
  let lastStatusStreaming = false
  let lastStatusFps = 0
  let currentMjpegUrl = null
  let watchdogTimer = 0
  let watchdogResets = 0
  let suspended = false
  let lastStatus = null

  function ensureGl2() {
    if (!gl2) gl2 = createWebGl2Processor(gl2Canvas)
    return gl2
  }

  function needsGl2Overlay() {
    return Boolean(lutPath || zebraEnabled || peakingEnabled || (ilogPreviewFilter && isMjpegMode))
  }

  function syncTransformAndFilter() {
    const tf = mirrored ? 'scaleX(-1)' : ''
    mjpegImg.style.transform = tf
    gpuCanvas.style.transform = tf
    gl2Canvas.style.transform = tf
    canvas2d.style.transform = tf
    const applyIlogCss = (ilogPreviewFilter && !needsGl2Overlay()) || colorAdjust.ilogBoost
    const b = colorAdjust.brightness + (applyIlogCss ? 0.03 : 0)
    const c = colorAdjust.contrast * (applyIlogCss ? 1.24 : 1)
    const s = colorAdjust.saturation * (applyIlogCss ? 1.3 : 1)
    const hasFilter = !lutPath && (Math.abs(b) >= 0.005 || Math.abs(c - 1) >= 0.005 || Math.abs(s - 1) >= 0.005)
    const cssFilter = hasFilter
      ? `brightness(${Math.max(0.2, 1 + b).toFixed(3)}) contrast(${Math.max(0.2, c).toFixed(3)}) saturate(${Math.max(0, s).toFixed(3)})`
      : ''
    mjpegImg.style.filter = cssFilter
    gpuCanvas.style.filter = cssFilter
    canvas2d.style.filter = cssFilter
    renderTrackingBox(lastTrackingBox)
  }

  function updateLutBadge() {
    if (lutLabel) {
      lutBadge.textContent = `LUT: ${lutLabel}`
      lutBadge.hidden = false
    } else if (ilogPreviewFilter || colorAdjust.ilogBoost) {
      lutBadge.textContent = 'Preview: I-Log -> Rec.709'
      lutBadge.hidden = false
    } else {
      lutBadge.hidden = true
    }
  }

  function drawHistogramFrom(source) {
    if (!histogramEnabled || !histSampleCtx || !histDrawCtx) return
    const now = performance.now()
    if (now - lastHistAt < 120) return
    lastHistAt = now
    try {
      histSampleCtx.drawImage(source, 0, 0, 128, 72)
      const data = histSampleCtx.getImageData(0, 0, 128, 72).data
      const bins = new Uint32Array(64)
      let peak = 1
      for (let i = 0; i < data.length; i += 4) {
        const lum = (data[i] * 54 + data[i + 1] * 183 + data[i + 2] * 19) >> 8
        const b = lum >> 2
        bins[b] += 1
        if (bins[b] > peak) peak = bins[b]
      }
      const w = histCanvas.width
      const h = histCanvas.height
      histDrawCtx.clearRect(0, 0, w, h)
      histDrawCtx.fillStyle = 'rgba(12, 12, 14, 0.72)'
      histDrawCtx.fillRect(0, 0, w, h)
      histDrawCtx.fillStyle = 'rgba(235, 240, 245, 0.85)'
      const barW = w / 64
      for (let i = 0; i < 64; i += 1) {
        const bh = Math.round((bins[i] / peak) * (h - 6))
        if (bh > 0) histDrawCtx.fillRect(i * barW, h - bh, Math.ceil(barW), bh)
      }
    } catch {
      // Ignore transient image decode or security errors
    }
  }

  function stopAssistLoop() {
    if (rafId) {
      cancelAnimationFrame(rafId)
      rafId = 0
    }
    gl2Canvas.hidden = true
  }

  function syncAssistLoop() {
    histCanvas.hidden = !(histogramEnabled && activeUrl)
    const wantGl2 = isMjpegMode && needsGl2Overlay()
    const wantLoop = activeUrl && isMjpegMode && (wantGl2 || histogramEnabled)
    if (!wantLoop) {
      stopAssistLoop()
      if (isMjpegMode && activeUrl) mjpegImg.hidden = false
      return
    }
    if (wantGl2) ensureGl2()
    if (rafId) return
    const tick = (nowMs) => {
      if (disposed || !activeUrl || !isMjpegMode) {
        rafId = 0
        return
      }
      const ready = mjpegImg.complete && mjpegImg.naturalWidth >= 160 && mjpegImg.naturalHeight >= 90
      if (ready) {
        const w = mjpegImg.naturalWidth
        const h = mjpegImg.naturalHeight
        if (needsGl2Overlay() && gl2) {
          try {
            gl2.render(mjpegImg, w, h, {
              ilogBoost: ilogPreviewFilter && !lutPath,
              zebra: zebraEnabled,
              peaking: peakingEnabled,
              peakingThreshold,
              timeSec: nowMs / 1000,
            })
            gl2Canvas.hidden = false
            mjpegImg.hidden = false
          } catch {
            gl2Canvas.hidden = true
            mjpegImg.hidden = false
          }
        } else {
          gl2Canvas.hidden = true
          mjpegImg.hidden = false
        }
        if (histogramEnabled) drawHistogramFrom(mjpegImg)
      }
      rafId = requestAnimationFrame(tick)
    }
    rafId = requestAnimationFrame(tick)
  }

  function setGuide(mode) {
    guideMode = mode || 'off'
    guideLayer.innerHTML = buildGuideSvg(guideMode)
  }

  function setMirrored(on) {
    mirrored = Boolean(on)
    syncTransformAndFilter()
  }

  function setHistogram(on) {
    histogramEnabled = Boolean(on)
    syncAssistLoop()
  }

  function setZebra(on) {
    zebraEnabled = Boolean(on)
    syncTransformAndFilter()
    syncAssistLoop()
  }

  function setPeaking(on, level = peakingLevel) {
    peakingEnabled = Boolean(on)
    if (level && Object.hasOwn(PEAKING_THRESHOLDS, level)) {
      peakingLevel = level
      peakingThreshold = PEAKING_THRESHOLDS[level]
    }
    syncTransformAndFilter()
    syncAssistLoop()
  }

  function setColorAdjust(opts = {}) {
    colorAdjust = {
      brightness: Number.isFinite(Number(opts.brightness)) ? Number(opts.brightness) : 0,
      contrast: Number.isFinite(Number(opts.contrast)) ? Number(opts.contrast) : 1,
      saturation: Number.isFinite(Number(opts.saturation)) ? Number(opts.saturation) : 1,
      ilogBoost: Boolean(opts.ilogBoost),
    }
    updateLutBadge()
    syncTransformAndFilter()
  }

  async function setLut(path, label = '', isBuiltInIlog = false) {
    lutPath = path || null
    lutLabel = label || ''
    ilogPreviewFilter = Boolean(isBuiltInIlog)
    updateLutBadge()

    if (lutPath && window.luna?.workspace?.loadLut) {
      try {
        const bytes = await window.luna.workspace.loadLut(lutPath)
        const parsed = parseWebGpuCube(new TextDecoder().decode(bytes))
        if (!disposed) {
          const proc = ensureGl2()
          proc?.uploadCube(parsed)
        }
      } catch {
        gl2?.clearLut()
      }
    } else {
      gl2?.clearLut()
    }

    if (gpuRenderer) {
      try {
        await gpuRenderer.setLut(lutPath, lutPath ? 100 : 0)
      } catch {
        // Keep WebGL2/Canvas2D fallback working if GPU LUT fails
      }
    }
    syncTransformAndFilter()
    syncAssistLoop()
  }

  function renderTrackingBox(box) {
    lastTrackingBox = box || null
    const active = Boolean(box && box.state !== 'idle' && box.w > 0 && box.h > 0)
    if (trackStopBtn) {
      trackStopBtn.hidden = !active
      if (active) {
        trackStopBtn.dataset.state = box.state
        trackStopBtn.textContent = box.state === 'lost' ? 'Track lost × Stop' : 'Tracking × Stop'
      }
    }
    if (!active) {
      trackBoxEl.hidden = true
      return
    }
    const left = mirrored ? Math.max(0, 1 - box.x - box.w) : box.x
    trackBoxEl.style.left = `${(left * 100).toFixed(2)}%`
    trackBoxEl.style.top = `${(box.y * 100).toFixed(2)}%`
    trackBoxEl.style.width = `${(box.w * 100).toFixed(2)}%`
    trackBoxEl.style.height = `${(box.h * 100).toFixed(2)}%`
    trackBoxEl.dataset.state = box.state
    trackBoxEl.hidden = false
  }

  function showReticle(viewX, viewY) {
    reticle.style.left = `${(viewX * 100).toFixed(1)}%`
    reticle.style.top = `${(viewY * 100).toFixed(1)}%`
    reticle.hidden = false
    reticle.classList.remove('pulse')
    void reticle.offsetWidth
    reticle.classList.add('pulse')
    clearTimeout(reticleTimer)
    reticleTimer = setTimeout(() => { reticle.hidden = true }, 1400)
  }

  // Left button: plain drag draws an Auto-Track (Deep Track) box; short click triggers Tap-to-Focus.
  // Right button: drag moves the gimbal proportionally to drag distance.
  let dragOrigin = null
  let rmbDrag = null
  let suppressNextClick = false

  stage.addEventListener('contextmenu', (event) => {
    if (activeUrl && (onGimbalDragMove || onGimbalDragEnd)) {
      event.preventDefault()
    }
  })

  stage.addEventListener('pointerdown', (event) => {
    if (!activeUrl || event.target.closest('button')) return
    const rect = stage.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return

    if (event.button === 2 && (onGimbalDragMove || onGimbalDragEnd)) {
      event.preventDefault()
      const session = {
        startX: event.clientX,
        startY: event.clientY,
        rect,
        dragging: false,
        lastSentAt: 0,
        anchor: null,
        pendingDx: 0,
        pendingDy: 0,
        ended: false,
      }
      rmbDrag = session
      try { stage.setPointerCapture(event.pointerId) } catch { /* ignore */ }
      void Promise.resolve(onGimbalDragStart?.()).then((angle) => {
        if (disposed) return
        session.anchor = angle || { yaw: 0, pitch: 0 }
        if (session.ended && session.dragging) {
          onGimbalDragEnd?.(session.pendingDx, session.pendingDy, session.anchor)
        } else if (rmbDrag === session && session.dragging) {
          const label = onGimbalDragMove?.(session.pendingDx, session.pendingDy, session.anchor)
          if (gimbalDragBadge && typeof label === 'string') gimbalDragBadge.textContent = label
        }
      }).catch(() => {
        session.anchor = { yaw: 0, pitch: 0 }
      })
      return
    }

    if (event.button !== 0 || !onStartTrack) return
    const x = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width))
    const y = Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height))
    dragOrigin = { x, y, clientX: event.clientX, clientY: event.clientY, rect, dragging: false }
  })

  stage.addEventListener('pointermove', (event) => {
    if (rmbDrag) {
      const dxPx = event.clientX - rmbDrag.startX
      const dyPx = event.clientY - rmbDrag.startY
      if (!rmbDrag.dragging) {
        if (Math.hypot(dxPx, dyPx) < 4) return
        rmbDrag.dragging = true
        stage.dataset.gimbalDrag = 'true'
        if (gimbalDragBadge) {
          gimbalDragBadge.textContent = 'Gimbal drag...'
          gimbalDragBadge.hidden = false
        }
      }
      const dxNorm = dxPx / rmbDrag.rect.width
      const dyNorm = dyPx / rmbDrag.rect.height
      rmbDrag.pendingDx = dxNorm
      rmbDrag.pendingDy = dyNorm
      if (rmbDrag.anchor) {
        const label = onGimbalDragMove?.(dxNorm, dyNorm, rmbDrag.anchor)
        if (gimbalDragBadge && typeof label === 'string') gimbalDragBadge.textContent = label
      }
      return
    }

    if (!dragOrigin) return
    if (!dragOrigin.dragging) {
      const dist = Math.hypot(event.clientX - dragOrigin.clientX, event.clientY - dragOrigin.clientY)
      if (dist < 8) return
      dragOrigin.dragging = true
      try { stage.setPointerCapture(event.pointerId) } catch { /* ignore */ }
      trackDragEl.hidden = false
    }
    const r = dragOrigin.rect
    const x = Math.max(0, Math.min(1, (event.clientX - r.left) / r.width))
    const y = Math.max(0, Math.min(1, (event.clientY - r.top) / r.height))
    const left = Math.min(dragOrigin.x, x)
    const top = Math.min(dragOrigin.y, y)
    const w = Math.abs(x - dragOrigin.x)
    const h = Math.abs(y - dragOrigin.y)
    trackDragEl.style.left = `${(left * 100).toFixed(2)}%`
    trackDragEl.style.top = `${(top * 100).toFixed(2)}%`
    trackDragEl.style.width = `${(w * 100).toFixed(2)}%`
    trackDragEl.style.height = `${(h * 100).toFixed(2)}%`
  })

  const finishTrackDrag = (event) => {
    if (rmbDrag && event.button === 2) {
      const session = rmbDrag
      rmbDrag = null
      session.ended = true
      delete stage.dataset.gimbalDrag
      if (gimbalDragBadge) gimbalDragBadge.hidden = true
      if (session.dragging) {
        const dxNorm = (event.clientX - session.startX) / session.rect.width
        const dyNorm = (event.clientY - session.startY) / session.rect.height
        session.pendingDx = dxNorm
        session.pendingDy = dyNorm
        if (session.anchor) {
          onGimbalDragEnd?.(dxNorm, dyNorm, session.anchor)
        }
      }
      return
    }
    if (!dragOrigin) return
    const origin = dragOrigin
    dragOrigin = null
    trackDragEl.hidden = true
    if (!origin.dragging) return
    const r = origin.rect
    const x = Math.max(0, Math.min(1, (event.clientX - r.left) / r.width))
    const y = Math.max(0, Math.min(1, (event.clientY - r.top) / r.height))
    const left = Math.min(origin.x, x)
    const top = Math.min(origin.y, y)
    const w = Math.abs(x - origin.x)
    const h = Math.abs(y - origin.y)
    suppressNextClick = true
    setTimeout(() => { suppressNextClick = false }, 60)
    if (w >= 0.04 && h >= 0.04 && onStartTrack) {
      const camX = mirrored ? Math.max(0, 1 - left - w) : left
      onStartTrack(camX, top, w, h)
    }
  }
  stage.addEventListener('pointerup', finishTrackDrag)
  stage.addEventListener('pointercancel', () => {
    dragOrigin = null
    rmbDrag = null
    delete stage.dataset.gimbalDrag
    if (gimbalDragBadge) gimbalDragBadge.hidden = true
    trackDragEl.hidden = true
  })

  stage.addEventListener('click', (event) => {
    if (suppressNextClick) return
    if (event.target.closest('button')) return
    if (!activeUrl || !onTapFocus) return
    const rect = stage.getBoundingClientRect()
    const viewX = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width))
    const viewY = Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height))
    showReticle(viewX, viewY)
    const camPt = normalizeTapPoint(event.clientX, event.clientY, rect, mirrored)
    onTapFocus(camPt.x, camPt.y)
  })

  if (trackStopBtn) {
    trackStopBtn.onclick = (event) => {
      event.stopPropagation()
      onStopTrack?.()
    }
  }

  if (reconnectBtn) {
    reconnectBtn.onclick = () => onReconnect?.()
  }

  function paintFrame(frame) {
    try {
      const w = Math.max(2, frame.displayWidth || frame.codedWidth || 1280)
      const h = Math.max(2, frame.displayHeight || frame.codedHeight || 720)
      frameWidth = w
      frameHeight = h
      decodedFrames += 1
      lastDecodedAt = Date.now()
      watchdogResets = 0
      placeholder.hidden = true
      let gpuHandled = false
      if (gpuRenderer && !zebraEnabled && !peakingEnabled) {
        try {
          gpuCanvas.hidden = false
          const rendered = gpuRenderer.render(frame, w, h)
          if (rendered) {
            gpuActive = true
            canvas2d.hidden = true
            gpuHandled = true
          } else if (gpuActive) {
            // LiveVideoWebGpuRenderer returns false when a previous frame is still inFlight on GPU.
            // Skip this redundant frame cleanly instead of flickering/stalling onto CPU Canvas2D.
            gpuHandled = true
          }
        } catch {
          try { gpuRenderer.dispose() } catch { /* ignore */ }
          gpuRenderer = null
          gpuActive = false
          gpuCanvas.hidden = true
          canvas2d.hidden = false
        }
      }
      if (!gpuHandled) {
        gpuCanvas.hidden = true
        if ((zebraEnabled || peakingEnabled) && ensureGl2()) {
          gl2.render(frame, w, h, {
            ilogBoost: ilogPreviewFilter && !lutPath,
            zebra: zebraEnabled,
            peaking: peakingEnabled,
            peakingThreshold,
            timeSec: performance.now() / 1000,
          })
          gl2Canvas.hidden = false
          canvas2d.hidden = true
        } else {
          gl2Canvas.hidden = true
          canvas2d.hidden = false
          if (canvas2d.width !== w || canvas2d.height !== h) {
            canvas2d.width = w
            canvas2d.height = h
          }
          const ctx = canvas2d.getContext('2d')
          if (ctx) ctx.drawImage(frame, 0, 0, w, h)
        }
      }
      if (histogramEnabled) drawHistogramFrom(frame)
    } finally {
      frame.close()
    }
  }

  function stopWatchdog() {
    if (watchdogTimer) {
      clearInterval(watchdogTimer)
      watchdogTimer = 0
    }
  }

  function stopStream() {
    activeUrl = null
    currentMjpegUrl = null
    isMjpegMode = false
    stopWatchdog()
    stopAssistLoop()
    histCanvas.hidden = true
    trackBoxEl.hidden = true
    if (abortController) {
      abortController.abort()
      abortController = null
    }
    if (decoder) {
      try { decoder.close() } catch { /* ignore */ }
      decoder = null
    }
    mjpegImg.onload = null
    mjpegImg.onerror = null
    mjpegImg.removeAttribute('src')
    mjpegImg.hidden = true
    detectedCodec = null
    frameWidth = 0
    frameHeight = 0
    lastDecodedAt = 0
    decodedFrames = 0
    watchdogResets = 0
  }

  function startMjpegFallback(mjpegUrl) {
    if (disposed || suspended) return
    activeUrl = mjpegUrl
    isMjpegMode = true
    placeholder.hidden = false
    placeholderMsg.textContent = 'Connecting to camera video stream...'
    gpuCanvas.hidden = true
    canvas2d.hidden = true
    mjpegImg.hidden = false
    mjpegImg.onload = () => {
      if (disposed || activeUrl !== mjpegUrl) return
      frameWidth = mjpegImg.naturalWidth || 1280
      frameHeight = mjpegImg.naturalHeight || 720
      detectedCodec = 'HEVC'
      placeholder.hidden = true
      syncAssistLoop()
    }
    mjpegImg.onerror = () => {
      if (disposed || activeUrl !== mjpegUrl) return
      placeholder.hidden = false
      placeholderMsg.textContent = 'Waiting for camera video frames...'
    }
    mjpegImg.src = `${mjpegUrl}?t=${Date.now()}`
    syncAssistLoop()
  }

  function startStream(url, mjpegUrl) {
    if (disposed || suspended) return
    const hasWebCodecs = typeof globalThis.VideoDecoder === 'function' && typeof globalThis.EncodedVideoChunk === 'function'
    if ((!hasWebCodecs || !url) && mjpegUrl) {
      if (activeUrl === mjpegUrl) return
      stopStream()
      startMjpegFallback(mjpegUrl)
      return
    }
    if (isMjpegMode && mjpegUrl && activeUrl === mjpegUrl) return
    if (!url || url === activeUrl) return
    stopStream()
    activeUrl = url
    currentMjpegUrl = mjpegUrl || null
    isMjpegMode = false
    placeholder.hidden = false
    placeholderMsg.textContent = 'Connecting to camera video stream...'

    if (!hasWebCodecs) {
      placeholderMsg.textContent = 'Live preview decoder unavailable in this runtime.'
      return
    }

    const abort = new AbortController()
    abortController = abort

    if (!gpuRenderer) {
      void LiveVideoWebGpuRenderer.create(gpuCanvas, () => {
        gpuRenderer = null
        gpuActive = false
        gpuCanvas.hidden = true
        canvas2d.hidden = false
      }).then((r) => {
        if (disposed || !r) return
        gpuRenderer = r
        if (lutPath) void r.setLut(lutPath, 100).catch(() => {})
      }).catch(() => {
        gpuActive = false
      })
    }

    let carry = new Uint8Array(0)
    let pendingUnits = []
    let codec = null
    let lastCodecStr = null
    let cachedParamSets = new Map()
    let configured = false
    let seenKeyframe = false
    let consecutiveErrors = 0
    let timestamp = 0
    let localDecoder = null
    let switchedToMjpeg = false

    function rememberParamSets(units) {
      if (!codec) return
      for (const u of units) {
        const t = nalType(u, codec)
        if ((codec === 'h265' && (t === 32 || t === 33 || t === 34)) || (codec === 'h264' && (t === 7 || t === 8))) {
          cachedParamSets.set(t, new Uint8Array(u))
        }
      }
    }

    function ensureKeyHasParamSets(data) {
      if (!codec || cachedParamSets.size === 0) return data
      const existing = new Set(splitNalUnits(data).map((u) => nalType(u, codec)))
      const order = codec === 'h265' ? [32, 33, 34] : [7, 8]
      const missing = order.filter((t) => cachedParamSets.has(t) && !existing.has(t)).map((t) => cachedParamSets.get(t))
      if (missing.length === 0) return data
      const prefixLen = missing.reduce((sum, u) => sum + 4 + u.length, 0)
      const out = new Uint8Array(prefixLen + data.length)
      let at = 0
      for (const u of missing) {
        out.set([0, 0, 0, 1], at)
        at += 4
        out.set(u, at)
        at += u.length
      }
      out.set(data, at)
      return out
    }

    function fallbackToMjpeg() {
      if (switchedToMjpeg || disposed || suspended || abort.signal.aborted || !currentMjpegUrl) return
      switchedToMjpeg = true
      const fallbackUrl = currentMjpegUrl
      stopStream()
      startMjpegFallback(fallbackUrl)
    }

    function createFreshDecoder() {
      if (localDecoder) {
        try { localDecoder.close() } catch { /* ignore */ }
      }
      configured = false
      seenKeyframe = false
      const next = new globalThis.VideoDecoder({
        output: (frame) => {
          if (disposed || abort.signal.aborted) {
            frame.close()
            return
          }
          consecutiveErrors = 0
          paintFrame(frame)
        },
        error: () => {
          if (disposed || abort.signal.aborted) return
          consecutiveErrors += 1
          if (consecutiveErrors >= 4 && currentMjpegUrl) {
            fallbackToMjpeg()
            return
          }
          // VideoDecoder enters permanent 'closed' state on error; recreate immediately to recover on next IDR.
          if (localDecoder === next) {
            createFreshDecoder()
          }
        },
      })
      localDecoder = next
      decoder = next
    }

    function ensureConfigured(units) {
      if (!localDecoder || localDecoder.state === 'closed') {
        createFreshDecoder()
      }
      if (configured && localDecoder.state === 'configured') return true
      const codecStr = buildCodecString(units, codec) || lastCodecStr
      if (!codecStr) return false
      lastCodecStr = codecStr
      try {
        localDecoder.configure({
          codec: codecStr,
          optimizeForLatency: true,
          hardwareAcceleration: 'prefer-hardware',
        })
        configured = true
        return true
      } catch {
        consecutiveErrors += 1
        if (consecutiveErrors >= 4 && currentMjpegUrl) fallbackToMjpeg()
        return false
      }
    }

    createFreshDecoder()

    // Watchdog: if the camera is delivering frames (status.fps > 0) but VideoDecoder produces
    // no decoded frame for >3s, reset the decoder (or fall back to MJPEG after 2 stalled resets).
    stopWatchdog()
    watchdogTimer = setInterval(() => {
      if (disposed || abort.signal.aborted || isMjpegMode || !lastStatusStreaming || lastStatusFps <= 0) return
      const now = Date.now()
      const ref = lastDecodedAt || 0
      if (ref > 0 && now - ref > 3000) {
        watchdogResets += 1
        lastDecodedAt = now
        if (watchdogResets >= 2 && currentMjpegUrl) {
          fallbackToMjpeg()
          return
        }
        createFreshDecoder()
      }
    }, 1500)

    const pump = async () => {
      try {
        const res = await fetch(url, { signal: abort.signal, cache: 'no-store' })
        if (!res.ok || !res.body) throw new Error(`Stream HTTP ${res.status}`)
        const reader = res.body.getReader()
        while (!abort.signal.aborted && !switchedToMjpeg) {
          const { value, done } = await reader.read()
          if (done) break
          if (!value || value.length === 0) continue

          const merged = new Uint8Array(carry.length + value.length)
          merged.set(carry, 0)
          merged.set(value, carry.length)

          const split = splitNalUnits(merged)
          if (split.length === 0) {
            carry = merged.length > 512 * 1024 ? new Uint8Array(0) : merged
            continue
          }
          const tail = split.pop()
          const tailWithStart = new Uint8Array(4 + tail.length)
          tailWithStart.set([0, 0, 0, 1], 0)
          tailWithStart.set(tail, 4)
          carry = tailWithStart

          for (const unit of split) pendingUnits.push(unit)

          if (!codec) {
            codec = detectCodec(pendingUnits)
            if (codec) detectedCodec = codec.toUpperCase()
          }
          if (!codec) continue
          rememberParamSets(pendingUnits)

          if (!ensureConfigured(pendingUnits)) continue

          const drained = drainAccessUnits(pendingUnits, codec)
          pendingUnits = drained.pending
          for (const au of drained.access) {
            if (switchedToMjpeg || abort.signal.aborted) break
            if (!localDecoder || localDecoder.state !== 'configured') {
              if (!ensureConfigured(pendingUnits)) break
            }
            // Keep viewfinder real-time: never let VideoDecoder accumulate multi-second backlog.
            if (localDecoder.decodeQueueSize > 3) {
              if (au.key) {
                createFreshDecoder()
                if (!ensureConfigured(pendingUnits)) break
              } else {
                seenKeyframe = false
                continue
              }
            }
            if (!seenKeyframe) {
              if (!au.key) continue
              seenKeyframe = true
            }
            const payload = au.key ? ensureKeyHasParamSets(au.data) : au.data
            try {
              localDecoder.decode(new globalThis.EncodedVideoChunk({
                type: au.key ? 'key' : 'delta',
                timestamp,
                data: payload,
              }))
              timestamp += 33_333
            } catch {
              consecutiveErrors += 1
              if (consecutiveErrors >= 4 && currentMjpegUrl) {
                fallbackToMjpeg()
                break
              }
              createFreshDecoder()
            }
          }
        }
      } catch (err) {
        if (!abort.signal.aborted && !disposed && !suspended && !switchedToMjpeg) {
          placeholder.hidden = false
          placeholderMsg.textContent = err instanceof Error ? err.message : 'Stream disconnected'
        }
      }
    }
    void pump()
  }

  function updateStatus(status) {
    if (!status || disposed) return
    lastStatus = status
    lastStatusStreaming = status.state === 'streaming'
    lastStatusFps = Number(status.fps) || 0
    if (suspended) {
      placeholder.hidden = false
      placeholderMsg.textContent = 'Live view paused during clip review'
    } else if ((status.streamUrl || status.mjpegUrl) && (status.state === 'starting' || status.state === 'streaming' || status.state === 'stalled')) {
      startStream(status.streamUrl, status.mjpegUrl)
    } else {
      stopStream()
      placeholder.hidden = false
      placeholderMsg.textContent = status.error || status.message || placeholderText
    }
    stallBanner.hidden = status.state !== 'stalled'
    renderTrackingBox(status.trackingBox)
    if (status.state === 'streaming') {
      const resText = frameHeight ? `${frameHeight}p` : 'Live'
      const codecText = detectedCodec || 'HEVC'
      const fpsText = status.fps > 0 ? ` · ${status.fps} fps` : ''
      codecBadge.textContent = `${resText} · ${codecText}${fpsText}`
      codecBadge.dataset.tone = 'live'
    } else if (status.state === 'starting') {
      codecBadge.textContent = 'Starting...'
      codecBadge.dataset.tone = 'starting'
    } else if (status.state === 'stalled') {
      codecBadge.textContent = 'Stalled'
      codecBadge.dataset.tone = 'warn'
    } else if (status.state === 'error') {
      codecBadge.textContent = 'Disconnected'
      codecBadge.dataset.tone = 'error'
    } else {
      codecBadge.textContent = 'Off'
      codecBadge.dataset.tone = 'off'
    }
  }

  function setSuspended(on) {
    const next = Boolean(on)
    if (next === suspended || disposed) return
    suspended = next
    if (suspended) {
      stopStream()
      placeholder.hidden = false
      placeholderMsg.textContent = 'Live view paused during clip review'
      return
    }
    if (lastStatus) {
      updateStatus(lastStatus)
    } else {
      placeholder.hidden = false
      placeholderMsg.textContent = placeholderText
    }
  }

  function destroy() {
    disposed = true
    clearTimeout(reticleTimer)
    stopStream()
    try { gl2?.dispose() } catch { /* ignore */ }
    gl2 = null
    try { gpuRenderer?.dispose() } catch { /* ignore */ }
    gpuRenderer = null
    root.remove()
  }

  return {
    el: root,
    updateStatus,
    setSuspended,
    setGuide,
    setMirrored,
    setLut,
    setHistogram,
    setZebra,
    setPeaking,
    setColorAdjust,
    destroy,
  }
}
