'use strict'

// This script runs before the stylesheet and body. A reload needs the original private link.
;(() => {
  const key = location.hash.slice(1)
  history.replaceState(null, '', location.pathname)
  document.addEventListener('DOMContentLoaded', start, { once: true })

  function start() {
    const el = id => document.getElementById(id)
    const pause = el('pause')
    const scale = el('scale')
    const full = el('full')
    const viewport = el('viewport')
    const control = el('control')
    const controlLabels = new Map([
      ['hex', 'Hex can request steps · Type /takeover in the terminal'],
      ['local', 'Local control · Hex paused'],
      ['unattended', 'Hex can request steps'],
      ['paused', 'Hex paused'],
    ])
    let frame = el('frame')
    let request, pollTimer, expiryTimer
    let nextPoll = 0
    let leaving = false
    const lifetime = 4000
    const states = {
      waiting: ['Waiting', 'Waiting for the browser', 'The preview will appear when Hex sends a frame.'],
      live: ['Live'],
      stale: ['Stale', 'Waiting for a fresh frame', 'The previous image expired. Checking for an update.'],
      paused: ['Paused', 'Preview paused', 'Pausing the preview leaves browser control unchanged.'],
      lost: ['Offline', 'Connection lost', 'Check that the browser session is still running, then retry.'],
      invalid: ['Locked', 'Private link required', 'Open the full viewer link from the terminal that started this session.'],
    }

    function discard(image) {
      if (image.hasAttribute('src')) URL.revokeObjectURL(image.src)
      image.removeAttribute('src')
    }

    function show(state) {
      clearTimeout(expiryTimer)
      const live = state === 'live'
      if (!live) {
        viewport.hidden = true
        discard(frame)
        el('size').textContent = ''
        control.textContent = ''
      }
      if (document.body.dataset.state === state) return
      document.body.dataset.state = state
      const [label, heading, detail] = states[state]
      el('status').textContent = label
      el('empty').hidden = live
      el('retry').hidden = state !== 'lost'
      if (!live) {
        el('heading').textContent = heading
        el('detail').textContent = detail
      }
      pause.disabled = state === 'lost' || state === 'invalid'
      pause.classList.toggle('toggled', state === 'paused')
      pause.querySelector('span').textContent = state === 'paused' ? 'Resume' : 'Pause'
      scale.disabled = !live
    }

    function active() {
      return !leaving && !document.hidden && !['lost', 'invalid', 'paused'].includes(document.body.dataset.state)
    }

    function schedule() {
      clearTimeout(pollTimer)
      if (!request && active())
        pollTimer = setTimeout(poll, Math.max(0, Math.ceil(nextPoll - performance.now())))
    }

    function interrupt(state) {
      clearTimeout(pollTimer)
      request?.abort()
      show(state)
    }

    async function poll() {
      if (request || !active()) return
      const start = performance.now()
      if (start < nextPoll) return schedule()
      nextPoll = start + 1000
      request = new AbortController()
      const { signal } = request
      const timeout = setTimeout(() => {
        if (!signal.aborted) interrupt('lost')
      }, 5000)
      let candidate
      try {
        const response = await fetch('/frame', {
          cache: 'no-store', credentials: 'omit', redirect: 'error', mode: 'same-origin',
          referrerPolicy: 'no-referrer', headers: { Authorization: 'Bearer ' + key }, signal,
        })
        if (signal.aborted || !active()) return
        if (response.status === 401 || response.status === 403) return show('invalid')
        if (response.status === 204)
          return show(document.body.dataset.state === 'waiting' ? 'waiting' : 'stale')
        const age = response.headers.get('X-Frame-Age-Ms')
        if (response.status !== 200 || response.headers.get('Content-Type')?.split(';')[0] !== 'image/jpeg' ||
            age === null || !/^\d+$/.test(age)) return show('lost')
        // Include transfer and decode time so a delayed response cannot revive an old capture.
        const expires = start + lifetime - Number(age)
        if (expires <= performance.now()) return show('stale')
        const data = await response.blob()
        if (signal.aborted || !active()) return
        if (data.size < 1 || data.size > 524288) return show('lost')
        candidate = frame.cloneNode(false)
        candidate.src = URL.createObjectURL(data)
        await candidate.decode()
        if (signal.aborted || !active()) return
        const remaining = expires - performance.now()
        if (remaining <= 0) return show('stale')
        frame.replaceWith(candidate)
        discard(frame)
        frame = candidate
        candidate = undefined
        el('size').textContent = frame.naturalWidth + ' × ' + frame.naturalHeight
        const label = controlLabels.get(response.headers.get('X-Browser-Control')) || ''
        if (control.textContent !== label) control.textContent = label
        viewport.hidden = false
        show('live')
        expiryTimer = setTimeout(() => show('stale'), remaining)
      } catch {
        if (!signal.aborted) show('lost')
      } finally {
        if (candidate) discard(candidate)
        clearTimeout(timeout)
        request = undefined
        schedule()
      }
    }

    function resume() {
      show('waiting')
      schedule()
    }
    pause.onclick = () => document.body.dataset.state === 'paused' ? resume() : interrupt('paused')
    el('retry').onclick = () => {
      resume()
      pause.focus()
    }
    function visibility() {
      if (active()) schedule()
      else if (['live', 'waiting', 'stale'].includes(document.body.dataset.state)) interrupt('waiting')
    }
    document.addEventListener('visibilitychange', visibility)
    window.addEventListener('pagehide', () => { leaving = true; visibility() })
    window.addEventListener('pageshow', () => { leaving = false; visibility() })
    window.addEventListener('offline', () => { if (active()) interrupt('lost') })

    function label(button, toggled, title) {
      button.classList.toggle('toggled', toggled)
      button.title = title
      button.setAttribute('aria-label', title)
    }
    scale.onclick = () => {
      const actual = viewport.classList.toggle('actual')
      const title = actual ? 'Fit to window' : 'Actual size'
      label(scale, actual, title)
      scale.querySelector('span').textContent = title
      viewport.scrollTo(0, 0)
    }
    if (document.fullscreenEnabled) {
      full.hidden = false
      full.onclick = async () => {
        try {
          if (document.fullscreenElement) await document.exitFullscreen()
          else await document.documentElement.requestFullscreen()
        } catch { /* The browser may disallow full screen in an embedded tab. */ }
      }
      document.addEventListener('fullscreenchange', () => {
        const expanded = !!document.fullscreenElement
        label(full, expanded, expanded ? 'Exit full screen' : 'Full screen')
      })
    }
    if (key.length !== 64 || !/^[0-9a-f]{64}$/.test(key)) return show('invalid')
    pause.disabled = false
    schedule()
  }
})()
