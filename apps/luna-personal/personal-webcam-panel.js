// Webcam Tab UI - thin adapter over shared mountLiveWorkspace.
// Shares identical 3-zone layout, 16:9 viewfinder, unified 2D Gimbal, and bottom Camera Controls dock with Shooting.
import { mountLiveWorkspace } from './personal-live-workspace.js'

const dismissedNetworkWarnings = new Set()

export function mountWebcamTab(article, options = {}) {
  const { liveApi, onOpenDownloads, onMessage } = options

  let wakeBtn = null
  let presetSelect = null
  let mirrorCheck = null
  let driverPill = null
  let netPill = null
  let netBanner = null
  let netBannerText = null
  let netBannerClose = null
  let lastNetworkAdvice = null
  let installBtn = null
  let obsInput = null
  let copyObsBtn = null
  let currentObsUrl = null
  let lastWebcamActive = false
  let disposed = false

  function applyNetworkAdvice(advice) {
    if (!advice || disposed) return
    lastNetworkAdvice = advice
    const isWarn = advice.status === 'single-wifi-warning' || advice.status === 'no-wifi-warning'
    if (netPill) {
      netPill.textContent = advice.badgeText || (isWarn ? 'Wi-Fi Warning' : 'Wi-Fi OK')
      netPill.dataset.tone = isWarn ? 'warn' : 'live'
      netPill.title = advice.tooltip || ''
      netPill.hidden = false
    }
    if (netBanner && netBannerText) {
      if (isWarn && advice.bannerText && !dismissedNetworkWarnings.has(advice.status)) {
        netBannerText.textContent = advice.bannerText
        netBanner.hidden = false
      } else {
        netBanner.hidden = true
      }
    }
  }

  function refreshNetworkAdvice() {
    if (!liveApi?.networkAdvice) return
    void liveApi.networkAdvice().then((advice) => {
      if (!disposed) applyNetworkAdvice(advice)
    }).catch(() => {})
  }

  function applyDriverUi(drv) {
    if (!drv || !driverPill) return
    if (drv.installed && !drv.needsUpdate) {
      driverPill.textContent = 'DirectShow: Ready'
      driverPill.dataset.tone = 'live'
      driverPill.title = `${drv.deviceName}: ${drv.note}`
      if (installBtn) installBtn.hidden = true
    } else if (drv.installed && drv.needsUpdate) {
      driverPill.textContent = 'DirectShow: Ready'
      driverPill.dataset.tone = 'live'
      driverPill.title = `${drv.deviceName}: registered (will update path on Start Webcam)`
      if (installBtn) installBtn.hidden = true
    } else {
      driverPill.textContent = 'DirectShow: Not registered'
      driverPill.dataset.tone = 'warn'
      driverPill.title = `${drv.deviceName}: ${drv.note}`
      if (installBtn) installBtn.hidden = false
    }
  }

  return mountLiveWorkspace(article, {
    consumer: 'webcam',
    liveApi,
    onOpenDownloads,
    onMessage,
    startLabel: 'Start Webcam',
    stopLabel: 'Stop Webcam',
    placeholderText: 'Click Start Webcam to connect to Luna Ultra live video.',
    showShutter: true,
    showRecPill: true,
    isPhotoMode: () => false,
    getRecordMode: () => 'video',
    releaseOnUnmount: false,
    onBeforeStart: () => refreshNetworkAdvice(),
    mountHudRight(container, ctx) {
      container.innerHTML =
        '<button type="button" class="wc-wake-btn" disabled title="Wake camera screen and gimbal">Wake</button>'
        + '<select class="wc-preset" aria-label="Virtual camera output preset">'
        + '<option value="720p">720p (Native 16:9)</option><option value="1080p">1080p (Scaled 16:9)</option>'
        + '</select>'
        + '<label class="settings-check wc-mirror-out-label"><input type="checkbox" class="wc-mirror-output"> Mirror output</label>'
        + '<div class="wc-adj-wrap">'
        + '<button type="button" class="wc-adj-btn" aria-expanded="false" title="Adjust virtual camera output brightness, contrast, saturation and I-Log boost">Video...</button>'
        + '<div class="wc-adj-pop" hidden>'
        + '<label class="live-field"><span>Brightness <b class="wc-b-val">0.00</b></span><input type="range" class="wc-b-rng" min="-0.36" max="0.36" step="0.02" value="0"></label>'
        + '<label class="live-field"><span>Contrast <b class="wc-c-val">1.00</b></span><input type="range" class="wc-c-rng" min="0.60" max="1.60" step="0.05" value="1"></label>'
        + '<label class="live-field"><span>Saturation <b class="wc-s-val">1.00</b></span><input type="range" class="wc-s-rng" min="0.00" max="1.80" step="0.05" value="1"></label>'
        + '<label class="settings-check wc-ilog-label" title="Converts flat I-Log live feed into normal Rec.709 color on preview and virtual camera output (does not affect camera recording)"><input type="checkbox" class="wc-ilog-boost"> I-Log -&gt; Rec.709 (preview &amp; webcam)</label>'
        + '<div class="wc-adj-actions"><button type="button" class="wc-adj-reset">Reset</button><button type="button" class="wc-adj-close">Done</button></div>'
        + '</div>'
        + '</div>'
        + '<span class="live-pill wc-driver-pill" data-tone="off" title="Windows DirectShow virtual camera driver status">VirtualCam: Checking...</span>'
        + '<span class="live-pill wc-net-pill" data-tone="off" hidden></span>'
        + '<button type="button" class="wc-install-driver" hidden title="Register LunaSync Virtual Camera for current user (no admin required)">Install DirectShow</button>'

      wakeBtn = container.querySelector('.wc-wake-btn')
      presetSelect = container.querySelector('.wc-preset')
      mirrorCheck = container.querySelector('.wc-mirror-output')
      const adjBtn = container.querySelector('.wc-adj-btn')
      const adjPop = container.querySelector('.wc-adj-pop')
      const bRng = container.querySelector('.wc-b-rng')
      const cRng = container.querySelector('.wc-c-rng')
      const sRng = container.querySelector('.wc-s-rng')
      const bVal = container.querySelector('.wc-b-val')
      const cVal = container.querySelector('.wc-c-val')
      const sVal = container.querySelector('.wc-s-val')
      const ilogChk = container.querySelector('.wc-ilog-boost')
      const resetAdjBtn = container.querySelector('.wc-adj-reset')
      const closeAdjBtn = container.querySelector('.wc-adj-close')
      driverPill = container.querySelector('.wc-driver-pill')
      netPill = container.querySelector('.wc-net-pill')
      installBtn = container.querySelector('.wc-install-driver')

      const hudEl = container.closest('.live-hud')
      if (hudEl && !article.querySelector('.wc-net-banner')) {
        netBanner = document.createElement('div')
        netBanner.className = 'wc-net-banner'
        netBanner.setAttribute('role', 'status')
        netBanner.hidden = true
        netBanner.innerHTML =
          '<span class="wc-net-banner-text"></span>'
          + '<button type="button" class="wc-net-banner-close" aria-label="Dismiss network notice">&times;</button>'
        hudEl.insertAdjacentElement('afterend', netBanner)
        netBannerText = netBanner.querySelector('.wc-net-banner-text')
        netBannerClose = netBanner.querySelector('.wc-net-banner-close')
        if (netBannerClose) {
          netBannerClose.onclick = () => {
            if (lastNetworkAdvice?.status) {
              dismissedNetworkWarnings.add(lastNetworkAdvice.status)
            }
            if (netBanner) netBanner.hidden = true
          }
        }
      }

      wakeBtn.onclick = () => void ctx.sendCmd({ type: 'wake-screen' })

      const paintAdjLabels = () => {
        const brightness = Number(bRng.value)
        const contrast = Number(cRng.value)
        const saturation = Number(sRng.value)
        const ilogBoost = Boolean(ilogChk.checked)
        bVal.textContent = brightness.toFixed(2)
        cVal.textContent = contrast.toFixed(2)
        sVal.textContent = saturation.toFixed(2)
        const modified = Math.abs(brightness) >= 0.01 || Math.abs(contrast - 1) >= 0.01 || Math.abs(saturation - 1) >= 0.01 || ilogBoost
        adjBtn.dataset.active = modified ? 'true' : 'false'
        ctx.viewfinder?.setColorAdjust?.({ brightness, contrast, saturation, ilogBoost })
      }

      const pushOutputOpts = () => {
        if (!liveApi?.setWebcamOutput) return
        const preset = presetSelect?.value === '1080p' ? '1080p' : '720p'
        const mirrorOutput = Boolean(mirrorCheck?.checked)
        const brightness = Number(bRng.value)
        const contrast = Number(cRng.value)
        const saturation = Number(sRng.value)
        const ilogBoost = Boolean(ilogChk.checked)
        paintAdjLabels()
        void liveApi.setWebcamOutput({ preset, mirrorOutput, brightness, contrast, saturation, ilogBoost }).then(() => {
          if (!ctx.isDisposed()) {
            ctx.setNote(`Virtual camera output: ${preset}${mirrorOutput ? ' (mirrored)' : ''}${ilogBoost ? ' + I-Log boost' : ''}.`)
          }
        }).catch((err) => {
          if (!ctx.isDisposed()) ctx.setNote(err?.message || 'Could not update virtual camera output.')
        })
      }

      presetSelect.onchange = pushOutputOpts
      mirrorCheck.onchange = pushOutputOpts
      bRng.oninput = paintAdjLabels
      cRng.oninput = paintAdjLabels
      sRng.oninput = paintAdjLabels
      bRng.onchange = pushOutputOpts
      cRng.onchange = pushOutputOpts
      sRng.onchange = pushOutputOpts
      ilogChk.onchange = pushOutputOpts
      resetAdjBtn.onclick = () => {
        bRng.value = '0'
        cRng.value = '1'
        sRng.value = '1'
        ilogChk.checked = false
        pushOutputOpts()
      }
      adjBtn.onclick = (ev) => {
        ev.stopPropagation()
        const willOpen = adjPop.hidden
        adjPop.hidden = !willOpen
        adjBtn.setAttribute('aria-expanded', String(willOpen))
      }
      closeAdjBtn.onclick = () => {
        adjPop.hidden = true
        adjBtn.setAttribute('aria-expanded', 'false')
      }
      const onDocClick = (ev) => {
        if (!adjPop.hidden && !container.querySelector('.wc-adj-wrap')?.contains(ev.target)) {
          adjPop.hidden = true
          adjBtn.setAttribute('aria-expanded', 'false')
        }
      }
      document.addEventListener('click', onDocClick)

      if (liveApi?.getWebcamOutput) {
        void liveApi.getWebcamOutput().then((opts) => {
          if (ctx.isDisposed() || !opts) return
          if (presetSelect && (opts.preset === '720p' || opts.preset === '1080p')) {
            presetSelect.value = opts.preset
          }
          if (mirrorCheck) mirrorCheck.checked = Boolean(opts.mirrorOutput)
          if (typeof opts.brightness === 'number') bRng.value = String(opts.brightness)
          if (typeof opts.contrast === 'number') cRng.value = String(opts.contrast)
          if (typeof opts.saturation === 'number') sRng.value = String(opts.saturation)
          ilogChk.checked = Boolean(opts.ilogBoost)
          paintAdjLabels()
        }).catch(() => {})
      }

      if (installBtn) {
        installBtn.onclick = async () => {
          if (!liveApi?.registerDriver) return
          installBtn.disabled = true
          try {
            const drv = await liveApi.registerDriver()
            if (!ctx.isDisposed()) {
              applyDriverUi(drv)
              ctx.setNote(drv?.installed ? 'LunaSync Virtual Camera registered (per-user, no UAC).' : (drv?.note || 'Registration failed.'))
            }
          } catch (err) {
            if (!ctx.isDisposed()) ctx.setNote(err?.message || 'Could not register DirectShow camera.')
          } finally {
            if (!ctx.isDisposed() && installBtn) installBtn.disabled = false
          }
        }
      }

      if (liveApi?.driverStatus) {
        void liveApi.driverStatus().then((drv) => {
          if (ctx.isDisposed()) return
          applyDriverUi(drv)
        }).catch(() => {
          if (!ctx.isDisposed() && driverPill) driverPill.textContent = 'DirectShow: N/A'
        })
      }

      refreshNetworkAdvice()

      return () => {
        disposed = true
        document.removeEventListener('click', onDocClick)
      }
    },
    mountStageBar(container, ctx) {
      container.innerHTML =
        '<span class="dim live-tap-hint">LMB: Focus / Drag Auto-Track &middot; RMB Drag: Gimbal</span>'
        + '<div class="wc-obs-inline">'
        + '<input type="text" class="wc-obs-url" readonly value="Start Webcam for OBS MPEG-TS URL" aria-label="OBS local stream URL">'
        + '<button type="button" class="wc-copy-obs" disabled>Copy OBS URL</button>'
        + '</div>'

      obsInput = container.querySelector('.wc-obs-url')
      copyObsBtn = container.querySelector('.wc-copy-obs')
      copyObsBtn.onclick = async () => {
        if (!currentObsUrl) return
        try {
          if (window.luna?.copyText) await window.luna.copyText(currentObsUrl)
          else await navigator.clipboard.writeText(currentObsUrl)
          ctx.setNote('Copied OBS stream URL to clipboard.')
        } catch {
          ctx.setNote('Could not copy URL.')
        }
      }
    },
    onStatus(status) {
      const active = status.webcamActive === true
      if (wakeBtn) wakeBtn.disabled = !active
      if (active && !lastWebcamActive && liveApi?.driverStatus) {
        void liveApi.driverStatus().then((drv) => applyDriverUi(drv)).catch(() => {})
      }
      lastWebcamActive = active
      currentObsUrl = status.obsStreamUrl || null
      if (obsInput && copyObsBtn) {
        if (currentObsUrl) {
          obsInput.value = currentObsUrl
          copyObsBtn.disabled = false
        } else {
          obsInput.value = 'Start Webcam for OBS MPEG-TS URL'
          copyObsBtn.disabled = true
        }
      }
    },
  })
}
