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
    const permission = el('permission')
    const countdown = el('remaining')
    const controlLabels = new Map([
      ['hex', 'Hex can request steps · Type /takeover in the terminal'],
      ['shared', 'Profile shared · Type /takeover in the terminal'],
      ['expired', 'Share expired · Check the terminal'],
      ['local', 'Local control · Hex paused'],
      ['unattended', 'Hex can request steps'],
      ['paused', 'Hex paused'],
    ])
    let frame = el('frame')
    let request, pollTimer, expiryTimer, countdownTimer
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

    function showControl(mode, duration, start, wall) {
      clearTimeout(countdownTimer)
      let timer = ''
      if (mode === 'shared') {
        // Include fetch and decode delays. A hung poll cannot keep this label alive.
        const elapsed = Math.max(performance.now() - start, Date.now() - wall)
        const left = Number(duration) - elapsed
        if (!/^[1-9]\d{0,5}$/.test(duration) || Number(duration) > 300000 || !(left > 0)) {
          mode = 'expired'
        } else {
          const seconds = Math.ceil(left / 1000)
          timer = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0') + ' left'
          countdownTimer = setTimeout(() => showControl(mode, duration, start, wall),
            Math.ceil(left - (seconds - 1) * 1000))
        }
      }
      const label = controlLabels.get(mode) || ''
      if (permission.textContent !== label) permission.textContent = label
      if (countdown.textContent !== timer) countdown.textContent = timer
      control.hidden = !label
    }

    function show(state) {
      clearTimeout(expiryTimer)
      const live = state === 'live'
      if (!live) {
        viewport.hidden = true
        discard(frame)
        el('size').textContent = ''
        showControl()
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
      const wall = Date.now()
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
        showControl(response.headers.get('X-Browser-Control'), response.headers.get('X-Browser-Remaining-Ms'), start, wall)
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
