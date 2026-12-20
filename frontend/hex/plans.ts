import { proofBadge } from './proof.js'
import type { State, Plan, Job, Review, Message } from '../types.js'
import { tr, localized, locale } from '../i18n.js'
import { h, button, ib, date } from '../controls.js'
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
export const offset = () => String(-new Date().getTimezoneOffset())
export const zone = (n: string) =>
  `UTC${+n < 0 ? '−' : '+'}${String(Math.floor(Math.abs(+n) / 60)).padStart(2, '0')}:${String(Math.abs(+n) % 60).padStart(2, '0')}`
export const runDate = (t: number, n: string) =>
  new Date(t + Number(n) * 60000).toLocaleString(locale, {
    timeZone: 'UTC',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  })
export function frequency(cron: string) {
  const [m, hh, d, mo, w] = cron.trim().split(/\s+/)
  if (d === '*' && mo === '*') {
    if (hh === '*' && w === '*' && m === '*') return tr('Every minute')
    if (hh === '*' && w === '*' && m === '0') return tr('Every hour')
    if (hh?.startsWith('*/') && m === '0' && w === '*') return `${tr('Interval in hours')} · ` + hh.slice(2)
    if (hh === '*' && w === '*' && m.startsWith('*/')) return `${tr('Interval in minutes')} · ` + m.slice(2)
    if (/^\d+$/.test(m) && /^\d+$/.test(hh)) {
      const when =
        w === '*'
          ? tr('Every day')
          : w === '1-5'
            ? tr('On weekdays')
            : /^[0-7]$/.test(w)
              ? new Date(2023, 0, 1 + Number(w)).toLocaleDateString(locale, { weekday: 'long' })
              : null
      if (when) return when + ' · ' + hh.padStart(2, '0') + ':' + m.padStart(2, '0')
    }
  }
  return 'Cron · ' + cron
}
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
function schedules(s: State) {
  const cards = s.jobs
    .map((j) => {
      const info = j.cron
        ? frequency(j.cron) + ' · ' + zone(j.offset)
        : `${tr('Interval in minutes')} · ` + j.minutes
      const result = s.history.findLast((x) => x.id === j.id)
      const toggle = j.paused
        ? button('resumeJob', 'play', tr('Enable'), j.id, 'quiet')
        : button('pauseJob', 'pause', tr('Pause'), j.id, 'quiet')
      return `<article class="job" data-job="${h(j.id)}">
   <div class="row"><span class="job-icon">${icon('clock', 20)}</span><div class="grow"><h3>${h(j.title || j.id)}</h3><small>${h(info)}</small></div>${j.script ? ib('editJob', 'edit', tr('Edit task'), j.id) : ''}${ib('unschedule', 'trash', tr('Delete task'), j.id)}</div>
   <p class="pre">${h(j.prompt)}</p>
   <div class="next-run ${j.paused ? 'paused' : ''}">${j.paused ? tr('Paused') : `${tr('Next run')} · ` + runDate(j.next, j.offset || offset())}</div>
   ${result ? `<details><summary>${result.ok === false ? tr('Error') : tr('Last report')} · ${date(result.time)}</summary><div class="pre">${h(result.result)}</div></details>` : ''}
   <div class="job-actions">${button('runJob', 'play', tr('Run'), j.id, 'quiet')}${j.script ? toggle : ''}${copyLink('#/scripts/' + j.id)}${s.sessions.some((x) => x.id === 'job-' + j.id) ? button('open', 'chat', tr('Reports'), 'job-' + j.id, 'quiet') : ''}</div>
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
             `<div><small>${date(j.time)} · ${h(j.title || j.id)}</small><p class="pre">${h(j.result)}</p></div>`,
         )
         .join('')}</details>`
     : ''
 }`
}
export function workflow(s: State, k: string) {
  return `<div class="scroll"><div class="flow">
 ${
   k === 'clock'
     ? schedules(s)
     : `<h1>${heading(k)}</h1>
 <p>${tr('Describe your preference in your own words. Hex will show a sample response, and you decide whether to save the rule.')}</p>
 ${requestForm('evolve', '', !!s.policy)}
 ${s.policy || s.previous ? `<section class="hex-rules"><div class="row"><h2 class="grow">${tr('Hex rules')}</h2>${ib('rules', 'edit', tr('Edit rules'))}</div><div class="pre">${h(s.policy || tr('Base instruction'))}</div>${s.previous ? button('rollback', 'history', tr('Revert to previous version'), '', 'quiet') : ''}</section>` : ''}`
 }
 </div></div>`
}

export function chatPlan(row: Message, active: boolean, job: Job | false | undefined, admin: boolean) {
  if (job) {
    return `<article class="live-job"><div class="row"><span class="job-icon">${icon('clock', 18)}</span><div class="grow"><strong>${h(job.title)}</strong><small>${h(frequency(job.cron))} · ${zone(job.offset)}</small></div>
   ${admin ? ib('editInThread', 'edit', tr('Edit task'), job.id) : ''}</div>
   ${admin ? `<div class="job-actions">${button('runJob', 'play', tr('Run'), job.id, 'quiet')}${job.paused ? button('resumeJob', 'play', tr('Enable'), job.id, 'quiet') : button('pauseJob', 'pause', tr('Pause'), job.id, 'quiet')}${copyLink('#/scripts/' + job.id)}</div>` : ''}</article>`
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
 ${inline && edit ? `<div class="plan-head"><strong>${tr('Edit task')}</strong>${ib('cancelEdit', 'close', tr('Cancel'))}</div>` : inline ? `<div class="plan-head">${icon('clock', 18)}<strong>${tr('Hex plan')}</strong>${button('revisePlan', 'chat', tr('Edit'), plan.token, 'quiet')}${ib('cancelPlan', 'close', tr('Cancel'), plan.token)}</div>` : ''}
 <label>${tr('Name')}<input name="title" value="${h(plan.title)}" maxlength="95" required></label>
 <div class="plan-time"><div class="job-icon">${icon('clock', 20)}</div><div><strong id="freq">${h(frequency(plan.cron))}</strong><small>${zone(shift)} · ${tr('Fixed timezone')}</small></div></div>
 <div id="nextDates" aria-live="polite"></div>
 <div id="jobSummary" aria-live="polite">${summary}</div>
 <details><summary>${tr('Edit schedule')}</summary>
 <div class="cron-picks">${[tr('On weekdays'), tr('Every day'), tr('Hourly')].map((x, i) => button('cronPreset', null, x, i, 'quiet')).join('')}</div>
 <label id="timeLabel">${tr('Run time')}<input id="localTime" type="time"></label>
 <details><summary>${tr('Cron expression')}</summary>
 <label>Cron<input name="cron" value="${h(plan.cron)}" placeholder="0 9 * * 1-5" maxlength="128" required></label>
 </details></details>
 <details ${!plan.prompt ? 'open' : ''}><summary>${tr('Rattle script')}</summary>
 <label>${tr('Task code')}<textarea spellcheck="false" name="script" rows="5" required>\n${h(plan.script)}</textarea></label>
 <div class="verify-row">${button('verifyJob', 'shield', tr('Verify without running'), '', 'secondary')}</div>
 <small><code>fn run()</code> · ${tr('Up to 8 reads per run')}<br>
 ${tr('Find changes')} — <code>hex::diff(".")</code><br>
 ${tr('List files')} — <code>hex::files(".")</code><br>
 ${tr('Read file')} — <code>hex::load("TODO.md")</code><br>
 ${tr('Find in memory')} — <code>hex::memory("…")</code><br>
 ${tr('Message')} — <code>println!("…")</code></small>
 </details>
 <div class="hex-hint">${icon('chat', 16)} ${tr('Reports will appear in a separate Hex chat.')}</div>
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
