import { reportSource, runQuantity } from './local-reports.js'
import { proofBadge } from './proof.js'
import { recoveryDetails } from './preview.js'
import type { State, Plan, ToolPlan, Job, Review, Message, RunReceipt, RunReport } from '../types.js'
import { frequency, offset, zone, runDate } from './calendar.js'
import { dayPicker, presetNames } from './schedule-time.js'
import { tr, localized } from '../i18n.js'
import { h, button, ib, date, liveLabel } from '../controls.js'
import { copyLink } from '../inside.js'
import { icon } from '../art.js'

export const examples: Record<string, string[]> = localized(() => ({
  clock: [
    tr('On weekdays at 9 AM, tell me what changed in the project'),
    tr('Every Monday at 10 AM, send me a file list'),
    tr('Remind me to take a break every two hours'),
  ],
  evolve: [
    tr('Reply briefly, without introductions'),
    tr('When writing code, add a run example'),
    tr('If data is missing, ask one question'),
  ],
}))
export const heading = (k: string) => (k === 'clock' ? tr('What to assign to Hex?') : tr('How should Hex respond differently?'))
const formTitle = (k: string) => (k === 'clock' ? tr('Set up task') : tr('Preview response'))
const templates = (k: string) =>
  examples[k].map((x, i) => button('hexSample', k === 'clock' ? 'clock' : 'chat', x, i, 'sample')).join('')
export function requestForm(k: string, text = '', compact = false) {
  const task = k === 'clock'
  return `<form class="hex-request" data-flow="${k}">
 <textarea name="input" rows="3" maxlength="${task ? 1600 : 700}" required aria-label="${heading(k)}" placeholder="${task ? tr('For example, on Fridays at 17:00 send a summary from TODO.md') : tr('For example, start with the conclusion, leave details for the end')}">${h(text)}</textarea>
 <div class="hex-bottom">${task ? button('writeScript', 'terminal', 'Rattle', '', 'quiet', tr('Write script manually')) : ''}<button class="primary">${formTitle(k)}${icon('right', 16)}</button></div>
 <div class="hex-error" role="alert"></div>
 ${compact ? '' : `<div class="samples"><small>${tr('Try')}</small>${templates(k)}</div>`}
 </form>`
}
function runButton(id: string, pending: boolean) {
  return pending
    ? `<span class="run-wait" role="status">${icon('clock', 16)}${tr('Waiting for report')}</span>`
    : button('runJob', 'play', tr('Run'), id, 'quiet')
}

// The digest identifies the approved program, even when execution is
// uncertain. It cannot certify that this action completed successfully.
export function runEvidence(run: RunReceipt) {
  const { runId, scheduledFor, executable } = run
  if (!runId || !/^[a-f0-9]{32}$/.test(runId) || scheduledFor === undefined ||
      !Number.isSafeInteger(scheduledFor) || scheduledFor < 0) return ''
  const when = scheduledFor ? tr('Scheduled run') + ' · ' + date(scheduledFor) : tr('Manual run')
  const recovered = run.recovered && run.status !== 'unknown' ? tr('Report recovered') + ' · ' : ''
  const program = executable && /^[a-fA-F0-9]{64}$/.test(executable)
    ? `<small>${tr('Approved executable')} · SHA-256</small><code>${h(executable)}</code>` : ''
  return `<details class="run-evidence"><summary>${recovered}${when}</summary><small>${tr('Run ID')}</small><code>${h(runId)}</code>${program}</details>`
}

export function unknownReport() {
  return `<div class="run-unknown">${tr('The outcome could not be confirmed. Hex did not repeat the action.')}</div>`
}

function reportLabel(run: RunReport, latest = false) {
  if (run.status === 'unknown') return tr('Outcome unknown')
  if (run.ok === false) return tr('Error')
  if (run.recovered) return tr('Report recovered')
  return latest ? tr('Last report') : tr('Report ready')
}

function reportBody(s: State, run: RunReport) {
  const body = run.status === 'unknown' ? unknownReport() : runQuantity(s, run)?.html || `<div class="pre">${h(run.result)}</div>`
  return body + runEvidence(run)
}

function schedules(s: State) {
  const cards = s.jobs
    .map((j) => {
      const info = j.cron
        ? frequency(j.cron) + ' · ' + zone(j.offset)
        : `${tr('Interval in minutes')} · ` + j.minutes
      const result = s.history.findLast(x => x.id === j.id && (!x.runId || x.executable === (j.executable || '')))
      const pending = s.pendingRuns?.includes(j.id) === true
      const toggle = j.paused
        ? button('resumeJob', 'play', tr('Enable'), j.id, 'quiet')
        : button('pauseJob', 'pause', tr('Pause'), j.id, 'quiet')
      return `<article class="job" data-job="${h(j.id)}" data-run-guard="${h(s.runGuards?.[j.id])}">
   <div class="row"><span class="job-icon">${icon('clock', 20)}</span><div class="grow"><h3>${h(j.title || j.id)}</h3><small>${h(info)}</small></div>${j.script ? ib('editJob', 'edit', tr('Edit task'), j.id) : ''}${ib('unschedule', 'trash', tr('Delete task'), j.id)}</div>
   ${j.localTool && j.sourceKind ? `<p>${tr('No model')} · ${reportSource(j.sourceKind)}</p>${proofBadge(j.executable, 'verify')}` : `<p class="pre">${h(j.prompt)}</p>`}
   <div class="next-run ${j.paused ? 'paused' : ''}">${j.revoked ? (j.sourceKind === 'skill' ? tr('Report revoked') : tr('Tool revoked')) : j.paused ? tr('Paused') : `${tr('Next run')} · ` + runDate(j.next, j.offset || offset())}</div>
   ${result ? `<details><summary>${reportLabel(result, true)} · ${date(result.time)}</summary>${reportBody(s, result)}</details>` : ''}
   <div class="job-actions">${j.revoked ? '' : runButton(j.id, pending)}${!j.revoked && (j.script || j.localTool) ? toggle : ''}${copyLink('#/scripts/' + j.id)}${s.sessions.some((x) => x.id === 'job-' + j.id) ? button('open', 'chat', tr('Reports'), 'job-' + j.id, 'quiet') : ''}</div>
   </article>`
    })
    .join('')
  return `${
    cards
      ? `<div class="row flow-title"><h1 class="grow">${tr('Schedule')}</h1>${button('makeJob', 'plus', tr('Task'), '', 'primary')}</div>${cards}`
      : `<h1>${heading('clock')}</h1><p>${tr('Describe what to do and when. Hex will prepare the script and show upcoming runs. Reports will arrive in a separate chat.')}</p>${requestForm('clock')}`
  }
 ${
   s.history.length
     ? `<details class="hex-history"><summary>${tr('Recent runs')}</summary>${s.history
         .slice()
         .reverse()
         .map(
           (j) =>
             `<div><small>${date(j.time)} · ${h(j.title || j.id)} · ${reportLabel(j)}</small>${reportBody(s, j)}</div>`,
         )
         .join('')}</details>`
     : ''
 }`
}
function corrections(s: State) {
  // On a language redraw the visual picker is built before form values
  // are restored. Keep its caption and the requested chat in sync.
  const selected = globalThis.document?.querySelector<HTMLSelectElement>('.correction-picker select')?.value
  const options = (s.sessions || []).map(chat =>
    `<option value="${h(chat.id)}"${selected === chat.id ? ' selected' : ''}>${h(chat.title || chat.id)}</option>`).join('')
  return `<section class="hex-rules tool-corrections">
    <div class="row"><h2 class="grow">${tr('Tool corrections')}</h2>${button('insert', 'plus', tr('Create tool'), 'tool', 'quiet')}</div>
    ${options ? `<form class="hex-panel correction-history">
      <p>${tr('Select a chat to review corrections in its last 256 messages.')}</p>
      <div class="correction-picker">
        <select name="correctionChat" aria-label="${tr('Recent chats')}">${options}</select>
        <button type="submit" class="primary">${tr('View result')}</button>
      </div>
      <div class="hex-error" role="alert"></div>
      <div class="correction-list" aria-live="polite"></div>
    </form>` : `<small>${tr('No chats yet.')}</small>`}
  </section>`
}

// A decision closes a proposal. It cannot tell us whether its executable
// is still installed today. Keep all actions in the original chat.
export function correctionHistory(messages: Message[], id: string) {
  const rows = messages.slice(-256)
  const latest = rows.findLastIndex(row => row.role === 'plan' || row.decision)
  const cards: string[] = []
  for (let n = rows.length - 1; n >= 0; n--) {
    const row = rows[n]
    if (row.role !== 'plan' || row.decision || typeof row.content !== 'string') continue
    let plan: ToolPlan
    try { plan = JSON.parse(row.content) } catch { continue }
    const detail = recoveryDetails(plan)
    if (!detail) continue
    cards.push(`<article><div class="row"><strong class="grow">/use ${h(plan.title)}</strong>
      <small>${n === latest ? tr('Pending review') : tr('Closed')}</small></div>
      ${row.time ? `<small>${date(row.time)}</small>` : ''}${detail}</article>`)
  }
  return (cards.join('') || `<p>${tr('No correction evidence in these messages.')}</p>`) +
    button('open', 'chat', tr('Open chat'), id, 'quiet')
}

export function workflow(s: State, k: string) {
  return `<div class="scroll"><div class="flow">
 ${
   k === 'clock'
     ? schedules(s)
     : `<h1>${heading(k)}</h1>
 <p>${tr('Describe your preference in your own words. Hex will show a sample response, and you decide whether to save the rule.')}</p>
 ${requestForm('evolve', '', !!s.policy)}
 ${s.policy || s.previous ? `<section class="hex-rules"><div class="row"><h2 class="grow">${tr('Hex rules')}</h2>${ib('rules', 'edit', tr('Edit rules'))}</div><div class="pre">${h(s.policy || tr('Base instruction'))}</div>${s.previous ? button('rollback', 'history', tr('Revert to previous version'), '', 'quiet') : ''}</section>` : ''}
 ${corrections(s)}`
 }
 </div></div>`
}

export function chatPlan(row: Message, active: boolean, job: Job | false | undefined, admin: boolean, pending: boolean, guard?: string) {
  if (job) {
    return `<article class="live-job" data-run-task="${h(job.id)}" data-run-guard="${h(guard)}"><div class="row"><span class="job-icon">${icon('clock', 18)}</span><div class="grow"><strong>${h(job.title)}</strong><small>${h(frequency(job.cron))} · ${zone(job.offset)}</small></div>
   ${admin ? ib('editInThread', 'edit', tr('Edit task'), job.id) : ''}</div>
   ${admin ? `<div class="job-actions">${runButton(job.id, pending)}${job.paused ? button('resumeJob', 'play', tr('Enable'), job.id, 'quiet') : button('pauseJob', 'pause', tr('Pause'), job.id, 'quiet')}${copyLink('#/scripts/' + job.id)}</div>` : ''}</article>`
  }

  const data = JSON.parse(row.content)
  if (!active)
    return `<div class="plan-old">${icon('clock', 16)} ${h(data.title)} · ${h(frequency(data.cron))}</div>`
  return planCard(data, false, true)
}

export function planCard(plan: Plan, edit = false, inline = false) {
  // HTML consumes the first newline in a textarea. Supply one so that
  // leading blank lines survive. CR and NUL still change during parsing,
  // so a receipt for such a draft would describe different source.
  const summary = /[\r\0]/.test(plan.script) ? '' : reviewResult(plan)
  const shift = plan.offset ?? offset()
  return `<form id="${inline ? (edit ? 'chatEdit' : 'chatPlan') : 'jobPlan'}" class="hex-panel ${inline ? 'in-plan' : ''}" data-token="${h(plan.token || '')}" data-offset="${h(shift)}" data-job="${h(plan.id || plan.token)}">
 ${inline && edit ? `<div class="plan-head"><strong>${liveLabel('Edit task')}</strong>${ib('cancelEdit', 'close', tr('Cancel'))}</div>` : inline ? `<div class="plan-head">${icon('clock', 18)}<strong>${tr('Hex plan')}</strong>${button('revisePlan', 'chat', tr('Edit'), plan.token, 'quiet')}${ib('cancelPlan', 'close', tr('Cancel'), plan.token)}</div>` : ''}
 <label>${liveLabel('Name')}<input name="title" value="${h(plan.title)}" maxlength="95" required></label>
 <div class="plan-time"><div class="job-icon">${icon('clock', 20)}</div><div><strong id="freq">${h(frequency(plan.cron))}</strong><small>${zone(shift)} · ${tr('Fixed timezone')}</small></div></div>
 <div id="nextDates" aria-live="polite"></div>
 <div id="jobSummary" aria-live="polite">${summary}</div>
 <details><summary>${liveLabel('Edit schedule')}</summary>
 <div class="cron-picks">${presetNames().map((x, i) => button('cronPreset', null, x, i, 'quiet')).join('')}</div>
 ${dayPicker()}
 <label id="timeLabel">${liveLabel('Run time')}<input id="localTime" type="time"></label>
 <details><summary>${liveLabel('Cron expression')}</summary>
 <label>Cron<input name="cron" value="${h(plan.cron)}" placeholder="0 9 * * 1-5" maxlength="128" required></label>
 </details></details>
 <details ${!plan.prompt ? 'open' : ''}><summary>${liveLabel('Rattle script')}</summary>
 <label>${liveLabel('Task code')}<textarea spellcheck="false" name="script" rows="5" required>\n${h(plan.script)}</textarea></label>
 <div class="verify-row">${button('verifyJob', 'shield', tr('Verify without running'), '', 'secondary')}</div>
 <small><code>fn run()</code> · ${liveLabel('Up to 8 reads per run')}<br>
 ${liveLabel('Find changes')} — <code>hex::diff(".")</code><br>
 ${liveLabel('List files')} — <code>hex::files(".")</code><br>
 ${liveLabel('Read file')} — <code>hex::load("TODO.md")</code><br>
 ${liveLabel('Find in memory')} — <code>hex::memory("…")</code><br>
 ${liveLabel('Message')} — <code>println!("…")</code></small>
 </details>
 <div class="hex-hint">${icon('chat', 16)} ${liveLabel('Reports will appear in a separate Hex chat.')}</div>
 <div class="hex-error" role="alert"></div>
 <div class="dry-run pre" hidden></div>
 <div class="hex-bottom">${button('testJob', 'play', tr('Test run'), '', 'quiet')}<button class="primary">${edit ? tr('Save') : tr('Enable')}</button></div>
 </form>`
}

// Show the operations observed by the runner, never infer them from source text.
export function reviewResult(plan: Review) {
  if (typeof plan.checked !== 'string') return proofBadge(plan.proof)
  const names: Record<string, string> = {
    changes: tr('Find changes'),
    list: tr('List files'),
    read: tr('Read file'),
    recall: tr('Find in memory'),
    post: tr('Message'),
    agent: tr('Assignment'),
    ask: tr('Prepare report'),
  }
  const aliases: Record<string, string> = { diff: 'changes', files: 'list', load: 'read', memory: 'recall' }
  const calls = plan.checked.split(',')
  // Hex withholds data-dependent output but still records SDK reads.
  // Show the trace and the source check without copying workspace data.
  const withheld = plan.sample === '' && calls.some(key => Object.hasOwn(aliases, key))
  const linked = plan.outputCheck === 'report' && (withheld || (typeof plan.sample === 'string' && plan.sample.trim()))
  const proof = proofBadge(plan.proof, undefined, linked ? 'report' : undefined)
  const steps = calls.map(key => names[aliases[key] || key]).filter(Boolean)
  const detail = plan.sample || [...new Set(steps)].join(' → ')
  return `${proof}${detail ? `<div class="build-preview pre">${h(detail)}</div>` : ''}`
}
