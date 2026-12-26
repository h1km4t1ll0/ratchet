import { operand, installedRun, reportOperand } from './local.js'
import { taskCard, taskReports } from './tasks.js'
import { mcpReply } from './mcp.js'
import { proofBadge, proofError } from '../hex/proof.js'
import type { State, Message, ToolPlan, Plan } from '../types.js'
import { tr } from '../i18n.js'
import { chatQuantity } from '../hex/local-reports.js'
import { chatPlan, runEvidence, unknownReport } from '../hex/plans.js'
import { editPreview, markdown, settingPreview } from './markdown.js'
import { reasoningSlot } from './reasoning.js'
import { icon as i } from '../art.js'
import { h, button, ib, date } from '../controls.js'
import { csvAction, exportCard, csvReadback } from './exports.js'
import { fileCount } from '../hex/counts.js'
import { toolPlan, packingBreakdown } from '../hex/preview.js'
import { tools } from '../ui.js'

export function chat() {
  const trigger = 'type="button" aria-haspopup="dialog" aria-controls="quick" aria-expanded="false"'
  return `<div class="scroll" id="feed"></div>
  <form class="composer" id="compose">
    <div class="box"><div id="intent" hidden></div><textarea name="input" aria-label="${tr('Message')}" placeholder="${tr('Type a message')}" maxlength="16000" rows="2" required></textarea>
    <div class="tools" role="listbox" aria-label="${tr('Commands')}"></div><div class="bar">
      <button ${trigger} data-act="quickCommands" aria-keyshortcuts="Control+/ Meta+/" aria-label="${tr('Commands and tools')}">${i('plus', 22)}</button>
      <button ${trigger} class="mode-btn" data-act="permissions"></button>
      <div class="grow"></div>
      <button ${trigger} class="provider" data-act="quickModel"></button>
      <button class="send" aria-label="${tr('Send')}">${i('arrow', 21)}</button>
    </div></div>
  </form><div id="quick" class="quick" role="dialog" hidden></div>`
}
function verificationShortcut() {
  return `<button type="button" class="verify-link" data-act="writeScript" data-id="verify">
    ${i('shield', 25)}
    <span><strong>${tr('Verify Rattle code')}</strong>
      <small>${tr('Catch a bug the sample misses. No model needed.')}</small></span>
    ${i('right', 17)}
  </button>`
}

function welcome(s: State, admin: boolean) {
  const offline = s.config.provider === 'offline'
  const files = s.config.tools.split(',').includes('list')
  const shortcuts = [
    admin ? button('limitExample', null, tr('Check a text limit')) : '',
    button('chatSchedule', null, tr('Schedule a task')),
    files ? button('run', null, s.project ? tr('Project root') : tr('Show files'), s.project ? '/project' : '/list') : '',
    offline ? button('picker', null, tr('Connect model')) : button('commands', null, tr('All commands')),
    admin ? verificationShortcut() : '',
  ]
  return `<div class="empty">
    <div class="greeting">
      <button type="button" class="hex-play" data-act="hex" title="${tr('Hex · Ferret mechanic')}" aria-label="${tr('Change Hex’s pose')}">
        <span class="hex" data-pose="ready" aria-hidden="true"></span>
        <picture aria-hidden="true">
          <source media="(prefers-reduced-motion: no-preference)" srcset="/ratchet-turn.webp">
          <img width="112" height="112" src="/ratchet-3d.webp" alt="">
        </picture>
      </button>
      <h1>${tr('What can Hex do for you?')}</h1>
      <p>${offline ? tr('Start with tools or connect a model.') : tr('Ask a question or schedule a recurring task.')}</p>
    </div>
    <div class="suggestions">${shortcuts.join('')}</div>
  </div>`
}

// Only the private CLI supplies worker reservations. A chat name, the
// prompt text and a model's JSON alone cannot identify a development run.
export function missionGoal(task: State['task']): string | undefined {
  const calls = task?.workerCalls
  if (!task || task.id !== 'mission' || !/^[a-f0-9]{32}$/.test(task.runId) || task.phases !== 4 ||
      task.parallelism !== 2 || task.callLimit !== 16 || !task.reviewState || task.autoResume ||
      !Array.isArray(calls) || calls.length !== 5 || !calls.every((count, i) =>
        Number.isInteger(count) && count >= (i < task.completed ? 1 : 0) && count <= (i < 3 ? 4 : 2)) ||
      calls.reduce((sum, n) => sum + n, 0) !== task.callsUsed) return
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
function missionPatch(raw: string) {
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

export function feed(s: State, messages: Message[], waiting: boolean, admin: boolean, session: string, checkingScript = false, tenant = 'default') {
  const current = admin && s.task?.id === session ? s.task : null
  // Keep the summary with the last phase. A later question or a tool
  // catalog should be the most recent content when the chat opens.
  const done = current?.status === 'completed'
  const last = done ? messages.findLastIndex(m => m.taskRun === current.runId) : -1
  const next = last < 0 ? -1 : messages.findIndex((m, n) => n > last && m.role === 'user')
  const reports = current && (!done || last >= 0) ? taskReports(current, messages) : null
  const first = messages[0]
  const mission = current && (!first || (first.role === 'user' && first.taskRun === current.runId &&
    first.phase === 1 && first.phases === 4 && first.content === current.prompt && !first.local &&
    !messages.slice(1).some(row => row.taskRun === current.runId && row.phase === 1)))
    ? missionGoal(current) : undefined
  const task = current && reports ? taskCard(current, reports, mission) : ''
  if (!messages.length && !waiting && !task) return welcome(s, admin)
  return `<div class="thread">${messages
    .map((m, n) => {
      const text = h(m.content)
      if (m.role === 'plan') {
        const plan: ToolPlan | (Plan & { kind?: 'schedule' }) = JSON.parse(m.content)
        const { token } = plan
        const active = admin && n === messages.findLastIndex((row) => row.role === 'plan' || row.decision)
        if (plan.kind === 'tool') return toolPlan(plan, active)
        const job = messages.some((row) => row.decision === token) && s.jobs.find((j) => j.id === token)
        return chatPlan(
          m,
          active,
          job,
          admin,
          !!job && s.pendingRuns?.includes(job.id) === true,
          job ? s.runGuards?.[job.id] : undefined,
        )
      }
      if (m.role === 'user') {
        if (m.taskRun && Number.isInteger(m.phase) && Number.isInteger(m.phases) &&
            m.phase! > 0 && m.phase! <= m.phases! && m.phases! <= 12) {
          const label = mission && n === 0 ? h(mission) : text
          const goal = m.phase === 1 ? `<div class="msg user pre"><span>${label}</span></div>` : ''
          return `${goal}<div class="task-phase">${i('route', 15)}${tr('Background task')} · ${m.phase} / ${m.phases}</div>`
        }
        const reuse = m.local === true && admin && !m.content.trimStart().startsWith('/')
          ? ib('reuseLocal', 'refresh', tr('Reuse query'), n) : ''
        const save = admin && !m.content.trimStart().startsWith('/') ? ib('skillFromMessage', 'skill', tr('Save skill'), n) : ''
        return `${n === next ? task : ''}<div class="msg user pre"><span>${text}</span>${reuse}${save}</div>${reasoningSlot(session, m.time)}`
      }
      if (m.job && m.status === 'unknown')
        return `<div class="msg"><strong>${tr('Outcome unknown')}</strong> · ${date(m.time)}${unknownReport()}${runEvidence(m)}</div>`
      if (m.role === 'assistant') {
        const reply = mcpReply(messages, n, session, admin && !waiting, s)
        if (reply) return reply
        const phase = reports?.get(n)
        const target = phase ? ` data-task-report="${phase}" tabindex="-1"` : ''
        const back = phase ? button('taskOverview', 'down', tr('Background task'), phase, 'quiet task-return') : ''
        const proposal = mission && phase === 4 && done && current.reviewState === 'approved' &&
          reports?.size === 4 && [...reports].every(([index, step]) => {
            const row = messages[index]
            return row.taskReport === current.runId && row.base === step - 1 && !!row.attempt
          })
        const content = proposal ? missionPatch(m.content) || `<div class="pre">${text}</div>`
          : chatQuantity(s, session, m)?.html || `<div class="pre">${markdown(m.content, admin)}</div>`
        return `<div class="msg"${target}><div class="author"><img src="/mark.svg" alt="">Ratchet <small>${date(m.time)}</small><div class="grow"></div>${ib('copy', 'copy', tr('Copy'), n)}${admin ? ib('noteDraft', 'memory', tr('Add to memory'), n) : ''}${button('feedback', 'evolve', tr('Improve'), n, 'quiet feedback', tr('How should Hex respond differently?'))}</div>${content}${runEvidence(m)}${back}</div>`
      }
      if (m.role === 'error') return `<div class="msg danger pre">${proofError(tr(m.content))}${runEvidence(m)}</div>`
      if (m.role === 'export_receipt') {
        const enabled = s.config.tools.split(',')
        return exportCard(messages, n, tenant, admin && !waiting && enabled.includes('read'), enabled.includes('skill'))
      }
      if (m.role === 'observation' || m.role === 'count_receipt') return ''
      if (m.role === 'action' && messages[n + 2]?.role === 'count_receipt') {
        const receipt = fileCount(messages, n, !waiting && s.config.tools.split(',').includes('read'))
        if (receipt) return receipt
      }
      const observation = messages[n + 1]?.role === 'observation' ? messages[n + 1].content : ''
      const csv = csvAction(m)
      if (csv) {
        const label = csv.tool === 'sum_csv' ? tr('Sum a column') : tr('Filter rows')
        const edit = admin && s.config.tools.split(',').includes('read') ? ib('editCsv', 'table', tr('Edit'), n) : ''
        // Retain the older inline trace for chats without a dedicated event.
        const path = messages[n + 6]?.role === 'export_receipt' ? undefined : csvReadback(messages, n, tenant)
        const receipt = path ? `<div class="csv-receipt">${i('check', 17)}<span>${tr('File matched the result on readback')}<bdi>${h(path)}</bdi></span></div>` : ''
        return `<details class="csv-trace"><summary>${h(label)} · ${h(csv.path)}</summary>
          <div class="row"><code class="grow">/${csv.tool} ${h(csv.path)} ${h(csv.column)} ${h(csv.filter)}</code>${edit}</div>
          <pre>${h(observation)}</pre>${receipt}</details>`
      }
      let tool = ''
      let path = ''
      try {
        const action = JSON.parse(m.content)
        tool = typeof action.tool === 'string' ? action.tool : ''
        if (m.role === 'action' && operand(messages, n) &&
          (observation === 'true' || observation === 'false' || /^(?:0|[1-9]\d{0,15})$/.test(observation))) {
          if (tool === 'preview_tool' && messages[n + 2]?.role === 'plan') return ''
          const badge = proofBadge(action.proof)
          if (tool === 'run_tool' && badge) {
            const run = admin && !waiting && installedRun(messages, n)
            const inspect = run && s.custom?.includes(run.id)
              ? button('inspectTool', 'shield', tr('Try your own input'), action.path, 'quiet') : ''
            const schedule = inspect && reportOperand(messages, n)
              ? button('scheduleAnswer', 'clock', tr('Schedule report'), n, 'quiet') : ''
            const review = inspect
              ? schedule + button('deleteSavedTool', 'trash', tr('Delete'), n, 'quiet', tr('Delete') + ' · ' + action.path) : ''
            return `<div class="msg saved-run" data-step="${n}"><strong>${tr('Ran the saved tool without a model')}</strong>
              <code>${h(action.path)}</code>${packingBreakdown(action.packing, observation)}${badge}${inspect}${review}</div>`
          }
        }
        const setting = m.role === 'action' && tool === 'set_ini' && settingPreview(action)
        if (setting) {
          const failed = observation.startsWith('error: ')
          return `<details class="ini-trace"><summary>${h(action.path)} · [${h(action.section)}] ${h(action.key)}</summary>
            ${setting}<pre${failed ? ' class="danger"' : ''}>${h(observation)}</pre></details>`
        }
        if (m.role === 'action' && tool === 'edit' && typeof action.path === 'string' &&
            typeof action.old === 'string' && typeof action.input === 'string') {
          const failed = observation.startsWith('error: ')
          return `<details class="edit-trace"><summary>${tr('Replace file fragment')} · ${h(action.path)}</summary>
            ${editPreview(action.old, action.input)}<pre${failed ? ' class="danger"' : ''}>${h(observation)}</pre></details>`
        }
        path = typeof action.path === 'string' ? action.path : tool === 'list' ? '.' : ''
      } catch {}
      const failed = observation.startsWith('error: ')
      const outside = path.startsWith('/') && failed
      const label = path === '.' ? tr('Workspace') : path
      const warning = outside ? `<div class="msg danger pre">${h(tr(observation.slice(7)))}</div>` : ''
      const [glyph, title] = Object.hasOwn(tools, tool) ? tools[tool] : ['tool', tool || tr('Tool')]
      const status = failed ? `<small class="danger">${tr('Error')}</small>` : ''
      const output = observation
        ? `<small>${tr('Actual output')}</small><pre dir="auto"${failed ? ' class="danger"' : ''}>${h(observation)}</pre>` : ''
      return `<details class="tool-trace" data-trace="${h(m.time)}">
        <summary>${i(glyph, 16)}<span><bdi>${h(title)}</bdi>${status}${label ? `<bdi class="trace-target">${h(label)}</bdi>` : ''}</span></summary>
        <div class="trace-data"><small>${tr('Input')}</small><pre dir="ltr">${text}</pre>${output}</div>
      </details>${warning}`
    })
    .join('')}${next < 0 ? task : ''}${waiting ? `<p class="row" role="status"><span class="hex" data-pose="dive" aria-hidden="true"></span>${checkingScript ? tr('Writing and checking the script') : tr('Working on it…')}</p>` : ''}</div>`
}
