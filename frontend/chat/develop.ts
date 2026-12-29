import type { Workspace } from '../app/workspace.js'
import type { DevelopmentInfo, Mission } from '../types.js'
import { Refusal } from '../app/client.js'
import { showMissionProgress } from '../app/hex-viewer.js'
import { locale, tr } from '../i18n.js'
import { icon } from '../art.js'
import { h, ib } from '../controls.js'
import { required, find, errorMessage } from '../dom.js'
import { selectQuantity } from '../hex/event-result.js'
import { missionForm, pinned } from './develop-form.js'
import { developmentPanel } from './develop-panel.js'
import { missionBookmark } from './develop-bookmark.js'
import { advances, callLimit, canRecheck, evidence, focusedSteps, follows, matches, phases, reconnect, terminal,
  validInfo, type Scope } from './develop-status.js'

const unavailable = () => tr('Mission details changed. Reopen to check the latest status.')

function headline({ stage, task, checkStage, recheck, focused }: Mission) {
  if (stage === 'ready') return tr('Rattle checks passed')
  if (stage === 'stopped') return tr('Stopped')
  if (stage === 'stopping') return tr('Stopping…')
  if (stage === 'starting' && recheck) return tr('Verifying…')
  if (stage === 'applying') return tr('Preparing the patch')
  if (stage === 'verifying') {
    if (focused && (checkStage === 'proof' || checkStage === 'tests')) return tr('Checking the change')
    if (checkStage === 'proof') return tr('Rattle proof and verdict')
    if (checkStage === 'tests') return tr('Offline engine tests')
    if (checkStage === 'interface') return tr('Exporting Rattle interfaces')
    if (checkStage === 'setup') return tr('Preparing Rattle inputs')
    if (checkStage === 'prepare') return tr('Preparing the patch')
    return tr('Checking the change')
  }
  if (stage === 'starting' || !task) return tr('Preparing the mission')
  if (focused && task.reviewState === 'checking' && !task.workerCalls?.[4]) return tr('Checking the change')
  if (task.reviewState === 'checking') return tr('Reviewing the change')
  if (task.reviewState === 'repairing') return tr('Model review · Correction')
  if (focused) return tr('Preparing the patch')
  if (task.completed === 1 && task.partner === 3) return tr('Source researcher') + ' + ' + tr('Boundary researcher')
  return [tr('Planner'), tr('Source researcher'), tr('Boundary researcher'), tr('Implementer'), tr('Preparing the patch')][task.completed]
}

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
        <span>${h(labels[key])}</span>${attempts}<b>${h(results[state])}</b></li>`
    }
    const workers = m.task?.workerCalls
    return `<ol class="develop-steps">${step('implement', 'edit', workers?.[3])}${step('review', 'eye', workers?.[4])}
      ${step('proof', 'shield')}${step('tests', 'terminal')}</ol>`
  }
  const row = (key: keyof typeof states, glyph: string) => {
    const state = states[key]
    return `<li data-check="${key}" data-state="${state}">${icon(glyph, 15)}
      <span>${h(labels[key])}</span><b>${h(results[state])}</b></li>`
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

function previewText(text: unknown, limit: number): text is string {
  return typeof text === 'string' && text.length <= limit && !!text.trim() &&
    !/[\0\p{Cs}]/u.test(text) && new TextEncoder().encode(text).length <= limit
}

// The host compares ordinary files at the same path with renames disabled.
// Count only complete hunks. Lines of code can themselves start with +++ or ---.
function unifiedDiff({ files, diff }: Mission) {
  if (!previewText(diff, 128 * 1024) || !diff.endsWith('\n')) return
  const lines = diff.slice(0, -1).split('\n')
  const changed = new Set<string>()
  const rows: string[] = []
  let i = 0, added = 0, removed = 0
  while (i < lines.length) {
    const header = i
    const file = files.find(path => lines[i] === 'diff --git a/' + path + ' b/' + path)
    if (!file || changed.has(file)) return
    changed.add(file)
    i++
    if (lines[i]?.startsWith('index ')) i++
    if (lines[i++] !== '--- a/' + file || lines[i++] !== '+++ b/' + file) return
    // Keep the original text intact but display the repeated path only once.
    const prefix = lines.slice(header, i - 1).join('\n') + '\n+++ b/'
    rows.push(`<span class="diff-path"><span hidden>${h(prefix)}</span>${h(file)}\n</span>`)
    const before = added + removed
    while (i < lines.length && !lines[i].startsWith('diff --git ')) {
      const hunk = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@(?: |$)/.exec(lines[i])
      if (!hunk) return
      rows.push(`<span class="diff-hunk">${h(lines[i++])}\n</span>`)
      let old = Number(hunk[1] ?? 1), next = Number(hunk[2] ?? 1)
      while (i < lines.length && (old || next || lines[i].startsWith('\\'))) {
        const line = lines[i++]
        const mark = line[0]
        let kind = 'context'
        if (mark === '+') { next--; added++; kind = 'add' }
        else if (mark === '-') { old--; removed++; kind = 'remove' }
        else if (mark === ' ') { old--; next-- }
        else if (line === '\\ No newline at end of file') kind = 'note'
        else return
        if (old < 0 || next < 0) return
        rows.push(`<span class="diff-${kind}">${h(line).replaceAll('\r', '&#13;')}\n</span>`)
      }
      if (old || next) return
    }
    if (added + removed === before) return
  }
  return `<details class="develop-diff">
    <summary><span>${icon('edit', 16)}${tr('View diff')}</span>
      <small>${tr('Changed files')} · ${changed.size}</small>
      <b class="good">+${added}</b><b class="danger">−${removed}</b></summary>
    <pre tabindex="0" aria-label="${h(tr('View diff'))}">${rows.join('')}</pre>
  </details>`
}

function outcome(m: Mission, result: HTMLElement, active: () => boolean, notice: Workspace['notice']) {
  if (m.stage === 'stopped') {
    result.innerHTML = `<p>${tr('No verified draft was produced. Your checkout is unchanged.')}</p>`
    return
  }
  if (m.stage !== 'ready') return
  result.innerHTML = `<dl><dt>${tr('Private branch')}</dt><dd><code>${h(m.branch)}</code></dd>
    <dt>${tr('Draft revision')}</dt><dd><code>${h(m.revision)}</code></dd></dl>
    ${unifiedDiff(m) ?? `<p>${tr('Open the private draft on the host to review the full diff.')}</p>`}`
  const source = m.pr
  if (!previewText(source, 32 * 1024)) return
  result.insertAdjacentHTML('beforeend', `<details class="develop-pr">
    <summary><span>${icon('log', 16)}${tr('PR draft')}</span></summary>
    <div class="develop-copy"><code>PR.md</code>
      <button type="button">${icon('copy', 15)}${tr('Copy text')}</button></div>
    <div role="region" aria-label="${h(tr('PR draft'))}" tabindex="0"></div>
  </details>`)
  const preview = required<HTMLDetailsElement>('.develop-pr', result)
  const value = required('[role=region]', preview)
  const copy = required<HTMLButtonElement>('button', preview)
  value.textContent = source
  const visible = () => active() && preview.open && copy.isConnected && value.isConnected && value.textContent === source
  copy.onclick = async event => {
    if (!event.isTrusted || !visible() || copy.disabled) return
    copy.disabled = true
    try {
      await navigator.clipboard.writeText(source)
      if (visible()) notice(tr('Copied'))
    } catch {
      if (visible()) selectQuantity(value, notice)
    } finally {
      copy.disabled = false
    }
  }
}

export function development(app: Workspace, readOnly: () => boolean, chooseCodex: (selected: () => void) => void,
    leaveTask: () => void) {
  const bookmark = missionBookmark(app, readOnly, open)
  const panel = developmentPanel(app.modal, () => bookmark.present())

  // Dismissing a dialog cannot withdraw an already sent start. Reopening
  // while it is in flight offers a status read, never a second submission.
  let sending = false
  function open(expected?: string, previousRun?: string) {
    const { user, chatId: id, modal, api } = app
    const composer = find<HTMLTextAreaElement>('#compose textarea')
    const hash = location.hash
    const allowed = () => app.user === user && user?.authenticated && user.role === 'admin' && !readOnly() &&
      !document.body.classList.contains('locked') && app.page === 'chat' && app.chatId === id &&
      hash === location.hash && !!composer?.isConnected && !composer.closest('[inert]')
    if (!composer || !allowed() || modal.open || panel.focus()) return
    const draft = composer.value
    let edited: string | undefined
    leaveTask()
    const root = document.createElement('section')
    root.id = 'develop'
    if (expected) {
      modal.querySelector('#develop')?.remove()
      panel.dock(root)
    } else {
      app.dialog(tr('Develop with Hex'), '')
      modal.append(root)
    }
    const active = () => allowed() && ((modal.open && modal.contains(root)) || panel.contains(root))
    const unconfirmed = tr('Start unconfirmed. Check status before trying again.')

    function message(content: string, retry = false) {
      bookmark.present()
      root.innerHTML = `<div role="status">${content}</div>`
      if (retry) {
        root.insertAdjacentHTML('beforeend', `<button type="button" class="secondary">${icon('refresh')}${tr('Check status')}</button>`)
        required('button', root).onclick = () => load(previousRun)
      }
    }

    function setup() {
      // The example runs on the host. Only a tenant accepted by the bridge
      // may become part of a command, even when copying it as plain text.
      const tenant = user.tenant
      const valid = typeof tenant === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(tenant)
      const prefix = tenant === 'default' ? '' : 'RATCHET_TENANT=' + tenant + ' '
      const example = valid ? `<p>${tr('Run this example on the host. Replace the path with the Rattle files you want to share and leave the bridge running.')}</p>
        <section class="snippet"><div class="row"><small class="grow">${tr('Terminal')}</small>
        ${ib('snippet', 'copy', tr('Copy command'))}</div><pre>${h(prefix)}./ratchet codex --develop src/tasks/restart.rt</pre></section>`
        : `<p>${h(unavailable())}</p>`
      root.innerHTML = `<div class="develop-setup"><h3>${icon('terminal')}${tr('Connect the development bridge')}</h3>
        ${example}<button type="button" class="secondary">${icon('refresh', 16)}${tr('Check status')}</button></div>`
      required('.secondary', root).onclick = () => load(previousRun)
    }

    function connected(previous?: string) {
      root.innerHTML = `<div class="develop-setup">
        <h3 class="good">${icon('check')}${tr('The development bridge is connected.')}</h3>
        <p>${tr('Select Codex for this workspace. The change also applies to other chats and scheduled tasks.')}</p>
        <button type="button" class="primary">${icon('model', 16)}${tr('Select model')}</button></div>`
      const select = required('.primary', root)
      select.onclick = event => {
        if (!event.isTrusted || !active() || !root.contains(select)) return
        chooseCodex(() => { if (allowed()) open(undefined, previous) })
      }
    }

    function changed() {
      bookmark.forget(id, expected)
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
      if (expected && (m?.restoredFrom ?? m?.run) !== expected) return changed()
      if (!m) bookmark.forget(id)
      if (m && (m.run !== previous || !terminal(m))) return watch(m)
      if (sending) return message(h(unconfirmed), true)
      if (info.busy) return message(h(tr('Another mission is running.')), true)
      if (app.state.config.provider !== 'codex') return connected(previous)
      edit(info)
    }

    function edit(info: DevelopmentInfo) {
      const { start, goal, selection } = missionForm(root, info, draft, edited)
      start.onclick = async event => {
        if (!event.isTrusted || !active() || !root.contains(start) || start.disabled || sending) return
        const scope = selection()
        if (!scope) return
        // Keep only text inside this dialog. A refresh obtains a new token,
        // revision and file list and requires a fresh selection.
        edited = goal.value
        if (app.state.config.provider !== 'codex') return connected()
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

    function offerRecheck(m: Mission, result: HTMLElement) {
      if (!canRecheck(m)) return
      result.insertAdjacentHTML('beforeend', `<div class="develop-recheck">
        <p id="recheckHint">${tr('Reuse the reviewed change. No new Codex calls.')}</p>
        <button type="button" class="primary" aria-describedby="recheckHint">
          ${icon('refresh', 16)}${tr('Retry verification')}</button></div>`)
      const retry = required<HTMLButtonElement>('.develop-recheck button', result)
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
          watch(next)
        } catch (error) {
          if (!active()) return
          if (!(error instanceof Refusal)) return load(undefined, m, true)
          message(h(error.message), true)
        } finally {
          sending = false
        }
      }
    }

    function watch(first: Mission) {
      expected = undefined
      panel.dock(root)
      root.scrollTop = 0
      bookmark.remember(id, first.restoredFrom ?? first.run)
      root.innerHTML = `<div role="status"></div><div class="develop-warning" role="alert"></div>
        <div class="hex-progress"></div>
        <div class="develop-result"></div>
        <div class="develop-goal">${h(first.goal)}</div>
        <div class="develop-files">${first.files.map(path => `<code>${h(path)}</code>`).join('')}</div>
        ${pinned(first.base)}
        <div class="develop-actions"><button type="button" class="secondary">${icon('stop', 16)}${tr('Stop')}</button></div>`
      const status = required('[role=status]', root)
      const phases = required('.hex-progress', root)
      const warning = required('[role=alert]', root)
      const stop = required<HTMLButtonElement>('button', root)
      const stopLabel = stop.innerHTML
      let sample = first, epoch = 0, timer: number, failures = 0, paused = false
      // Reading innerHTML back normalizes SVG tags. Compare the original
      // markup so a poll with no changes keeps the live region intact.
      let rendered = ''
      function updateStatus(waiting: boolean) {
        const html = progress(sample, user.tenant, waiting)
        if (rendered === html) return
        rendered = html
        status.innerHTML = html
        bookmark.present({ id, run: sample.restoredFrom ?? sample.run,
          title: waiting ? tr('Waiting for an update') : headline(sample),
          scope: sample.files.length === 1 ? sample.files[0] : tr('Allowed files') + ' · ' + sample.files.length })
      }
      function show(m: Mission) {
        sample = m
        failures = 0
        if (paused) stop.innerHTML = stopLabel
        paused = false
        showMissionProgress(phases, m)
        updateStatus(false)
        warning.textContent = ''
        if (terminal(m)) {
          const result = required('.develop-result', root)
          outcome(m, result, active, app.notice)
          offerRecheck(m, result)
          const actions = required('.develop-actions', root)
          actions.innerHTML = `<button type="button" class="secondary">${icon('plus', 16)}${tr('New mission')}</button>`
          required('button', actions).onclick = () => {
            if (!active() || modal.open || !root.contains(actions)) return
            panel.close()
            open(undefined, m.run)
          }
          return
        }
        stop.disabled = m.stage === 'stopping'
        timer = window.setTimeout(() => refresh(false), 1200)
      }
      async function refresh(cancel: boolean) {
        if (!active() || !root.contains(stop) || (cancel && stop.disabled)) return
        const ticket = ++epoch
        clearTimeout(timer)
        if (cancel) stop.disabled = true
        const current = () => active() && ticket === epoch && root.contains(stop)
        try {
          const next = await api(cancel ? 'developStop' : 'developStatus', { id, run: first.run })
          if (!current()) return
          if (!advances(next, sample)) return changed()
          show(next)
        } catch {
          if (!current()) return
          if (cancel || ++failures >= 2) {
            // A missing Stop response is ambiguous. Only an explicit status
            // lookup can enable another control, never a delayed timer.
            paused = true
            updateStatus(true)
            warning.textContent = cancel ? tr('Stop unconfirmed. Check the mission status before trying again.')
              : tr('Live updates paused. Check the connection to resume.')
            stop.innerHTML = icon('refresh', 16) + h(tr('Check status'))
            stop.disabled = false
            return
          }
          // Preserve the last confirmed counters and expanded phases while offline.
          if (sample.focused) updateStatus(true)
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
        let info: DevelopmentInfo
        try {
          info = await api('developInfo', { id })
        } catch {
          if (active() && root.contains(stop)) {
            stop.innerHTML = checkLabel
            stop.disabled = false
          }
          return
        }
        if (!active() || !root.contains(stop)) return
        const next = reconnect(info, sample)
        if (!next) return changed()
        show(next)
      }
      show(first)
    }

    void load(previousRun)
  }
  const { session, paint, showDevelopment, entry } = bookmark
  return { open: () => open(), session, paint, showDevelopment, entry, close: panel.close, forget: bookmark.forget }
}
