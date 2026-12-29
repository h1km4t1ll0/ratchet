'use strict'

// Only this viewer fetches the private snapshot. Chat gets a separate, one-run channel.
window.shareHexProgress = (() => {
  const origin = 'http://127.0.0.1:7341'
  if (window !== window.top || location.protocol !== 'http:' || location.hostname !== '127.0.0.1' ||
      location.origin === origin || !window.crypto?.randomUUID || !window.MessageChannel) return

  const button = document.getElementById('shareStatus')
  const label = button.querySelector('span')
  const note = document.getElementById('shareNote')
  const hint = 'Share phases, checks and usage only.'
  const reviews = ['requested', 'checking', 'repairing', 'approved', 'rejected']
  let mission = ''
  let connection
  let latest

  // Build a fresh allowlist. Even the plan and file names stay in this tab.
  function status(run) {
    const task = run.task || {}
    const focused = run.focused === true
    const completed = task.completed ?? 0
    const calls = task.callsUsed ?? 0
    if (!validProfile(run) || !validCount(completed) || completed > 4 || !validCount(calls) || calls > 16 ||
        (task.callLimit != null && task.callLimit !== (focused ? 4 : 16))) return 'offline'
    const metered = validUsage(task) ? task.meteredCalls : 0
    const workers = workerUsage(task, focused) ? task.workerCalls.slice() : null
    if (focused && run.task && (!workers || workers[4] > workers[3] ||
        (task.reviewState === 'approved' && !workers[4]))) return 'offline'
    const usage = workers && calls > 0 && phaseTokens(task, focused) &&
      task.phaseUsage.every((row, i) => row.callsUsed > 0 || (i >= completed && task.staged !== i + 1))
      ? task.phaseUsage.map(({ callsUsed, meteredCalls, reportedTokens }) => ({ callsUsed, meteredCalls, reportedTokens }))
      : null
    return {
      ...(focused ? { focused: true } : {}),
      stage: run.stage,
      mode: run.mode,
      completed,
      partner: task.partner === 3 ? 3 : 0,
      staged: task.staged === 3 ? 3 : 0,
      review: reviews.includes(task.reviewState) ? task.reviewState : '',
      calls,
      metered,
      tokens: metered ? task.reportedTokens : 0,
      workers,
      usage,
      check: run.checkStage === 'prepare' || checks.has(run.checkStage) ? run.checkStage : '',
    }
  }

  function stop(message = hint) {
    if (connection) {
      clearInterval(connection.timer)
      if (!connection.port && !connection.chat.closed)
        connection.chat.postMessage({ type: 'ratchet-hex-withdraw/1', id: connection.id }, origin)
      connection.port?.postMessage('disconnect')
      connection.port?.close()
      connection = undefined
    }
    label.textContent = 'Show in Ratchet'
    delete button.dataset.sharing
    button.disabled = latest === 'offline'
    note.textContent = message
  }

  function offer() {
    if (!connection) return
    const { chat, id, deadline } = connection
    if (chat.closed) return stop()
    if (Date.now() >= deadline) return stop('Connection timed out. Try opening Ratchet again.')
    chat.postMessage({ type: 'ratchet-hex-offer/1', id }, origin)
  }

  function publish() {
    if (!connection?.port) return
    // A viewer can outlive a web deployment. Older tabs accept totals only.
    const packet = latest === 'offline' ? latest : { ...latest }
    if (!connection.phaseUsage && packet !== 'offline') delete packet.usage
    connection.port.postMessage(packet)
    const state = latest === 'offline' ? 'offline' : 'connected'
    if (button.dataset.sharing === state) return
    button.dataset.sharing = state
    note.textContent = state === 'offline' ? 'Updates paused. Waiting for Hex.'
      : 'Sharing with Ratchet. Keep this tab open.'
  }

  button.onclick = () => {
    if (connection) return stop()
    if (!mission || latest === 'offline') return
    const chat = window.open(origin + '/', '_blank')
    if (!chat) return stop('Allow pop-ups to open Ratchet, then try again.')
    connection = { chat, focused: latest.focused, id: crypto.randomUUID(), deadline: Date.now() + 120000,
      timer: setInterval(offer, 500) }
    button.dataset.sharing = 'pending'
    label.textContent = 'Disconnect'
    note.textContent = 'Choose Show progress in Ratchet.'
  }

  window.addEventListener('message', event => {
    if (!connection || connection.port || event.source !== connection.chat || event.origin !== origin ||
        event.data?.id !== connection.id) return
    if (event.data.type === 'ratchet-hex-decline/1' || Date.now() >= connection.deadline ||
        connection.chat.closed) return stop()
    if (event.data.type !== 'ratchet-hex-accept/1' || event.ports.length !== 1) return
    clearInterval(connection.timer)
    connection.phaseUsage = event.data.phaseUsage === true
    const port = connection.port = event.ports[0]
    if (connection.focused && event.data.focused !== true)
      return stop('This tab needs a newer Ratchet version to show focused missions.')
    port.onmessage = event => {
      if (connection?.port === port && event.data === 'disconnect') stop()
    }
    publish()
  })

  window.addEventListener('pagehide', () => stop())
  return (run, offline) => {
    const identity = run && run.branch.startsWith('hex/') && validDraft(run.branch.slice(4)) &&
      typeof run.base === 'string' && run.base
      ? JSON.stringify([run.branch, run.started, run.base, run.focused, run.recheckOf]) : ''
    latest = !identity || offline ? 'offline' : status(run)
    button.hidden = note.hidden = !identity
    if (identity !== mission || connection?.chat.closed) stop()
    mission = identity
    button.disabled = !connection && latest === 'offline'
    publish()
  }
})()
