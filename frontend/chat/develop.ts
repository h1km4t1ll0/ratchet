import type { Workspace } from '../app/workspace.js'
import type { DevelopmentInfo, Mission } from '../types.js'
import { Refusal } from '../app/client.js'
import { showMissionProgress } from '../app/hex-viewer.js'
import { locale, tr } from '../i18n.js'
import { icon } from '../art.js'
import { h, ib } from '../controls.js'
import { required, find, errorMessage } from '../dom.js'
import { selectQuantity } from '../hex/event-result.js'

type Scope = Pick<Mission, 'base' | 'files' | 'goal' | 'run' | 'recheck'>
const runId = (id: string) => typeof id === 'string' && /^[a-f0-9]{32}$/.test(id)
const revision = (id?: string) => typeof id === 'string' && /^[a-f0-9]{40}$/.test(id)
const stages = ['starting', 'mission', 'applying', 'verifying', 'stopping', 'stopped', 'ready']
const terminal = (m: Mission) => m.stage === 'ready' || m.stage === 'stopped'
const unavailable = () => tr('Mission details changed. Reopen to check the latest status.')

function filesValid(files: string[]) {
  return Array.isArray(files) && files.length > 0 && files.length <= 8 && new Set(files).size === files.length &&
    files.every(path => typeof path === 'string' && /^src\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.rt$/.test(path))
}

// A progress sample is display data. Only a completed review on the pinned
// sources with its own draft commit can be presented as a verified result.
function matches(m: Mission, scope: Scope) {
  if (!m || !runId(m.run) || m.run !== scope.run || !revision(m.base) || m.base !== scope.base ||
      (m.recheck !== undefined && typeof m.recheck !== 'boolean') || (m.recheck === true) !== (scope.recheck === true) ||
      !filesValid(m.files) || m.files.length !== scope.files.length || m.files.some(path => !scope.files.includes(path)) ||
      typeof m.goal !== 'string' || !m.goal.trim() || m.goal !== scope.goal || !stages.includes(m.stage)) return false
  const t = m.task
  if (t && (!Number.isInteger(t.completed) || t.completed < 0 || t.completed > 4 ||
      (t.callLimit != null && t.callLimit !== 16) ||
      (t.callsUsed != null && (!Number.isInteger(t.callsUsed) || t.callsUsed < t.completed || t.callsUsed > 16)))) return false
  return m.stage !== 'ready' || (t?.completed === 4 && t.reviewState === 'approved' && revision(m.revision) &&
    m.revision !== m.base && typeof m.branch === 'string' && /^hex\/[A-Za-z0-9_-]+$/.test(m.branch) &&
    (m.diff === undefined || typeof m.diff === 'string'))
}

function canRecheck(m: Mission) {
  return m.stage === 'stopped' && m.canRecheck === true &&
    (m.reason === 'setup' || m.reason === 'proof' || m.reason === 'tests')
}

// A retry gets a fresh host ID, never a new goal or wider source scope.
function follows(m: Mission | null, previous: Scope): m is Mission {
  return !!m && m.run !== previous.run && matches(m, { ...previous, run: m.run, recheck: true })
}

function headline({ stage, task, checkStage, recheck }: Mission) {
  if (stage === 'ready') return tr('Rattle checks passed')
  if (stage === 'stopped') return tr('Stopped')
  if (stage === 'stopping') return tr('Stopping…')
  if (stage === 'starting' && recheck) return tr('Verifying…')
  if (stage === 'applying') return tr('Preparing the patch')
  if (stage === 'verifying') {
    if (checkStage === 'proof') return tr('Rattle proof and verdict')
    if (checkStage === 'tests') return tr('Offline engine tests')
    if (checkStage === 'interface') return tr('Exporting Rattle interfaces')
    if (checkStage === 'setup') return tr('Preparing Rattle inputs')
    if (checkStage === 'prepare') return tr('Preparing the patch')
    return tr('Checking the change')
  }
  if (stage === 'starting' || !task) return tr('Preparing the mission')
  if (task.reviewState === 'checking') return tr('Reviewing the change')
  if (task.reviewState === 'repairing') return tr('Model review · Correction')
  if (task.completed === 1 && task.partner === 3) return tr('Source researcher') + ' + ' + tr('Boundary researcher')
  return [tr('Planner'), tr('Source researcher'), tr('Boundary researcher'), tr('Implementer'), tr('Preparing the patch')][task.completed]
}

function pinned(base: string) {
  return `<div class="develop-pin">${tr('Pinned revision')}<code>${h(base)}</code></div>`
}

function tokens({ meteredCalls: measured, reportedTokens: count, callsUsed: calls }: NonNullable<Mission['task']>) {
  if (!measured || !calls || !Number.isInteger(measured) || measured < 1 || measured > calls ||
      count == null || !Number.isSafeInteger(count) || count < 0 || count > measured * 0xffffffff) return ''
  const partial = measured < calls ? ` (${measured} / ${calls} ${tr('Attempts')})` : ''
  return `<span>${tr('Reported tokens')} · ${h(count.toLocaleString(locale))}${partial}</span>`
}

function stopReason(reason: Mission['reason']) {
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

function stopped({ reason, log }: Mission, tenant: string) {
  const label = stopReason(reason)
  if (!label) return ''
  // Accept a single draft identifier. The workspace belongs to this login.
  const path = reason === 'proof' && typeof tenant === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(tenant) &&
    typeof log === 'string' && /^draft-[a-zA-Z0-9_-]{1,64}$/.test(log)
    ? `<code dir="ltr">build/chat-develop/${h(tenant)}/${h(log)}/checks.log</code>` : ''
  return `<div class="develop-stop"><strong>${h(label)}</strong>${path}</div>`
}

function progress(m: Mission, tenant: string) {
  const count = m.task?.completed ?? 0
  const calls = m.task?.callsUsed
  return `<div class="develop-head">
    <span class="hex" aria-hidden="true" data-pose="${m.stage === 'ready' ? 'found' : 'ready'}"></span>
    <div><h3${m.stage === 'ready' ? ' class="good"' : ''}>${h(headline(m))}</h3>
      <span>${tr('Phases completed')} · ${count} / 4</span>
      ${calls == null ? '' : `<span>${tr('Model attempts')} · ${calls} / 16</span>`}
      ${m.task ? tokens(m.task) : ''}</div>
    </div><progress aria-label="${h(tr('Phases completed'))}" max="4" value="${count}"></progress>
    ${m.recheck ? `<p>${tr('Rechecking a saved change. Usage is from the original mission.')}</p>` : ''}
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

function choices(info: DevelopmentInfo) {
  const files = info.files.map(path => `<label><input type="checkbox" autocomplete="off"><code>${h(path)}</code></label>`)
  return `<label>${tr('What should change?')}<textarea rows="3" autocomplete="off"></textarea></label>
    <fieldset><legend>${tr('Allowed files')}</legend><div>${files.join('')}</div></fieldset>
    ${pinned(info.base)}
    <div id="developConsent">
      <p>${icon('send', 16)}${tr('Codex receives only your goal and the files you select. Up to 16 model calls.')}</p>
      <p>${icon('shield', 16)}${tr('Hex runs full checks on a private draft. Your checkout stays unchanged.')}</p>
      ${info.lowMemory === true ? `<p class="develop-memory">${tr('Docker has less than 3 GiB of memory. A Rattle proof may fail after you spend Codex calls. Consider increasing Docker memory first.')}</p>` : ''}
    </div>
    <div class="develop-actions"><button type="button" class="primary" aria-describedby="developConsent" disabled>
      ${icon('play', 16)}${tr('Start mission')}</button></div>`
}

export function development(app: Workspace, readOnly: () => boolean, chooseCodex: (selected: () => void) => void) {
  // Dialog-only missions need a way back even when the conversation has
  // no saved messages. Keep the handle in this login, never the goal or diff.
  let latest: { user: Workspace['user']; id: string; run: string } | undefined
  function paint() {
    find('#rail [data-act=showDevelopment]')?.remove()
    if (!latest || latest.user !== app.user || !app.user.authenticated || app.user.role !== 'admin') {
      latest = undefined
      return
    }
    required('#rail .navtitle').insertAdjacentHTML('beforebegin',
      `<button type="button" class="develop-link" data-act="showDevelopment">
        <span class="hex" aria-hidden="true" data-pose="ready"></span>
        <span class="grow">${h(tr('Hex development'))}<small>${h(tr('Show progress'))}</small></span>
        ${icon('right', 16)}</button>`)
  }

  async function showDevelopment() {
    const target = latest
    if (!target || target.user !== app.user || !app.user.authenticated || app.user.role !== 'admin' ||
        app.modal.open || document.body.classList.contains('locked')) return
    if (readOnly()) return app.notice(tr('Read only'))
    if (app.pending) return app.notice(tr('Finish the current task first'))
    if (app.page !== 'chat' || app.chatId !== target.id) await app.render('chat', true, target.id)
    if (latest !== target || target.user !== app.user || app.chatId !== target.id || app.page !== 'chat') return
    document.body.classList.remove('open')
    // Let the mobile drawer release the inert composer first.
    await Promise.resolve()
    if (latest !== target || app.chatId !== target.id || target.user !== app.user) return
    open(target.run)
  }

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
    if (!composer || !allowed() || modal.open) return
    const draft = composer.value
    app.dialog(tr('Develop with Hex'), '<section id="develop"></section>')
    const root = required('#develop', modal)
    const active = () => modal.open && modal.contains(root) && allowed()
    const unconfirmed = tr('Start unconfirmed. Check status before trying again.')

    function message(content: string, retry = false) {
      root.innerHTML = `<div role="status">${content}</div>`
      if (retry) {
        root.insertAdjacentHTML('beforeend', `<button type="button" class="secondary">${icon('refresh')}${tr('Check status')}</button>`)
        required('button', root).onclick = () => load()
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

    async function load(previous?: string, recover?: Scope, retry = false) {
      if (!active()) return
      message(h(tr('Checking availability…')))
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
      if (!info || !revision(info.base) || !runId(info.token) || !filesValid(info.files) ||
          typeof info.busy !== 'boolean' || info.current === undefined) return message(h(unavailable()))
      const m = info.current
      if (expected && m?.run !== expected) {
        if (latest?.run === expected) {
          latest = undefined
          paint()
        }
        return message(h(unavailable()))
      }
      if (recover && (retry ? !follows(m, recover) : !m || !matches(m, recover))) return message(h(unknown), true)
      // An existing job keeps its own pinned revision across Git pulls.
      // Only a new approval belongs to the current checkout.
      if (m !== null && (!m || !matches(m, m) || m.files.some(path => !info.files.includes(path))))
        return message(h(unavailable()))
      if (m && (m.run !== previous || !terminal(m))) return watch(m)
      if (sending) return message(h(unconfirmed), true)
      if (info.busy) return message(h(tr('Another mission is running.')), true)
      if (app.state.config.provider !== 'codex') return connected(previous)
      edit(info)
    }

    function edit(info: DevelopmentInfo) {
      root.innerHTML = choices(info)
      const goal = required<HTMLTextAreaElement>('textarea', root)
      goal.value = draft
      const boxes = [...root.querySelectorAll<HTMLInputElement>('input')]
      const selected = () => info.files.filter((_, n) => boxes[n].checked)
      const start = required<HTMLButtonElement>('.primary', root)
      const update = () => { start.disabled = !goal.value.trim() || !selected().length }
      goal.oninput = update
      for (const box of boxes) box.onchange = update
      if (!matchMedia('(pointer: coarse)').matches) goal.focus({ preventScroll: true })
      start.onclick = async () => {
        if (!active() || !root.contains(start) || start.disabled || sending) return
        const scope = { run: info.token, base: info.base, goal: goal.value.trim(), files: selected() }
        if (!scope.goal || !scope.files.length) return
        if (app.state.config.provider !== 'codex') return connected()
        sending = start.disabled = true
        message(h(tr('Preparing the mission')))
        try {
          const mission = await api('developStart', {
            id, token: scope.run, base: scope.base, files: scope.files, input: scope.goal, confirmed: true,
          })
          if (!matches(mission, scope)) return load(undefined, scope)
          if (!active()) {
            if (user === app.user) remember(mission)
            return
          }
          watch(mission)
        } catch (error) {
          if (!active()) return
          if (!(error instanceof Refusal)) return load(undefined, scope)
          if (/bridge offline|Codex disconnected/i.test(error.reason)) return setup()
          message(h(error.message), true)
        } finally {
          sending = false
        }
      }
    }

    function remember(m: Mission) {
      latest = { user, id, run: m.run }
      paint()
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
            if (user === app.user && latest?.id === id && latest.run === m.run) remember(next)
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
      remember(first)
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
      let sample = first, epoch = 0, timer: number
      function show(m: Mission) {
        sample = m
        showMissionProgress(phases, m)
        const html = progress(m, user.tenant)
        if (status.innerHTML !== html) status.innerHTML = html
        warning.textContent = ''
        if (terminal(m)) {
          const result = required('.develop-result', root)
          outcome(m, result, active, app.notice)
          offerRecheck(m, result)
          const actions = required('.develop-actions', root)
          actions.innerHTML = `<button type="button" class="secondary">${icon('plus', 16)}${tr('New mission')}</button>`
          required('button', actions).onclick = () => load(m.run)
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
          if (!matches(next, first) || stages.indexOf(next.stage) < stages.indexOf(sample.stage)) return message(h(unavailable()))
          show(next)
        } catch {
          if (!current()) return
          showMissionProgress(phases)
          warning.textContent = tr('Task updates unavailable. Retrying…')
          stop.disabled = sample.stage === 'stopping'
          timer = window.setTimeout(() => refresh(false), 2000)
        }
      }
      stop.onclick = () => refresh(true)
      show(first)
    }

    void load(previousRun)
  }
  return { open: () => open(), showDevelopment, paint }
}
