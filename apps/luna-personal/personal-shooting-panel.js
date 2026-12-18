// Shooting Tab UI - thin adapter over shared mountLiveWorkspace.
// Shares identical 3-zone layout, 16:9 viewfinder, unified 2D Gimbal, and bottom Camera Controls dock with Webcam.
import { mountLiveWorkspace, cleanLiveError } from './personal-live-workspace.js'

const ASPECT_FORMATS = {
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

const RES_LABELS = { '8k': '8K', '4k': '4K', '3k': '3K', '2.7k': '2.7K', '1080p': '1080p' }

export function mountShootingTab(article, options = {}) {
  const { liveApi, lunaApi, onOpenDownloads, onMessage } = options

  let modeEl = null
  let aspectEl = null
  let resEl = null
  let fpsEl = null
  let codecColorEl = null
  let customLuts = []

  function syncFormatSelectors(preferredRes, preferredFps) {
    if (!aspectEl || !resEl || !fpsEl) return
    const aspect = ASPECT_FORMATS[aspectEl.value] ? aspectEl.value : '16:9'
    const resMap = ASPECT_FORMATS[aspect]
    const resKeys = Object.keys(resMap)
    const chosenRes = resKeys.includes(preferredRes) ? preferredRes : (resKeys.includes(resEl.value) ? resEl.value : resKeys[0])
    resEl.innerHTML = resKeys.map((k) => `<option value="${k}">${RES_LABELS[k] || k}</option>`).join('')
    resEl.value = chosenRes

    const fpsList = resMap[chosenRes] || [30]
    const wantFps = Number(preferredFps ?? fpsEl.value)
    const chosenFps = fpsList.includes(wantFps) ? wantFps : (fpsList.includes(30) ? 30 : fpsList[0])
    fpsEl.innerHTML = fpsList.map((f) => `<option value="${f}">${f} fps</option>`).join('')
    fpsEl.value = String(chosenFps)
  }

  return mountLiveWorkspace(article, {
    consumer: 'shooting',
    liveApi,
    onOpenDownloads,
    onMessage,
    startLabel: 'Connect Live View',
    stopLabel: 'Disconnect Live View',
    placeholderText: 'Click Connect Live View to open the Wi-Fi camera monitor.',
    showShutter: true,
    showRecPill: true,
    releaseOnUnmount: true,
    isPhotoMode: () => modeEl?.value === 'photo',
    getRecordMode: () => modeEl?.value || 'video',
    mountHudRight(container, ctx) {
      container.innerHTML =
        '<select class="sh-mode" aria-label="Shooting mode">'
        + '<option value="video">Video</option><option value="pure-video">PureVideo</option>'
        + '<option value="slow-motion">Slow Motion</option><option value="photo">Photo</option>'
        + '</select>'
        + '<select class="sh-aspect" aria-label="Aspect ratio">'
        + '<option value="16:9" selected>16:9</option><option value="9:16">9:16</option><option value="2.35:1">2.35:1</option><option value="1:1">1:1</option>'
        + '</select>'
        + '<select class="sh-res" aria-label="Resolution"><option value="8k">8K</option><option value="4k" selected>4K</option><option value="2.7k">2.7K</option><option value="1080p">1080p</option></select>'
        + '<select class="sh-fps" aria-label="Frame rate"><option value="24">24 fps</option><option value="25">25 fps</option><option value="30" selected>30 fps</option><option value="50">50 fps</option><option value="60">60 fps</option><option value="120">120 fps</option></select>'
        + '<select class="sh-codec-color" aria-label="Color encoding"><option value="standard">Standard</option><option value="ilog">I-Log</option><option value="dolby">Dolby Vision</option></select>'
        + '<button type="button" class="sh-gimbal-toggle" aria-pressed="true">Gimbal</button>'

      modeEl = container.querySelector('.sh-mode')
      aspectEl = container.querySelector('.sh-aspect')
      resEl = container.querySelector('.sh-res')
      fpsEl = container.querySelector('.sh-fps')
      codecColorEl = container.querySelector('.sh-codec-color')
      const gimbalToggle = container.querySelector('.sh-gimbal-toggle')
      syncFormatSelectors('4k', 30)

      modeEl.onchange = () => {
        ctx.syncShutter()
        void ctx.sendCmd({ type: 'shooting-mode', mode: modeEl.value })
      }
      const sendResolution = () => {
        syncFormatSelectors(resEl.value, Number(fpsEl.value))
        void ctx.sendCmd({
          type: 'camera-options',
          patch: { aspect: aspectEl.value, resolution: resEl.value, fps: Number(fpsEl.value) },
        })
      }
      aspectEl.onchange = sendResolution
      resEl.onchange = sendResolution
      fpsEl.onchange = sendResolution
      codecColorEl.onchange = () => void ctx.sendCmd({ type: 'camera-options', patch: { colorMode: codecColorEl.value } })
      gimbalToggle.onclick = () => {
        const open = gimbalToggle.getAttribute('aria-pressed') === 'true'
        gimbalToggle.setAttribute('aria-pressed', String(!open))
        ctx.gimbal.setHidden(open)
        ctx.gimbalSlot.hidden = open
      }
    },
    mountStageBar(container, ctx) {
      container.innerHTML =
        '<div class="sh-guide-group" role="group" aria-label="Framing guides">'
        + '<button type="button" class="sh-guide-btn" data-guide="off" aria-pressed="true">Off</button>'
        + '<button type="button" class="sh-guide-btn" data-guide="thirds" aria-pressed="false">Thirds</button>'
        + '<button type="button" class="sh-guide-btn" data-guide="crosshair" aria-pressed="false">Cross</button>'
        + '<button type="button" class="sh-guide-btn" data-guide="shorts916" aria-pressed="false">9:16</button>'
        + '</div>'
        + '<div class="sh-assist-group" role="group" aria-label="Exposure assists">'
        + '<button type="button" class="sh-assist-btn sh-hist-btn" aria-pressed="false" title="Toggle live luma histogram">Hist</button>'
        + '<button type="button" class="sh-assist-btn sh-zebra-btn" aria-pressed="false" title="Toggle overexposure zebra stripes (&gt;94%)">Zebra</button>'
        + '</div>'
        + '<div class="sh-lut-group">'
        + '<label class="sh-inline-label">LUT <select class="sh-lut-select"><option value="off">Off</option><option value="ilog-rec709">I-Log -&gt; Rec.709</option></select></label>'
        + '<button type="button" class="sh-lut-dir-btn" title="Choose folder containing .cube LUT files">LUT dir...</button>'
        + '</div>'

      const guideBtns = [...container.querySelectorAll('.sh-guide-btn')]
      const histBtn = container.querySelector('.sh-hist-btn')
      const zebraBtn = container.querySelector('.sh-zebra-btn')
      const lutSelect = container.querySelector('.sh-lut-select')
      const lutDirBtn = container.querySelector('.sh-lut-dir-btn')

      for (const btn of guideBtns) {
        btn.onclick = () => {
          for (const b of guideBtns) b.setAttribute('aria-pressed', String(b === btn))
          ctx.viewfinder.setGuide(btn.dataset.guide)
        }
      }
      histBtn.onclick = () => {
        const next = histBtn.getAttribute('aria-pressed') !== 'true'
        histBtn.setAttribute('aria-pressed', String(next))
        ctx.viewfinder.setHistogram(next)
      }
      zebraBtn.onclick = () => {
        const next = zebraBtn.getAttribute('aria-pressed') !== 'true'
        zebraBtn.setAttribute('aria-pressed', String(next))
        ctx.viewfinder.setZebra(next)
      }

      async function refreshCustomLuts() {
        if (!lunaApi?.listCustomLuts) return
        try {
          const list = await lunaApi.listCustomLuts()
          if (ctx.isDisposed() || !Array.isArray(list)) return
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
        if (val === 'off') void ctx.viewfinder.setLut(null, '', false)
        else if (val === 'ilog-rec709') void ctx.viewfinder.setLut(null, '', true)
        else if (val.startsWith('cube:')) {
          const path = val.slice(5)
          const label = lutSelect.options[lutSelect.selectedIndex]?.textContent || 'Custom LUT'
          void ctx.viewfinder.setLut(path, label, false)
        }
      }

      lutDirBtn.onclick = async () => {
        if (!lunaApi?.chooseLutDir) return
        try {
          const chosen = await lunaApi.chooseLutDir()
          if (chosen && !ctx.isDisposed()) {
            await refreshCustomLuts()
            ctx.setNote(`LUT folder updated (${customLuts.length} .cube files)`)
          }
        } catch (err) {
          if (!ctx.isDisposed()) ctx.setNote(cleanLiveError(err))
        }
      }

      void refreshCustomLuts()
    },
    onReadout(s) {
      if (aspectEl && s.aspect && ASPECT_FORMATS[s.aspect]) aspectEl.value = s.aspect
      if (s.resolution || s.fps) syncFormatSelectors(s.resolution, s.fps)
      if (codecColorEl && s.colorMode && [...codecColorEl.options].some((o) => o.value === s.colorMode)) {
        codecColorEl.value = s.colorMode
      }
    },
  })
}
