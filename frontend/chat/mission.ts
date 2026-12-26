import type { State, BackgroundTask } from '../types.js'
import { locale, tr } from '../i18n.js'
import { h } from '../controls.js'
import { editPreview } from './markdown.js'

// The receipt orders these counters by role, independently of the model's outline.
const limits = [4, 4, 4, 2, 2]
const roles = () => [tr('Planner'), tr('Source researcher'), tr('Boundary researcher'), tr('Implementer'), tr('Reviewer')]

export function phaseRole(phase: number) {
  return `<strong class="mission-role">${h(roles()[phase - 1])}</strong>`
}

export function shortGoal(goal: string) {
  const firstLine = goal.split(/[\r\n]/, 1)[0]
  const title = firstLine.match(/^.{1,63}?[.!?](?=\s|$)/u)?.[0] ?? firstLine
  const points = Array.from(title)
  return points.length > 64 ? points.slice(0, 63).join('').trimEnd() + '…' : title
}

// Keep a name edited by a human. Only replace the default title saved by
// Task::begin, which is the first 64 characters of the host's envelope.
export function missionSessions(records: State['sessions'], task: State['task']) {
  const goal = missionGoal(task)
  if (!task || !goal) return records
  const original = Array.from(task.prompt).slice(0, 64).join('')
  return records.map(row => row.id === task.id && row.title === original ? { ...row, title: shortGoal(goal) } : row)
}

export function taskUsage(task: BackgroundTask) {
  const { callLimit, callsUsed, meteredCalls, reportedTokens, workerCalls } = task
  if (callLimit == null || callsUsed == null) return ''
  const attempts = `<span>${tr('Model attempts')} · ${h(callsUsed)} / ${h(callLimit)}</span>`
  const coverage = meteredCalls && meteredCalls < callsUsed ? ` (${meteredCalls} / ${callsUsed})` : ''
  const usage = meteredCalls && reportedTokens != null
    ? `<span>${tr('Tokens by provider data')} · ${h(reportedTokens.toLocaleString(locale) + coverage)}</span>` : ''
  if (!workerCalls || !missionGoal(task)) return attempts + usage
  const rows = roles().map((name, i) =>
    `<li><span>${h(name)}</span><strong>${workerCalls[i]} / ${limits[i]}</strong></li>`)
  return attempts + usage + `<ol class="mission-roles" aria-label="${h(tr('Model attempts'))}">${rows.join('')}</ol>`
}

// Only the private CLI supplies worker reservations. A chat name, the
// prompt text and a model's JSON alone cannot identify a development run.
export function missionGoal(task: State['task']): string | undefined {
  const calls = task?.workerCalls
  if (!task || task.id !== 'mission' || !/^[a-f0-9]{32}$/.test(task.runId) || task.phases !== 4 ||
      task.parallelism !== 2 || task.callLimit !== 16 || !task.reviewState || task.autoResume ||
      !Number.isInteger(task.completed) || task.completed < 0 || task.completed > 4 ||
      !Array.isArray(calls) || calls.length !== limits.length || !calls.every((count, i) =>
        Number.isInteger(count) && count >= (i < task.completed || task.completed === 4 ? 1 : 0) && count <= limits[i]) ||
      calls.reduce((sum, n) => sum + n, 0) !== task.callsUsed) return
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
