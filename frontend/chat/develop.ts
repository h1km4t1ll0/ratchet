import type { Workspace } from '../app/workspace.js'
import type { DevelopmentInfo, Mission } from '../types.js'
import { Refusal } from '../app/client.js'
import { showMissionProgress } from '../app/hex-viewer.js'
import { locale, tr } from '../i18n.js'
import { icon } from '../art.js'
import { h } from '../controls.js'
import { required, find, errorMessage } from '../dom.js'
import { outcome } from './develop-review.js'
import { bridgeSetup, missionForm, pinned } from './develop-form.js'
import { developmentPanel, headline, patchSummary } from './develop-panel.js'
import { missionBookmark, missionDigest, offerMissionLink } from './develop-bookmark.js'
import { advances, callLimit, canRecheck, evidence, focusedSteps, follows, matches, phases, reconnect, terminal,
  proofLabel, validInfo, type Scope } from './develop-status.js'

const unavailable = () => tr('Mission details changed. Reopen to check the latest status.')

function tokens({ meteredCalls: measured, reportedTokens: count, callsUsed: calls }: NonNullable<Mission['task']>) {
  if (!measured || !calls || !Number.isInteger(measured) || measured < 1 || measured > calls ||
      count == null || !Number.isSafeInteger(count) || count < 0 || count > measured * 0xffffffff) return ''
  const partial = measured < calls ? ` (${measured} / ${calls} ${tr('Attempts')})` : ''
  return `<span>${tr('Reported tokens')} · ${h(count.toLocaleString(locale))}${partial}</span>`
}

function stopReason(reason: Mission['reason'], proofMemory?: true) {
  if (proofMemory) return tr('Docker ran out of memory during the Rattle proof. Increase Docker memory before retrying verification.')
  switch (reason) {
    case 'cancelled': return tr('Mission cancelled.')
    case 'setup': return tr('Mission setup failed.')
    case 'proof': return tr('Rattle verification failed. Check the host log before starting another mission.')
    case 'tests': return tr('The offline engine tests failed.')
    case 'review': return tr('The proposal did not pass review.')
    case 'interrupted': return tr('The mission was interrupted.')
    default: return ''
  }
}

function welcomeStatus(m: Mission) {
  if (m.stage !== 'stopped' || !m.reason || m.verificationInterrupted) return headline(m)
  if (m.reason === 'proof' || m.reason === 'tests' || (m.reason === 'setup' && m.canRecheck))
    return tr('Verification failed')
  return stopReason(m.reason) || headline(m)
}

function stopped({ reason, log, verificationInterrupted, proofMemory }: Mission, tenant: string) {
  const label = verificationInterrupted
    ? tr('The bridge disconnected during verification. The reviewed change is saved.')
    : stopReason(reason, proofMemory)
  if (!label) return ''
  // Accept a single draft identifier. The workspace belongs to this login.
  const path = reason === 'proof' && typeof tenant === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(tenant) &&
    typeof log === 'string' && /^draft-[a-zA-Z0-9_-]{1,64}$/.test(log)
    ? `<code dir="ltr">build/chat-develop/${h(tenant)}/${h(log)}/checks.log</code>` : ''
  return `<div class="develop-stop"><strong>${h(label)}</strong>${path}</div>`
}

function checks(m: Mission, paused: boolean) {
  const states = m.focused ? focusedSteps(m, paused) : evidence(m, paused)
  if (!states) return ''
  const proof = !paused && proofLabel(m)
  const detail = (key: string) => key === 'proof' && proof ? `<div class="develop-proof-step">${h(proof)}</div>` : ''
  const labels = { implement: tr('Implementer'), review: m.focused ? tr('Reviewer') : tr('Model review'),
    proof: tr('Rattle proof and verdict'), tests: tr('Offline engine tests') }
  const results = {
    saved: tr('Saved'), approved: tr('Approved'), rejected: tr('Rejected'), passed: tr('Passed'), working: tr('Working'),
    failed: tr('Error'), stopped: tr('Stopped'), pending: tr('Pending'), unknown: tr('Not confirmed'),
  }
  if ('implement' in states) {
    const step = (key: keyof typeof labels, glyph: string, calls?: number) => {
      const state = states[key]
      const symbol = { saved: 'check', approved: 'check', passed: 'check', rejected: 'close', failed: 'close',
        stopped: 'stop', unknown: 'minus', pending: glyph, working: glyph }[state]
      const attempts = calls === undefined ? '' : `<small title="${h(tr('Model attempts'))}">${calls} / 2</small>`
      const current = state === 'working' ? ' aria-current="step"' : ''
      return `<li data-check="${key}" data-state="${state}"${current}>${icon(symbol, 15)}
        <span>${h(labels[key])}</span>${attempts}<b>${h(results[state])}</b>${detail(key)}</li>`
    }
    const workers = m.task?.workerCalls
    return `<ol class="develop-steps">${step('implement', 'edit', workers?.[3])}${step('review', 'eye', workers?.[4])}
      ${step('proof', 'shield')}${step('tests', 'terminal')}</ol>`
  }
  const row = (key: keyof typeof states, glyph: string) => {
    const state = states[key]
    return `<li data-check="${key}" data-state="${state}">${icon(glyph, 15)}
      <span>${h(labels[key])}</span><b>${h(results[state])}</b>${detail(key)}</li>`
  }
  return `<ul class="develop-checks">${row('review', 'model')}${row('proof', 'shield')}${row('tests', 'terminal')}</ul>`
}

function progress(m: Mission, tenant: string, paused = false) {
  const count = m.task?.completed ?? 0
  const calls = m.task?.callsUsed
  const usage = terminal(m) || paused ? tr('Usage is from the original mission.')
    : tr('Rechecking a saved change. Usage is from the original mission.')
  const results = checks(m, paused)
  const label = h(tr('Agent phases'))
  const restored = m.restored && !m.verificationInterrupted ? `<p class="develop-restored">${icon('history', 15)}${h(tr('Recovered from a previous connection. Nothing was restarted.'))}</p>` : ''
  return `${restored}<div class="develop-head">
    <span class="hex" aria-hidden="true" data-pose="${m.stage === 'ready' ? 'found' : 'ready'}"></span>
    <div><h3${m.stage === 'ready' ? ' class="good"' : ''}>${h(paused ? tr('Waiting for an update') : headline(m))}</h3>
      ${m.focused ? `<span class="develop-focused">${h(tr('Focused'))}</span>` :
        `<span>${label} · ${count} / ${phases(m)}</span>`}
      ${calls == null ? '' : `<span>${tr('Model attempts')} · ${calls} / ${callLimit(m)}</span>`}
      ${m.task ? tokens(m.task) : ''}</div>
    </div>${results || `<progress aria-label="${label}" max="${phases(m)}" value="${count}"></progress>`}
    ${m.recheck ? `<p>${h(usage)}</p>` : ''}
    ${m.stage === 'stopped' ? stopped(m, tenant) : ''}`
}

export function development(app: Workspace, readOnly: () => boolean, leaveTask: () => void) {
  const bookmark = missionBookmark(app, readOnly, open)
  const panel = developmentPanel(app.modal, () => bookmark.present(), bookmark.entry)

  // Dismissing a dialog cannot withdraw an already sent start. Reopening
  // while it is in flight offers a status read, never a second submission.
  let sending = false
  function invite(digest: string) {
    const { modal, user, chatId } = app
    const hash = location.hash
    panel.close()
    if (readOnly()) return app.notice(tr('Read only'))
    app.dialog(tr('Hex development'),
      `<p id="followHint">${h(tr('Check the status of this mission. Nothing will restart and no model calls will be made.'))}</p>
        <button type="button" class="primary" data-follow aria-describedby="followHint">
          ${icon('route', 17)}${h(tr('Show progress'))}</button>`)
    const follow = required<HTMLButtonElement>('[data-follow]', modal)
    const current = () => user === app.user && app.page === 'chat' && chatId === app.chatId && hash === location.hash
    const declined = () => {
      if (!modal.open && modal.contains(follow) && current()) history.replaceState(null, '', '#/chats/' + chatId)
    }
    modal.addEventListener('close', declined, { once: true })
    follow.onclick = event => {
      if (!event.isTrusted || !modal.open || !modal.contains(follow) || !current() || readOnly()) return
      if (app.pending) return app.notice(tr('Finish the current task first'))
      modal.removeEventListener('close', declined)
      modal.close()
      open({ digest })
    }
  }

  function open(expected?: string | { digest: string }, previousRun?: string) {
    const { user, chatId: id, modal, api } = app
    const composer = find<HTMLTextAreaElement>('#compose textarea')
    let hash = location.hash
    // The mobile sidebar makes main inert. Only an existing status read
    // can continue behind it. A chat transition makes the view itself inert.
    const allowed = (monitor = false) => app.user === user && user?.authenticated && user.role === 'admin' && !readOnly() &&
      !document.body.classList.contains('locked') && app.page === 'chat' && app.chatId === id &&
      hash === location.hash && !!composer?.isConnected &&
      (!composer.closest('[inert]') || (monitor && composer.closest('[inert]')?.matches('main') === true))
    if (!composer || !allowed() || modal.open || panel.focus()) return
    const draft = composer.value
    let edited: string | undefined
    leaveTask()
    const root = document.createElement('section')
    root.id = 'develop'
    function consumeLink() {
      if (typeof expected !== 'object' || !allowed()) return
      hash = '#/chats/' + id
      history.replaceState(null, '', hash)
    }
    if (expected) {
      modal.querySelector('#develop')?.remove()
      panel.dock(root, consumeLink)
      bookmark.entry()
    } else {
      app.dialog(tr('Develop with Hex'), '')
      modal.append(root)
    }
    const active = () => allowed() && ((modal.open && modal.contains(root)) || panel.contains(root))
    const unconfirmed = tr('Start unconfirmed. Check status before trying again.')

    function message(content: string, retry = false) {
      bookmark.present()
      panel.activity(tr('Check status'), false)
      panel.elapsed()
      root.innerHTML = `<div role="status">${content}</div>`
      if (retry) {
        root.insertAdjacentHTML('beforeend', `<button type="button" class="secondary">${icon('refresh')}${tr('Check status')}</button>`)
        const check = required<HTMLButtonElement>('button', root)
        check.onclick = async () => {
          if (check.hasAttribute('aria-busy') || !active() || !root.contains(check)) return
          check.setAttribute('aria-disabled', 'true')
          check.setAttribute('aria-busy', 'true')
          try { await load(previousRun) }
          finally {
            check.removeAttribute('aria-busy')
            check.removeAttribute('aria-disabled')
          }
        }
      }
    }

    const configure = bridgeSetup(root, user.tenant, draft, active, app.notice)
    function setup() {
      configure(unavailable(), () => load(previousRun))
    }

    function changed() {
      if (typeof expected !== 'object') bookmark.forget(id, expected)
      message(h(unavailable()))
    }

    async function load(previous?: string, recover?: Scope, retry = false) {
      if (!active()) return
      if (!root.querySelector('[aria-busy="true"]')) message(h(tr('Checking availability…')))
      const unknown = retry ? tr('Retry unconfirmed. Check status before trying again.') : unconfirmed
      let info: DevelopmentInfo
      try {
        info = await api('developInfo', { id })
      } catch (error) {
        if (!active()) return
        if (recover) return message(h(unknown), true)
        if (error instanceof Refusal && /bridge offline|Codex disconnected/i.test(error.reason)) return setup()
        return message(h(errorMessage(error)), true)
      }
      if (!active()) return
      if (!validInfo(info)) return changed()
      const m = info.current
      if (recover && (retry ? !follows(m, recover) : !m || !matches(m, recover))) return message(h(unknown), true)
      // A replacement bridge can see the tenant lock before it can verify
      // the result. Keep the link or bookmark until we can check its owner.
      if (!m && info.busy) {
        if (sending) return message(h(unconfirmed), true)
        if (!expected) return message(h(tr('Another mission is running.')), true)
        // Keep the focused control in place on an unchanged response.
        if (root.querySelector('[data-waiting]')) return
        return message(`<div class="develop-head" data-waiting>
          <span class="hex" aria-hidden="true"></span>
          <div><h3>${h(tr('Waiting for an update'))}</h3>
            <span>${h(tr('The workspace is busy. Check again in a moment. This won’t start a new mission.'))}</span>
          </div></div>`, true)
      }
      if (expected) {
        if (!m) return changed()
        const run = m.restoredFrom ?? m.run
        if (typeof expected === 'string') {
          if (run !== expected) return changed()
        } else {
          const digest = await missionDigest(user.tenant, id, run)
          if (!active()) return
          if (!digest || digest !== expected.digest) return changed()
          // A login challenge reloads the document. Keep the link until the
          // host and the browser have both confirmed which result it names.
          consumeLink()
        }
      }
      if (!m) bookmark.forget(id)
      if (m && (m.run !== previous || !terminal(m))) return watch(m, retry ? recover : undefined)
      if (sending) return message(h(unconfirmed), true)
      if (info.busy) return message(h(tr('Another mission is running.')), true)
      edit(info)
    }

    function edit(info: DevelopmentInfo) {
      const missionOnly = app.state.config.provider !== 'codex'
      const { start, goal, selection } = missionForm(root, info, missionOnly, draft, edited)
      start.onclick = async event => {
        if (!event.isTrusted || !active() || !root.contains(start) || start.disabled || sending) return
        const scope = selection()
        if (!scope) return
        // Keep only text inside this dialog. A refresh obtains a new token,
        // revision and file list and requires a fresh selection.
        edited = goal.value
        if (missionOnly !== (app.state.config.provider !== 'codex')) return load(previousRun)
        sending = start.disabled = true
        // Keep the dialog in place. If it shrinks on pointer-up, a second
        // click lands on the backdrop and hides the pending mission.
        goal.readOnly = true
        for (const group of root.querySelectorAll('fieldset')) group.disabled = true
        start.setAttribute('aria-busy', 'true')
        start.textContent = tr('Preparing the mission')
        try {
          const mission = await api('developStart', {
            id, token: scope.run, base: scope.base, files: scope.files, input: scope.goal, confirmed: true,
            ...(missionOnly ? { provider: 'codex' } : {}),
            ...(scope.focused ? { focused: true } : {}),
          })
          if (!matches(mission, scope)) return load(undefined, scope)
          if (!active()) {
            if (user === app.user) bookmark.remember(id, mission.run)
            return
          }
          watch(mission)
        } catch (error) {
          if (!active()) return
          if (!(error instanceof Refusal)) return load(undefined, scope)
          if (/bridge offline|Codex disconnected/i.test(error.reason)) return setup()
          // Both refusals happen before a worker can start. Refresh only
          // the available scope, never resubmit a goal or replay consent.
          if (error.reason === 'Review and confirm the current development request.' ||
              error.reason === 'Review the current source revision and confirm again.') return load(previousRun)
          message(h(error.message), true)
        } finally {
          sending = false
        }
      }
    }

    function offerRecheck(m: Mission, actions: HTMLElement) {
      if (!canRecheck(m)) return
      // Give the saved change the fixed action slot. Starting over remains
      // available after the original goal, file scope and base revision.
      const fresh = required('button', actions)
      fresh.classList.add('develop-new')
      actions.before(fresh)
      actions.classList.add('develop-recheck')
      actions.innerHTML = `<p id="recheckHint">${tr('Reuse the reviewed change. No new Codex calls.')}</p>
        <button type="button" class="primary" aria-describedby="recheckHint">
          ${icon('refresh', 16)}${tr('Retry verification')}</button>`
      const retry = required<HTMLButtonElement>('button', actions)
      retry.onclick = async event => {
        if (!event.isTrusted || sending || retry.disabled || !root.contains(retry) || !active()) return
        sending = retry.disabled = true
        message(h(tr('Verifying…')))
        try {
          const next = await api('developRecheck', { id, run: m.run, confirmed: true })
          if (!follows(next, m)) return load(undefined, m, true)
          if (!active()) {
            if (user === app.user) bookmark.remember(id, next.run, m.restoredFrom ?? m.run)
            return
          }
          watch(next, m)
        } catch (error) {
          if (!active()) return
          if (!(error instanceof Refusal)) return load(undefined, m, true)
          message(h(error.message), true)
        } finally {
          sending = false
        }
      }
    }

    function watch(first: Mission, original?: Scope) {
      expected = undefined
      panel.dock(root)
      root.scrollTop = 0
      bookmark.remember(id, first.restoredFrom ?? first.run)
      root.innerHTML = `<details class="develop-scope">
          <summary>${icon('route', 16)}<span class="develop-goal" dir="auto">${h(first.goal)}</span></summary>
          <div class="develop-files">${h(tr('Allowed files'))}
            ${first.files.map(path => `<code>${h(path)}</code>`).join('')}</div>
          ${pinned(first.base)}
        </details>
        <div role="status"></div><div class="develop-warning" role="alert"></div>
        <div data-patch></div><div class="hex-progress"></div>
        <div class="develop-result"></div>
        <div class="develop-actions"><button type="button" class="secondary">${icon('stop', 16)}${tr('Stop')}</button></div>`
      const status = required('[role=status]', root)
      const patch = required('[data-patch]', root)
      let patchMarkup = ''
      const phases = required('.hex-progress', root)
      const warning = required('[role=alert]', root)
      const stop = required<HTMLButtonElement>('.develop-actions button', root)
      void offerMissionLink(root, app, first.restoredFrom ?? first.run, active)
      const stopLabel = stop.innerHTML
      let sample = first, epoch = 0, timer: number, failures = 0, paused = false
      // The retry can start before its first receipt arrives. Retain the
      // reviewed snapshot for validation only, without inventing a report.
      const previous = () => !sample.task && original?.task?.workerUsage ? { ...sample, task: original.task } : sample
      // Reading innerHTML back normalizes SVG tags. Compare the original
      // markup so a poll with no changes keeps the live region intact.
      let rendered = ''
      function updateStatus(waiting: boolean) {
        showMissionProgress(phases, sample, waiting)
        const title = waiting ? tr('Waiting for an update') : welcomeStatus(sample)
        panel.activity((!waiting && proofLabel(sample)) || title, !terminal(sample), sample.stage === 'ready')
        const html = progress(sample, user.tenant, waiting)
        if (rendered === html) return
        rendered = html
        status.innerHTML = html
        bookmark.present({ id, run: sample.restoredFrom ?? sample.run, title,
          scope: sample.files.length === 1 ? sample.files[0] : tr('Allowed files') + ' · ' + sample.files.length })
      }
      function show(m: Mission) {
        sample = m
        failures = 0
        if (paused) stop.innerHTML = stopLabel
        paused = false
        const summary = patchSummary(m)
        if (summary !== patchMarkup) {
          patch.innerHTML = summary
          patchMarkup = summary
        }
        panel.elapsed(m.elapsedSeconds)
        const late = m.workerDelayed === true && !terminal(m) && m.stage !== 'stopping'
        updateStatus(late)
        const note = late ? tr('No update from the worker for 30 seconds. The mission may still be running.') : ''
        if (warning.textContent !== note) warning.textContent = note
        if (terminal(m)) {
          const result = required('.develop-result', root)
          outcome(m, result, active, app.notice)
          if (m.stage === 'ready') panel.review()
          bookmark.entry()
          const actions = required('.develop-actions', root)
          actions.innerHTML = `<button type="button" class="secondary">${icon('plus', 16)}${tr('New mission')}</button>`
          required('button', actions).onclick = () => {
            if (!active() || modal.open || !root.contains(actions)) return
            panel.close()
            open(undefined, m.run)
          }
          offerRecheck(m, actions)
          return
        }
        stop.disabled = m.stage === 'stopping'
        timer = window.setTimeout(() => refresh(false), 1200)
      }
      const watching = () => allowed(true) && panel.contains(root) && root.contains(stop)
      async function refresh(cancel: boolean) {
        if (!watching() || (cancel && (!active() || stop.disabled))) return
        const ticket = ++epoch
        clearTimeout(timer)
        if (cancel) stop.disabled = true
        const current = () => watching() && ticket === epoch
        try {
          const next = await api(cancel ? 'developStop' : 'developStatus', { id, run: first.run })
          if (!current()) return
          if (!advances(next, previous())) return changed()
          show(next)
        } catch {
          if (!current()) return
          if (cancel || ++failures >= 2) {
            // A missing Stop response is ambiguous. Only an explicit status
            // lookup can enable another control, never a delayed timer.
            paused = true
            updateStatus(true)
            panel.activity(tr('Check status'), true)
            warning.textContent = cancel ? tr('Stop unconfirmed. Check the mission status before trying again.')
              : tr('Live updates paused. Check the connection to resume.')
            stop.innerHTML = icon('refresh', 16) + h(tr('Check status'))
            stop.disabled = false
            return
          }
          // Preserve the last confirmed counters and expanded phases while offline.
          updateStatus(true)
          warning.textContent = tr('Task updates unavailable. Retrying…')
          stop.disabled = sample.stage === 'stopping'
          timer = window.setTimeout(() => refresh(false), 2000)
        }
      }
      stop.onclick = async event => {
        if (!event.isTrusted || !active() || !root.contains(stop) || stop.disabled) return
        if (!paused) return refresh(true)
        stop.disabled = true
        const checkLabel = stop.innerHTML
        stop.textContent = tr('Checking availability…')
        const keepPaused = () => {
          if (!watching()) return
          stop.innerHTML = checkLabel
          stop.disabled = false
        }
        let info: DevelopmentInfo
        try {
          info = await api('developInfo', { id })
        } catch {
          return keepPaused()
        }
        if (!watching()) return
        if (validInfo(info) && info.busy && info.current === null) return keepPaused()
        const next = reconnect(info, previous())
        if (!next) return changed()
        show(next)
      }
      show(first)
    }

    void load(previousRun)
  }
  const { session, paint, showDevelopment, entry } = bookmark
  return { open: () => open(), invite, session, paint, showDevelopment, entry, close: panel.close, forget: bookmark.forget }
}
