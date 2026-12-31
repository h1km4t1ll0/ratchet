import type { State, BackgroundTask, Mission, UsageRow } from '../types.js'
import { locale, tr } from '../i18n.js'
import { button, h } from '../controls.js'
import { required } from '../dom.js'
import { editPreview } from './markdown.js'

// The receipt orders these counters by role, independently of the model's outline.
const limits = [4, 4, 4, 2, 2]
const roles = () => [tr('Planner'), tr('Source researcher'), tr('Boundary researcher'), tr('Implementer'), tr('Reviewer')]

export function phaseRole(phase: number) {
  return `<strong class="mission-role">${h(roles()[phase - 1])}</strong>`
}

export function reportButton(phase: number, phases: number, title?: string) {
  const label = `${tr('Reports')} · ${phase} / ${phases}`
  return button('taskReport', null, String(phase), phase, 'secondary', title ? label + ' · ' + title : label)
}

// Only link a published result whose own reply is loaded in this thread.
export function reportLinks(task: BackgroundTask, reports: ReadonlyMap<number, number>) {
  if (!reports.size) return ''
  const phases = [...reports.values()]
  const titles = phaseTitles(task)
  const result = task.status === 'completed' ? task.phases : 0
  const links = phases.map(phase => phase === result
    ? button('taskReport', 'arrow', tr('View result'), phase, 'task-result')
    : reportButton(phase, task.phases, titles?.[phase - 1]))
  const label = phases.length === 1 && phases[0] === result ? '' : tr('Reports')
  return `<div class="task-reports">${label}${links.join('')}</div>`
}

export function shortGoal(goal: string) {
  const firstLine = goal.split(/[\r\n]/, 1)[0]
  const title = firstLine.match(/^.{1,63}?[.!?](?=\s|$)/u)?.[0] ?? firstLine
  const points = Array.from(title)
  return points.length > 64 ? points.slice(0, 63).join('').trimEnd() + '…' : title
}

// A partial status must not replace the last confirmed checkpoint or its Stop control.
export function validTaskStatus(task: BackgroundTask | null) {
  if (task === null) return true
  if (!task || typeof task !== 'object') return false
  const { id, runId, status, phases, completed, updated } = task
  const identifier = /^[a-zA-Z0-9_-]{1,64}$/
  return typeof id === 'string' && identifier.test(id) && typeof runId === 'string' && identifier.test(runId) &&
    typeof task.prompt === 'string' && !!task.prompt.trim() && typeof task.error === 'string' &&
    Number.isSafeInteger(updated) && updated >= 0 && Number.isInteger(phases) && phases >= 2 && phases <= 12 &&
    Number.isInteger(completed) && completed >= 0 && completed <= phases &&
    ['running', 'stopping', 'stopped', 'interrupted', 'failed', 'completed'].includes(status) &&
    (status === 'completed') === (completed === phases)
}

// Keep a name edited by a human. Only replace the default title saved by
// Task::begin, which is the first 64 characters of the host's envelope.
export function missionSessions(records: State['sessions'], task: State['task']) {
  const goal = missionGoal(task)
  if (!task || !goal) return records
  const original = Array.from(task.prompt).slice(0, 64).join('')
  return records.map(row => row.id === task.id && row.title === original ? { ...row, title: shortGoal(goal) } : row)
}

export function phaseTitles(task: BackgroundTask) {
  const { outline, completed, phases, status } = task
  if (!Array.isArray(outline) || outline.length !== phases || phases < 3 || phases > 12 ||
      !Number.isInteger(completed) || completed < 1 || completed > phases ||
      (status === 'completed') !== (completed === phases)) return
  const encoder = new TextEncoder()
  for (const title of outline) {
    if (typeof title !== 'string' || title.length > 160 || encoder.encode(title).length > 160 ||
        !/[^\s\p{Default_Ignorable_Code_Point}\u2800]/u.test(title) ||
        /[\p{Cc}\p{Cs}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(title)) return
  }
  return outline
}

// Never display a partial graph. The last phase must use every preceding report.
export function taskDependencies(rows: BackgroundTask['dependencies'], phases: number) {
  if (!Array.isArray(rows) || rows.length !== phases) return
  for (const [index, row] of rows.entries()) {
    if (!Array.isArray(row) || row.length > index || (index > 0 && !row.length)) return
    let last = 0
    for (const phase of row) {
      if (!Number.isInteger(phase) || phase <= last || phase > index) return
      last = phase
    }
  }
  return rows[phases - 1].length === phases - 1 ? rows : undefined
}

function validUsageRow(row: UsageRow, limit: number) {
  return !!row && Object.keys(row).length === 3 && Number.isSafeInteger(row.callsUsed) &&
    row.callsUsed >= 0 && row.callsUsed <= limit &&
    Number.isSafeInteger(row.meteredCalls) && row.meteredCalls >= 0 && row.meteredCalls <= row.callsUsed &&
    Number.isSafeInteger(row.reportedTokens) && row.reportedTokens >= 0 && row.reportedTokens <= row.meteredCalls * 0xffffffff
}

// Local source checks and model review can both reject a proposal.
export function focusedRoles(state: BackgroundTask['reviewState'], workers: number[] | undefined, rejected: boolean,
  active: 'working' | 'stopped' | 'pending' | 'unknown', waiting: 'pending' | 'unknown') {
  if (rejected) {
    // Local source checks can reject both attempts without a reviewer call.
    // With a mixed receipt we don't know which attempt failed locally.
    const reviews = workers?.[4]
    if (reviews === 0) return { implement: 'failed', review: 'unknown' } as const
    if (reviews === 2) return { implement: 'saved', review: 'rejected' } as const
    return { implement: 'unknown', review: 'unknown' } as const
  }
  if (state === 'approved') return { implement: 'saved', review: 'approved' } as const
  if (state === 'checking' && workers?.[3]) {
    return { implement: 'saved', review: workers[4] ? active : waiting } as const
  }
  const drafting = state === 'requested' || state === 'repairing'
  return { implement: drafting ? active : waiting, review: waiting } as const
}

// A focused phase uses only the last two worker slots. Its single usage
// row combines implementation and independent review, including repairs.
export function focusedTask(t: NonNullable<Mission['task']>) {
  const { workerCalls: workers, callsUsed, meteredCalls, reportedTokens, phaseUsage } = t
  if (t.phases !== 1 || t.callLimit !== 4 || t.partner !== undefined || t.staged !== undefined ||
      !Array.isArray(workers) || workers.length !== 5 ||
      workers.some((n, i) => !Number.isInteger(n) || n < 0 || n > (i < 3 ? 0 : 2)) ||
      callsUsed !== workers[3] + workers[4] || workers[4] > workers[3] ||
      (t.completed === 1 && t.reviewState !== 'approved') ||
      (t.reviewState === 'approved' && !workers[4])) return false
  if (meteredCalls !== undefined || reportedTokens !== undefined) {
    if (meteredCalls == null || !Number.isInteger(meteredCalls) || meteredCalls < 0 || meteredCalls > callsUsed ||
        reportedTokens == null || !Number.isSafeInteger(reportedTokens) || reportedTokens < 0 ||
        reportedTokens > meteredCalls * 0xffffffff) return false
  }
  if (phaseUsage === undefined) return true
  const row = phaseUsage?.[0]
  return meteredCalls !== undefined && Array.isArray(phaseUsage) && phaseUsage.length === 1 &&
    !!row && Object.keys(row).length === 3 &&
    row.callsUsed === callsUsed && row.meteredCalls === meteredCalls && row.reportedTokens === reportedTokens
}

// Each research role has its own phase. Implementation and review share
// the last phase, so its aggregate alone cannot establish their split.
export function validWorkerUsage(task: NonNullable<Mission['task']>, focused = false) {
  const { workerUsage: workers, workerCalls: calls, phaseUsage: phases } = task
  if (!Array.isArray(workers) || workers.length !== limits.length ||
      !Array.isArray(calls) || calls.length !== limits.length ||
      !Array.isArray(phases) || phases.length !== (focused ? 1 : 4) ||
      !limits.every((limit, i) => validUsageRow(workers[i], focused && i < 3 ? 0 : limit) &&
        workers[i].callsUsed === calls[i]) ||
      calls[4] > calls[3] || (task.reviewState === 'approved' && !calls[4])) return false
  const fields = ['callsUsed', 'meteredCalls', 'reportedTokens'] as const
  for (const [i, phase] of phases.entries()) {
    if (!validUsageRow(phase, 4) || (!phase.callsUsed && (i < task.completed || task.staged === i + 1))) return false
    const final = i === phases.length - 1
    if (!fields.every(key => phase[key] === (final ? workers[3][key] + workers[4][key] : workers[i][key]))) return false
  }
  return fields.every(key => task[key] === workers.reduce((sum, row) => sum + row[key], 0))
}

// A phase can spend attempts before it publishes or even before an earlier
// phase has finished. Trust only a complete breakdown of the current totals.
export function phaseCounters(task: Pick<BackgroundTask,
  'phaseUsage' | 'phases' | 'callLimit' | 'completed' | 'staged' | 'callsUsed' | 'meteredCalls' | 'reportedTokens'>) {
  const { phaseUsage, phases, callLimit } = task
  if (!Array.isArray(phaseUsage) || phases < 2 || phases > 12 || phaseUsage.length !== phases ||
      callLimit == null || !Number.isInteger(callLimit) || callLimit > 40 * phases) return
  let used = 0, metered = 0, tokens = 0
  for (const [index, row] of phaseUsage.entries()) {
    if (!validUsageRow(row, callLimit) || (!row.callsUsed && (index < task.completed || task.staged === index + 1))) return
    used += row.callsUsed
    metered += row.meteredCalls
    tokens += row.reportedTokens
  }
  if (!used || used > callLimit || used !== task.callsUsed || metered !== task.meteredCalls ||
      tokens !== task.reportedTokens) return
  return phaseUsage
}

export function copyUsage(task: BackgroundTask, source: BackgroundTask) {
  const { callLimit, callsUsed, meteredCalls, reportedTokens, workerCalls, phaseUsage } = source
  Object.assign(task, { callLimit, callsUsed, meteredCalls, reportedTokens, workerCalls, phaseUsage,
    updated: Math.max(task.updated, source.updated) })
}

export function sameUsage(a: State['task'], b: State['task']) {
  if (a?.callsUsed !== b?.callsUsed || a?.callLimit !== b?.callLimit ||
      a?.meteredCalls !== b?.meteredCalls || a?.reportedTokens !== b?.reportedTokens) return false
  if (a?.phaseUsage === b?.phaseUsage) return true
  const left = a && phaseCounters(a), right = b && phaseCounters(b)
  if (!left || !right) return !left && !right
  return left.length === right.length && left.every((row, i) => row.callsUsed === right[i].callsUsed &&
    row.meteredCalls === right[i].meteredCalls && row.reportedTokens === right[i].reportedTokens)
}

export function usageTotals(task: BackgroundTask, compact = false) {
  const { phases, completed, callLimit, callsUsed, meteredCalls, reportedTokens, workerCalls } = task
  // Older tasks can begin accounting after some phases have been published.
  if (!Number.isInteger(phases) || phases < 2 || phases > 12 ||
      !Number.isInteger(completed) || completed < 0 || completed > phases ||
      callLimit == null || !Number.isSafeInteger(callLimit) || callLimit <= 0 ||
      callLimit < phases - completed || callLimit > 40 * phases ||
      callsUsed == null || !Number.isSafeInteger(callsUsed) || callsUsed < 0 || callsUsed > callLimit) return ''
  const metric = (label: string, value: string) => compact
    ? `<span>${label}<b>${h(value)}</b></span>` : `<span>${label} · ${h(value)}</span>`
  const attempts = metric(tr('Model attempts'), callsUsed + ' / ' + callLimit)
  // A corrupt measurement cannot erase a verified attempt count. Zero tokens can be a real reading.
  let usage = ''
  if (meteredCalls && reportedTokens != null && validUsageRow({ callsUsed, meteredCalls, reportedTokens }, callLimit)) {
    const coverage = meteredCalls < callsUsed ? ` (${meteredCalls} / ${callsUsed})` : ''
    usage = metric(compact ? tr('Reported tokens') : tr('Tokens by provider data'), reportedTokens.toLocaleString(locale) + coverage)
  }
  if (!workerCalls || !missionGoal(task)) return attempts + usage
  const rows = roles().map((name, i) =>
    `<li><span>${h(name)}</span><strong>${workerCalls[i]} / ${limits[i]}</strong></li>`)
  return attempts + usage + `<ol class="mission-roles" aria-label="${h(tr('Model attempts'))}">${rows.join('')}</ol>`
}

function phaseTable(task: BackgroundTask) {
  const counters = phaseCounters(task)
  if (!counters) return ''
  const titles = phaseTitles(task)
  const tokens = !!task.meteredCalls
  const rows = counters.map(({ callsUsed, meteredCalls, reportedTokens }, index) => {
    if (!callsUsed) return ''
    const count = meteredCalls ? reportedTokens.toLocaleString(locale) : '—'
    const coverage = meteredCalls < callsUsed ? ` <span>(${meteredCalls} / ${callsUsed})</span>` : ''
    const name = titles ? ` · <bdi>${h(titles[index])}</bdi>` : ''
    return `<tr><th scope="row">${index + 1}${name}</th><td>${callsUsed}</td>${tokens ? `<td>${count}${coverage}</td>` : ''}</tr>`
  })
  const partial = counters.some(row => row.meteredCalls < row.callsUsed)
  const review = task.reviewState && counters.at(-1)?.callsUsed
  return `<table${titles ? ' class="named-phases"' : ''} aria-label="${h(tr('Usage by phase'))}"><thead><tr>
    <th scope="col">${tr('Phase')}</th><th scope="col">${tr('Attempts')}</th>
    ${tokens ? `<th scope="col">${tr('Reported tokens')}</th>` : ''}
    </tr></thead><tbody>${rows.join('')}</tbody></table>
    ${tokens && partial ? `<small>${tr('Fractions show how many attempts reported tokens.')}</small>` : ''}
    ${review ? `<small>${tr('Review and correction attempts count toward the final phase.')}</small>` : ''}`
}

function phaseDetails(table: string) {
  return table ? `<details class="phase-usage"><summary>${tr('Usage by phase')}</summary><div>${table}</div></details>` : ''
}

export function taskUsage(task: BackgroundTask) {
  const totals = usageTotals(task)
  return totals ? `<div class="task-usage task-status">${totals}</div>${phaseDetails(phaseTable(task))}` : ''
}

// Keep the native summary and its keyboard focus while a receipt arrives.
export function refreshTaskUsage(card: HTMLElement, task: BackgroundTask) {
  const totals = card.querySelector('.task-usage')
  const details = card.querySelector('.phase-usage')
  const focused = card.querySelector('summary:focus, [data-act=taskReport]:focus')
  const top = focused?.getBoundingClientRect().top
  if (!totals) {
    details?.remove()
    const html = taskUsage(task)
    if (html) {
      const anchor = card.querySelector('.task-reports') ?? card.querySelector('.task-guidance') ?? card.querySelector('progress')
      if (anchor) anchor.insertAdjacentHTML('afterend', html)
      else card.insertAdjacentHTML('beforeend', html)
    }
  } else {
    const usage = usageTotals(task)
    if (usage) totals.innerHTML = usage
    else totals.remove()
    const table = usage && phaseTable(task)
    if (!table) details?.remove()
    else if (details) required('div', details).innerHTML = table
    else totals.insertAdjacentHTML('afterend', phaseDetails(table))
  }
  if (focused && !focused.isConnected) card.focus({ preventScroll: true })
  const feed = card.closest('#feed')
  if (feed && focused?.isConnected && top != null) feed.scrollTop += focused.getBoundingClientRect().top - top
}

// Only the private CLI supplies worker reservations. A chat name, the
// prompt text and a model's JSON alone cannot identify a development run.
export function missionGoal(task: State['task']): string | undefined {
  const calls = task?.workerCalls
  if (!task || task.id !== 'mission' || typeof task.runId !== 'string' || !/^[a-f0-9]{32}$/.test(task.runId) || task.phases !== 4 ||
      task.parallelism !== 2 || task.callLimit !== 16 || !task.reviewState || task.autoResume ||
      !Number.isInteger(task.completed) || task.completed < 0 || task.completed > 4 ||
      !Array.isArray(calls) || calls.length !== limits.length || !limits.every((limit, i) =>
        Number.isInteger(calls[i]) && calls[i] >= (i < task.completed || task.completed === 4 ? 1 : 0) && calls[i] <= limit) ||
      limits.reduce((sum, _, i) => sum + calls[i], 0) !== task.callsUsed) return
  if ((task.completed === 0 && (calls[1] || calls[2])) ||
      (task.completed < 3 && (calls[3] || calls[4]))) return
  const start = 'Prepare a small Rattle source edit for human review in the Ratchet repository.\nTask: '
  const end = '\nThe host will apply your proposed literal replacements in a separate branch and run checks.\n'
  const files = '\nAllowed files and their opening excerpts follow.\n'
  const prompt = task.prompt
  if (typeof prompt !== 'string' || !prompt.startsWith(start)) return
  const boundary = prompt.indexOf(end)
  if (boundary <= start.length || boundary !== prompt.lastIndexOf(end) || prompt.indexOf(files) < boundary) return
  const goal = prompt.slice(start.length, boundary).trim()
  return goal || undefined
}

// Keep the provider's original JSON accessible. A model review only
// releases a draft, not proof of the candidate or a change to the checkout.
export function missionPatch(raw: string) {
  if (raw.length > 65536) return
  let proposal
  try { proposal = JSON.parse(raw) } catch { return }
  const heading = (value: unknown, limit: number) => typeof value === 'string' && value.trim() &&
    !/[\p{Cc}\p{Cs}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(value) && new TextEncoder().encode(value).length <= limit
  if (!proposal || Object.keys(proposal).length !== 3 || !heading(proposal.title, 120) ||
      !heading(proposal.summary, 800) || !Array.isArray(proposal.edits)) return
  const { title, summary, edits } = proposal
  // Count every string token, including field names. JSON.parse alone
  // silently discards duplicate keys, including escaped spellings.
  if (!edits.length || edits.length > 32 || raw.match(/"(?:[^"\\]|\\.)*"/g)?.length !== 5 + edits.length * 6) return
  const changes = []
  for (const edit of edits) {
    if (!edit || Object.keys(edit).length !== 3 || typeof edit.path !== 'string' || edit.path.length > 512 ||
        !/^src\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.rt$/.test(edit.path) ||
        typeof edit.old !== 'string' || !edit.old || typeof edit.input !== 'string' || edit.input === edit.old) return
    changes.push('<details class="mission-edit"><summary><code>' + h(edit.path) + '</code></summary>' +
      editPreview(edit.old, edit.input) + '</details>')
  }
  return '<section class="mission-patch"><small>' + tr('Draft') + ' · Rattle</small><strong>' + h(title) +
    '</strong><div>' + h(summary) + '</div>' + changes.join('') +
    '<details class="mission-json"><summary>JSON</summary><pre dir="ltr">' + h(raw) + '</pre></details></section>'
}
