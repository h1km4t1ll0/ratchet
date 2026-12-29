import type { Workspace } from './workspace.js'
import type { BackgroundTask, Mission, UsageRow } from '../types.js'
import { focusedRoles, focusedTask, phaseCounters, taskDependencies } from '../chat/mission.js'
import { required } from '../dom.js'
import { h } from '../controls.js'
import { icon } from '../art.js'
import { locale, tr } from '../i18n.js'

const limits = [4, 4, 4, 2, 2]
const roleNames = () => [tr('Planner'), tr('Source researcher'), tr('Boundary researcher'), tr('Implementer'), tr('Reviewer')]
const stages = ['starting', 'mission', 'applying', 'verifying', 'ready', 'stopped']
const reviews = ['', 'requested', 'checking', 'repairing', 'approved', 'rejected']
const checks = ['', 'prepare', 'setup', 'interface', 'proof', 'tests']
const fields = ['stage', 'mode', 'completed', 'partner', 'staged', 'review', 'calls', 'metered', 'tokens', 'workers', 'check']
interface Progress {
  focused?: true
  stage: string
  mode: string
  completed: number
  partner: number
  staged: number
  review: NonNullable<BackgroundTask['reviewState']> | ''
  calls: number
  metered: number
  tokens: number
  workers: number[] | null
  usage?: BackgroundTask['phaseUsage'] | null
  check: string
}

const count = (n: number, max: number) => Number.isSafeInteger(n) && n >= 0 && n <= max

function validTotals(p: Progress, focused = false) {
  const phases = focused ? 1 : 4
  return reviews.includes(p.review) && count(p.completed, phases) && [0, 3].includes(p.partner) && [0, 3].includes(p.staged) &&
    count(p.calls, focused ? 4 : 16) && count(p.metered, p.calls) && count(p.tokens, p.metered * 0xffffffff) &&
    (p.stage !== 'ready' || (p.completed === phases && p.review === 'approved'))
}

function validWorkers(w: number[], calls: number) {
  return Array.isArray(w) && w.length === limits.length && Object.keys(w).length === limits.length &&
    limits.every((limit, index) => count(w[index], limit)) && w.reduce((a, b) => a + b, 0) === calls
}

function validUsage(p: Progress, usage: Progress['usage']) {
  const w = p.workers
  // A transferred array may contain custom properties that shadow Array methods.
  if (!w || !Array.isArray(usage) || usage.length !== (p.focused ? 1 : 4) ||
      Object.keys(usage).join() !== (p.focused ? '0' : '0,1,2,3') ||
      !usage.every(row => row && Object.getPrototypeOf(row) === Object.prototype)) return false
  if (p.focused) return p.calls > 0 && usage[0].callsUsed === p.calls &&
    usage[0].meteredCalls === p.metered && usage[0].reportedTokens === p.tokens && Object.keys(usage[0]).length === 3
  const rows = phaseCounters({ phases: 4, completed: p.completed, staged: p.staged, callLimit: 16,
    callsUsed: p.calls, meteredCalls: p.metered, reportedTokens: p.tokens, phaseUsage: usage })
  return !!rows && rows.every((row, i) => row.callsUsed === (i === 3 ? w[3] + w[4] : w[i]))
}

// Loopback is not proof of identity. Accept display data only, never commands,
// links, filenames, reports, an API credential or a verification receipt.
function progress(value: unknown): value is Progress {
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype ||
      !fields.every(key => Object.hasOwn(value, key)) ||
      Object.keys(value).some(key => key !== 'usage' && key !== 'focused' && !fields.includes(key))) return false
  const p = value as Progress
  if (!stages.includes(p.stage) || !['interface', 'full'].includes(p.mode) || !checks.includes(p.check) ||
      !validTotals(p, p.focused) || (p.workers !== null && !validWorkers(p.workers, p.calls))) return false
  if (Object.hasOwn(p, 'focused')) {
    if (p.focused !== true || p.mode !== 'full' || p.check === 'interface' || p.partner || p.staged) return false
    // The viewer may start before Hex has a task or any worker counters.
    if (!p.workers) return !p.calls && !p.completed && !p.review && (!Object.hasOwn(p, 'usage') || p.usage === null) &&
      (p.stage === 'starting' || p.stage === 'mission' || p.stage === 'stopped')
    if (!focusedTask({ phases: 1, callLimit: 4, completed: p.completed, reviewState: p.review || undefined,
      workerCalls: p.workers, callsUsed: p.calls })) return false
  }
  return !Object.hasOwn(p, 'usage') || p.usage === null || validUsage(p, p.usage)
}

function headline(p: Progress, roles: string[]) {
  if (p.stage === 'stopped') return tr('Stopped')
  if (p.stage === 'ready') return p.mode === 'full' ? tr('Rattle checks passed') : tr('Interface check only')
  if (p.stage === 'starting') return tr('Preparing the mission')
  if (p.stage === 'applying') return tr('Preparing the patch')
  if (p.stage === 'verifying') return tr('Checking the change')
  if (p.review === 'checking')
    return p.focused && !p.workers?.[4] ? tr('Checking the change') : tr('Reviewing the change')
  if (p.review === 'repairing') return tr('Model review · Correction')
  if (p.review === 'approved' || p.completed === 4) return tr('Preparing the patch')
  if (p.focused) return roles[3]
  if (p.partner === 3 && p.completed === 1) return roles[1] + ' + ' + roles[2]
  return roles[p.completed]
}

function checkLabel(p: Progress) {
  if (p.stage === 'ready') return p.mode === 'full' ? tr('Rattle checks passed') : tr('Proof pending')
  if (p.check === 'proof') return tr('Rattle proof and verdict')
  if (p.check === 'tests') return tr('Offline engine tests')
  if (p.check === 'interface') return tr('Exporting Rattle interfaces')
  if (p.check === 'setup') return tr('Preparing Rattle inputs')
  if (p.check === 'prepare') return tr('Preparing the patch')
  return p.stage === 'stopped' ? tr('Stopped') : tr('Checks pending')
}

function roleStatus(p: Progress, i: number) {
  if (p.focused) {
    const waiting = p.stage === 'starting' || p.stage === 'mission' ? 'pending' : 'unknown'
    const active = p.stage === 'stopped' ? 'stopped' : p.stage === 'mission' ? 'working' : waiting
    const pair = focusedRoles(p.review || undefined, p.workers ?? undefined, p.review === 'rejected', active, waiting)
    switch (i === 3 ? pair.implement : pair.review) {
      case 'saved': return ['saved', tr('Saved')]
      case 'approved': return ['saved', tr('Approved')]
      case 'working': return ['working', tr('Working')]
      case 'pending': return ['queued', tr('Queued')]
      case 'failed': return ['stopped', tr('Error')]
      case 'rejected': return ['stopped', tr('Rejected')]
      case 'stopped': return ['stopped', tr('Stopped')]
      case 'unknown': return ['unknown', tr('Not confirmed')]
    }
  }
  const phase = i + 1
  if (i === 4 && p.review === 'approved') return ['saved', tr('Approved')]
  if (i === 4 && p.review === 'rejected') return ['stopped', tr('Rejected')]
  if (phase <= p.completed) return ['saved', tr('Saved')]
  if (p.stage === 'stopped') return ['stopped', tr('Stopped')]
  if (p.stage === 'stopping') return ['stopping', tr('Stopping…')]
  if (phase === p.staged) return ['staged', tr('Report saved, waiting to publish')]
  if (p.stage === 'mission') {
    const active = p.review === 'checking' ? i === 4 : phase === p.partner || phase === p.completed + 1
    if (active && p.review !== 'approved') return ['working', tr('Working')]
  }
  return ['queued', tr('Queued')]
}

function phaseSpend(p: Progress, roles: string[], focused = false, workers?: UsageRow[]) {
  const usage = workers ?? p.usage
  if (!usage || !(workers ? p.calls : p.metered)) return ''
  const rows = usage.map(({ callsUsed, meteredCalls, reportedTokens }, i) => {
    if (!callsUsed) return ''
    const shared = !workers && (focused || i === 3)
    const label = h(shared ? roles[3] + ' + ' + roles[4] : roles[i])
    const amount = meteredCalls ? reportedTokens.toLocaleString(locale) : '—'
    const coverage = meteredCalls < callsUsed ? ' (' + meteredCalls + ' / ' + callsUsed + ')' : ''
    const bar = meteredCalls && p.tokens ? `<progress max="${p.tokens}" value="${reportedTokens}" aria-hidden="true"></progress>` : ''
    return `<div class="hex-cost"><span>${label}</span><b>${h(amount)}</b>${coverage ? `<small>${coverage}</small>` : ''}${bar}</div>`
  }).join('')
  return rows + (p.metered < p.calls ? `<small>${tr('Fractions show how many attempts reported tokens.')}</small>` : '')
}

function agents(p: Progress, roles: string[], waiting = false, inputs?: number[][]) {
  const rows = roles.map((name, i) => {
    if (p.focused && i < 3) return ''
    const [last, label] = roleStatus(p, i)
    const unknown = waiting && last === 'working'
    const state = unknown ? 'unknown' : last
    const calls = p.workers ? `<b>${p.workers[i]} / ${limits[i]}</b>` : ''
    const sources = last === 'working' || last === 'staged' ? inputs?.[i] : undefined
    const origin = sources?.length
      ? `<small class="hex-input">${h(tr('Input'))} · ${sources.map(n => h(roles[n - 1])).join(', ')}</small>` : ''
    return `<li data-state="${state}">
      <span class="hex-node">${state === 'saved' ? icon('check', 14) : icon(['route', 'search', 'shield', 'edit', 'eye'][i], 15)}</span>
      <span>${h(name)}<small>${h(unknown ? tr('Not confirmed') : label)}</small>${origin}</span>${calls}</li>`
  }).join('')
  return `<div class="hex-legend">${tr('Agent')}${p.workers ? `<span>${tr('Attempts')}</span>` : ''}</div>
    <ol>${rows}</ol>`
}

// Project only public counters and role states. A malformed optional breakdown
// must not discard the independently validated agent budgets in the dialog.
function missionSample(m?: Pick<Mission, 'stage' | 'task' | 'focused'>) {
  const t = m?.task
  if (!m || !t || (t.callLimit != null && t.callLimit !== (m.focused ? 4 : 16))) return
  const p: Progress = {
    stage: m.stage, mode: 'full', check: '', completed: t.completed, review: t.reviewState ?? '',
    partner: t.partner ?? 0, staged: t.staged ?? 0, calls: t.callsUsed ?? 0, workers: null,
    metered: t.meteredCalls ?? 0, tokens: t.reportedTokens ?? 0,
  }
  if (!validTotals(p, m.focused)) return
  if (t.workerCalls && t.callsUsed != null && validWorkers(t.workerCalls, p.calls)) p.workers = t.workerCalls
  // The chat host's focused receipt already passed focusedTask.
  if (t.reportedTokens != null && p.metered && (m.focused || validUsage(p, t.phaseUsage))) p.usage = t.phaseUsage
  return p
}

const usagePanel = '<details class="hex-usage" hidden><summary></summary><div></div></details>'
const rendered = new WeakMap<HTMLElement, string>()

// Keep the native summary and its open state alive between samples.
function disclosure(panel: HTMLElement, label: string, html: string, fallback: HTMLElement) {
  if (!html && panel.contains(document.activeElement)) fallback.focus({ preventScroll: true })
  panel.hidden = !html
  const summary = required('summary', panel)
  if (summary.textContent !== label) summary.textContent = label
  // SVG markup is normalized by the browser. Compare the original HTML to
  // avoid replacing unchanged role rows and restarting their animations.
  if (rendered.get(panel) !== html) {
    required('div', panel).innerHTML = html
    rendered.set(panel, html)
  }
}

export function showMissionProgress(root: HTMLElement, mission: Mission, waiting: boolean) {
  const p = missionSample(mission)
  if (!root.firstElementChild) {
    if (!p) return
    root.tabIndex = -1
    root.innerHTML = mission.focused ? usagePanel :
      '<details class="hex-roles" hidden><summary></summary><div></div></details>' + usagePanel
    // Choose the initial layout once. Polling must respect a manual collapse.
    if (!mission.focused && p.stage === 'mission' && p.completed < 4)
      required<HTMLDetailsElement>('.hex-roles', root).open = true
  }
  const roles = roleNames()
  // Focused chat puts role attempts alongside verification in a single list.
  const list = root.querySelector<HTMLElement>('.hex-roles')
  if (list) {
    // Only the chat bridge can provide report numbers, never report text.
    const inputs = p?.workers ? taskDependencies(mission.task?.dependencies, 4) : undefined
    disclosure(list, tr('Phases'), p ? agents(p, roles, waiting, inputs) : '', root)
  }
  // Only the chat status validator accepts a reconciled worker breakdown.
  // Older receipts and viewer packets retain their aggregate final phase.
  const workers = mission?.task?.workerUsage
  const panel = required('.hex-usage', root)
  panel.toggleAttribute('data-workers', !!workers)
  disclosure(panel, workers ? tr('Reported tokens') : tr('Usage by phase'),
    p ? phaseSpend(p, roles, mission?.focused, workers) : '',
    p && list ? required('summary', list) : root)
}

function details(p: Progress) {
  const partial = p.metered > 0 && p.metered < p.calls
  const limit = p.focused ? 4 : 16
  return `<div class="hex-metrics">
      <span>${tr('Model attempts')}<b>${p.calls} / ${limit}</b></span>
      <span>${tr('Reported tokens')}<b>${p.metered ? p.tokens.toLocaleString(locale) : '—'}</b>
      ${partial ? `<small>${p.metered} / ${p.calls} · ${tr('Attempts')}</small>` : ''}</span>
    </div>
    <div class="hex-budget" aria-hidden="true">${'<i></i>'.repeat(p.calls)}${'<i class="spare"></i>'.repeat(limit - p.calls)}</div>`
}

function monitor(host: string) {
  const root = document.createElement('section')
  root.id = 'hexViewer'
  required('#top').after(root)
  function display(state: 'offer' | 'status' | 'lost', p?: Progress) {
    const roles = roleNames()
    const badge = `<span class="hex" aria-hidden="true" data-pose="${p?.stage === 'ready' ? 'found' : 'ready'}"></span>`
    const source = `<span class="hex-origin">${tr('Local viewer')} · ${h(host)}</span>`
    root.ariaLabel = tr('Hex development')
    root.dataset.view = state
    root.dataset.tone = p?.stage === 'ready' && p.mode === 'full' ? 'ok' : !p || p.stage === 'stopped' ? 'idle' : 'live'
    if (state !== 'status') {
      const offer = state === 'offer'
      const copy = offer ? tr('Show the phase, checks and usage from the local Hex viewer in this tab? Files and reports stay in the viewer.')
        : tr('Viewer disconnected')
      const html = `${badge}<div><strong>${tr('Hex development')}</strong>${source}<p>${h(copy)}</p></div>
        <div class="hex-options"><button type="button" data-end>${offer ? tr('Cancel') : tr('Close')}</button>
        ${offer ? `<button class="primary" type="button" data-show>${tr('Show progress')}</button>` : ''}</div>`
      if (root.innerHTML !== html) root.innerHTML = html
      return
    }
    // Hold on to both controls and the scroller while counters refresh.
    if (!root.querySelector('[aria-expanded]')) {
      root.innerHTML = `
      <button type="button" aria-controls="hexDetails" aria-expanded="true">
        <span class="hex-avatar"></span>
        <span><strong></strong><span role="status"></span></span>
        <b></b>${icon('down', 16)}
      </button>
      <div id="hexDetails"><div class="hex-body"></div>
        ${usagePanel}
        <div class="hex-roles"></div><div class="hex-foot">
        <span></span><div><button type="button" data-viewer></button>
        <button type="button" data-end></button></div></div></div>`
      if (matchMedia('(max-width: 800px), (max-height: 550px)').matches) toggle()
    }
    const update = (selector: string, html: string) => {
      const part = required(selector, root)
      if (part.innerHTML !== html) part.innerHTML = html
    }
    update('.hex-avatar', badge)
    update('strong', h(tr('Hex development') + (p?.focused ? ' · ' + tr('Focused') : '')))
    update('[role=status]', h(p ? headline(p, roles) : tr('Waiting for an update')))
    update('[aria-expanded] b', p ? p.completed + (p.focused ? ' / 1' : ' / 4') : '')
    required('[aria-expanded] b', root).title = tr('Phases completed')
    update('.hex-body', p ? details(p) : '')
    disclosure(required('.hex-usage', root), tr('Usage by phase'), p ? phaseSpend(p, roles, p.focused) : '',
      required('[aria-expanded]', root))
    update('.hex-roles', p ? agents(p, roles) +
      `<div class="hex-check">${icon('shield', 17)}${h(checkLabel(p))}</div>` : '')
    update('.hex-foot > span', source + h(tr('Open the viewer for details.')))
    update('[data-viewer]', icon('monitor', 16) + h(tr('Local viewer')))
    update('[data-end]', h(tr('Disconnect')))
  }
  function toggle() {
    const expanded = required('#hexDetails', root).hidden
    required('[aria-expanded]', root).setAttribute('aria-expanded', String(expanded))
    required('#hexDetails', root).hidden = !expanded
  }
  return { root, display, toggle }
}

export function bindHexViewer(app: Workspace) {
  if (window !== window.top || location.origin !== 'http://127.0.0.1:7341' || !window.opener ||
      location.pathname !== '/' || location.search || location.hash) return false
  const opener: Window = window.opener
  window.opener = null
  let panel: ReturnType<typeof monitor> | undefined
  let owner: Workspace['user'] | undefined
  let port: MessagePort | undefined
  let observer: MutationObserver | undefined
  let value: Progress | undefined
  let origin = '', id = '', lost = false
  let expiry = window.setTimeout(end, 120000)
  const admin = () => app.user?.authenticated && app.user.role === 'admin' && !document.body.classList.contains('locked')

  function end() {
    clearTimeout(expiry)
    window.removeEventListener('message', offer)
    window.removeEventListener('pagehide', end)
    observer?.disconnect()
    port?.postMessage('disconnect')
    port?.close()
    panel?.root.remove()
    panel = owner = port = value = undefined
  }

  function sync() {
    if (!panel) return
    if (app.user !== owner || !admin()) return end()
    panel.root.hidden = app.page !== 'chat'
    if (!panel.root.hidden) panel.display(lost ? 'lost' : port ? 'status' : 'offer', value)
  }

  function disconnected() {
    clearTimeout(expiry)
    port?.postMessage('disconnect')
    port?.close()
    lost = true
    value = undefined
    sync()
  }

  // Browsers can throttle background tabs to one poll per minute. Clear
  // stale evidence and wait for the same channel, never pair another run.
  function quiet() {
    if (opener.closed) return disconnected()
    value = undefined
    sync()
    if (panel) expiry = window.setTimeout(quiet, 25000)
  }

  function accept() {
    if (port || !panel || lost || !admin() || owner !== app.user || app.page !== 'chat' || opener.closed) return end()
    window.removeEventListener('message', offer)
    const channel = new MessageChannel()
    let focused: boolean | undefined
    port = channel.port1
    port.onmessage = event => {
      if (!panel || lost || port !== channel.port1) return
      if (event.data === 'disconnect') return disconnected()
      if (event.data !== 'offline') {
        if (!progress(event.data)) return disconnected()
        focused ??= !!event.data.focused
        if (focused !== !!event.data.focused) return disconnected()
      }
      clearTimeout(expiry)
      expiry = window.setTimeout(quiet, 25000)
      value = event.data === 'offline' ? undefined : event.data
      sync()
    }
    port.onmessageerror = disconnected
    clearTimeout(expiry)
    expiry = window.setTimeout(disconnected, 8000)
    opener.postMessage({ type: 'ratchet-hex-accept/1', id, phaseUsage: true, focused: true }, origin, [channel.port2])
    sync()
    required('[aria-expanded]', panel.root).focus({ preventScroll: true })
  }

  function offer(event: MessageEvent) {
    if (panel && event.source === opener && event.origin === origin &&
        event.data?.type === 'ratchet-hex-withdraw/1' && event.data.id === id) return end()
    if (panel || event.source !== opener || event.origin === location.origin ||
        !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(event.origin) ||
        event.data?.type !== 'ratchet-hex-offer/1' || typeof event.data.id !== 'string' ||
        !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(event.data.id) ||
        !admin() || app.page !== 'chat') return
    owner = app.user
    id = event.data.id
    origin = event.origin
    panel = monitor(new URL(origin).host)
    observer = new MutationObserver(sync)
    observer.observe(document.body, { attributeFilter: ['class'] })
    observer.observe(required('#top'), { childList: true })
    panel.root.onclick = event => {
      const button = event.target instanceof Element && event.target.closest('button')
      if (!button || !panel || panel.root.closest('[inert]') || app.modal.open || app.page !== 'chat') return
      if (button.hasAttribute('data-show')) accept()
      else if (button.hasAttribute('aria-expanded')) panel.toggle()
      else if (button.hasAttribute('data-viewer') && port && !lost) {
        if (opener.closed) return disconnected()
        opener.focus()
      } else if (button.hasAttribute('data-end')) {
        if (!port) opener.postMessage({ type: 'ratchet-hex-decline/1', id }, origin)
        end()
      }
    }
    sync()
  }
  window.addEventListener('message', offer)
  window.addEventListener('pagehide', end)
  return true
}
