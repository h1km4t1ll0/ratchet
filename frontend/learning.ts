import { captureCase, changeCases, checkInspection, exampleFile, offerCase, resetCases, runCases } from './toolcases.js'
import type { InstalledTool } from './toolcases.js'
import { proofBadge, proofError, repairExamples, repairComparison, alternateExample, exampleGuide, codeEditor } from './proof.js'
import { required, errorMessage } from './dom.js'
import type { State, Plan, Job, Review, Message, Feedback, Proposal, Context, Actions } from './types.js'
import { tr, localized, locale } from './i18n.js'
import { h, button, ib, date } from './controls.js'
import { copyLink } from './inside.js'
import { icon } from './art.js'

const examples: Record<string, string[]> = localized(() => ({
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
const offset = () => String(-new Date().getTimezoneOffset())
const zone = (n: string) =>
  `UTC${+n < 0 ? '−' : '+'}${String(Math.floor(Math.abs(+n) / 60)).padStart(2, '0')}:${String(Math.abs(+n) % 60).padStart(2, '0')}`
const runDate = (t: number, n: string) =>
  new Date(t + Number(n) * 60000).toLocaleString(locale, {
    timeZone: 'UTC',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  })
function frequency(cron: string) {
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
const heading = (k: string) => (k === 'clock' ? tr('What to assign to Hex?') : tr('How should Hex respond differently?'))
const formTitle = (k: string) => (k === 'clock' ? tr('Set up task') : tr('Preview response'))
const templates = (k: string) =>
  examples[k].map((x, i) => button('hexSample', k === 'clock' ? 'clock' : 'chat', x, i, 'sample')).join('')
function requestForm(k: string, text = '', compact = false) {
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

function planCard(plan: Plan, edit = false, inline = false) {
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

interface FlowOptions extends Context {
  state: () => State
  render: () => Promise<void>
  clearChat: (original: string) => void
  plainMessage: (text: string) => Promise<void>
}

export function flows({ state, api, dialog, notice, render, modal, clearChat, plainMessage }: FlowOptions) {
  let feedback: Feedback = {},
    plan: Plan & { id: string; edit: boolean; offset: string },
    proposal: Proposal,
    origin: string | null = null,
    version = 0
  // A receipt belongs to one editor and one exact source. It is never a form field.
  const installed = new WeakMap<HTMLFormElement, InstalledTool>()
  const verified = new WeakMap<HTMLFormElement, { script: string; proof: string }>()
  const active = (f: HTMLFormElement) => f.isConnected && (!f.closest('dialog') || modal.open)
  function transferExamples(b: HTMLButtonElement, save: boolean) {
    const f = b.form
    if (!f || f.ariaBusy === 'true') return
    const tool = installed.get(f)
    if (tool) exampleFile(f, tool.name, save, () => active(f) && f.ariaBusy !== 'true')
  }
  async function wait(f: HTMLFormElement, btn: HTMLButtonElement, text: string, fn: () => Promise<void>) {
    if (f.ariaBusy === 'true') return
    const target = required('.hex-error', f)
    const saved = btn.innerHTML
    target.textContent = ''
    f.ariaBusy = 'true'
    btn.innerHTML = `<span class="spin"></span>${text}`
    const controls = [...f.querySelectorAll<HTMLButtonElement | HTMLInputElement | HTMLTextAreaElement>('button:enabled,input:enabled,textarea:enabled')]
    controls.forEach((b) => (b.disabled = true))
    try {
      await fn()
    } catch (err) {
      const message = errorMessage(err)
      if (active(f)) {
        if (f.dataset.flow && (message.includes('invalid JSON') || message.includes('missing field')))
          target.textContent = tr('Hex could not parse the task. Clarify what needs to be done.')
        else target.innerHTML = proofError(message)
        target.scrollIntoView({ block: 'nearest' })
      } else notice(message)
    } finally {
      f.ariaBusy = 'false'
      btn.innerHTML = saved
      controls.forEach((b) => (b.disabled = false))
    }
  }
  function syncTime(f: HTMLFormElement) {
    const [m, hh, d, mo, w] = required<HTMLInputElement>('[name=cron]', f).value.trim().split(/\s+/)
    const simple = /^\d+$/.test(m) && /^\d+$/.test(hh)
    const time = required<HTMLInputElement>('#localTime', f)
    time.closest('label')!.hidden = !simple
    if (simple && time !== document.activeElement) time.value = hh.padStart(2, '0') + ':' + m.padStart(2, '0')
    const preset =
      d === '*' && mo === '*'
        ? simple && w === '1-5'
          ? 0
          : simple && w === '*'
            ? 1
            : m === '0' && hh === '*' && w === '*'
              ? 2
              : -1
        : -1
    f.querySelectorAll('.cron-picks button').forEach((b, i) => (b.ariaPressed = String(i === preset)))
  }
  async function dates(f: HTMLFormElement) {
    syncTime(f)
    const n = ++version
    const shift = f.dataset.offset ?? offset()
    const cron = required<HTMLInputElement>('[name=cron]', f).value.trim()
    const el = required('#nextDates', f)
    required('#freq', f).textContent = frequency(cron)
    el.textContent = tr('Clarifying time…')
    try {
      const times = await api('cronPreview', { cron, offset: shift })
      if (n === version && active(f))
        el.textContent = `${tr('Upcoming runs')} · ` + times.map((x) => runDate(x, shift)).join('  ·  ')
    } catch (e) {
      if (n === version && active(f)) el.textContent = errorMessage(e)
    }
  }
  const bypass = () =>
    origin && !origin.startsWith('/')
      ? button('plainMessage', 'chat', tr('Just send to chat'), '', 'quiet bypass')
      : ''
  function review(data: Plan, edit = false) {
    plan = { ...data, id: data.id || crypto.randomUUID(), offset: data.offset ?? offset(), edit }
    dialog(
      edit ? tr('Edit task') : tr('Hex plan'),
      planCard(plan, edit).replace('</form>', bypass() + '</form>'),
    )
    const f = modal.querySelector<HTMLFormElement>('#jobPlan')
    bind(f)
  }
  function bind(f: HTMLFormElement | null) {
    if (!f || f.oninput) return
    if (!f.classList.contains('code-check')) dates(f)
    let timer: number | undefined
    f.oninput = (e) => {
      if (!(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) return
      required('.dry-run', f).hidden = true
      if (e.target.id === 'localTime' && e.target.value) {
        const [h, m] = e.target.value.split(':')
        required<HTMLInputElement>('[name=cron]', f).value = [+m, +h, ...required<HTMLInputElement>('[name=cron]', f).value.trim().split(/\s+/).slice(2)].join(' ')
      }
      if (e.target.name === 'cron' || e.target.id === 'localTime') {
        clearTimeout(timer)
        timer = setTimeout(() => {
          if (active(f)) dates(f)
        }, 200)
      }
      if (e.target.name === 'script') {
        verified.delete(f)
        required('.dry-run', f).replaceChildren()
        const guide = f.querySelector('.example-slot')
        if (guide) guide.innerHTML = exampleGuide(e.target.value)
        required('#jobSummary', f).replaceChildren()
        required('.hex-error', f).textContent = ''
      }
    }
  }
  function start(k: string, text = '', context: { chat?: boolean; feedback?: Feedback } = {}) {
    origin = context.chat ? text : null
    feedback = context.feedback || {}
    dialog(heading(k), requestForm(k, text, true).replace('</form>', bypass() + '</form>'))
    if (context.chat) modal.querySelector('form')!.requestSubmit()
  }
  function chat(input: string) {
    if (
      /^\/cron\s+/i.test(input) ||
      (!input.startsWith('/') &&
        /(?:каждые полчаса|раз в (?:день|час|неделю|месяц)|раз в \d+ (?:час|минут)|по будням|по (?:понедельникам|вторникам|средам|четвергам|пятницам|субботам|воскресеньям|выходным)|ежедневно|еженедельно|кажд(?:ый|ую|ые|ое)\s+(?:\d+\s+)?(?:день|утро|вечер|ночь|час|минут|недел|месяц|понедельник|вторник|среду|четверг|пятницу|субботу|воскресенье)|поставь на крон|(?:напиши|создай|сделай|запланируй|поставь).{0,100}(?:по расписанию|на крон|на cron|cron-задач)|каждые .{1,15} (?:минут|час)|every (?:day|morning|hour|week|\d+ minutes))/i.test(
          input,
        ) &&
        !input.trim().endsWith('?'))
    ) {
      return 'schedule'
    }
    if (
      /^(?:хекс[,\s]+)?(?:впредь |отныне |дальше всегда |запомни[,:]? как отвечать|всегда (?:отвечай|пиши|начинай)|\/rule )/i.test(
        input.trim(),
      )
    ) {
      start('evolve', input, { chat: true })
      return true
    }
    return false
  }
  async function inspect(b: HTMLButtonElement, preview: boolean) {
    const f = b.form
    if (!f || f.ariaBusy === 'true') return
    const source = required<HTMLTextAreaElement>('[name=script]', f)
    const script = source.value
    const tool = installed.get(f)
    const input = f.querySelector<HTMLTextAreaElement>('[name=input]')?.value ?? ''
    const summary = required('#jobSummary', f)
    const output = required('.dry-run', f)
    verified.delete(f)
    if (tool) resetCases(f)
    summary.replaceChildren()
    output.hidden = true
    output.replaceChildren()
    await wait(f, b, preview ? tr('Executing') : tr('Verifying…'), async () => {
      const result = tool
        ? await api(preview ? 'previewTool' : 'verifyTool', { id: tool.name, script: tool.script, input: preview ? input : '' })
        : await api(preview ? 'previewScript' : 'verifyScript', { id: f.dataset.job, script })
      if (!active(f) || source.value !== script) return
      if (tool && required<HTMLTextAreaElement>('[name=input]', f).value !== input) return
      checkInspection(result, preview, tool)
      const badge = proofBadge(result.proof, preview ? 'preview' : 'verify')
      if (!badge) throw Error(tr('Ratchet server unavailable'))
      if (!tool && f.classList.contains('code-check')) verified.set(f, { script, proof: result.proof })
      summary.innerHTML = badge
      if (preview) {
        output.textContent = result.output || tr('Done. No data for report.')
        output.hidden = false
        if (tool) offerCase(f, input, result.output)
      }
      const target = f.querySelector('[data-act=captureToolCase]') ?? (preview ? output : summary)
      target.scrollIntoView({ block: 'nearest' })
    })
  }
  function editJob(k: string) {
    const job = state().jobs.find((x) => x.id === k)
    if (!job) return
    origin = null
    review(job, true)
  }
  const actions: Actions = {
    plainMessage: () => plainMessage(origin ?? ''),
    makeJob: () => start('clock'),
    hexSample: (k, b) => {
      if (!b.form?.dataset.flow) return
      const input = required<HTMLTextAreaElement>('[name=input]', b.form)
      input.value = examples[b.form.dataset.flow][+k]
      input.focus()
    },
    compareFixes: async (_, button) => {
      const f = button.form
      if (!f || button.disabled || f.ariaBusy === 'true') return
      const source = required<HTMLTextAreaElement>('#codeSource', f)
      const base = source.value
      const candidates = repairExamples(base)
      if (!candidates) return
      const result = required('.repair-comparison', f)
      const current = () => active(f) && result.isConnected && source.value === base
      if (result.childElementCount) {
        result.hidden = !result.hidden
        button.setAttribute('aria-expanded', String(!result.hidden))
        return
      }
      button.disabled = true
      result.hidden = false
      button.setAttribute('aria-expanded', 'true')
      result.textContent = tr('Comparing…')
      try {
        const cards = []
        for (const candidate of candidates) {
          const status = await api('compareRepair', candidate)
          if (!current()) return
          cards.push(repairComparison(base, candidate.script, status))
        }
        result.innerHTML = cards.join('') + `<small>${tr('The second edit would accept any result. Neither version ran.')}</small>`
        result.scrollIntoView({ block: 'nearest' })
      } catch (error) {
        if (current()) result.textContent = errorMessage(error)
      } finally {
        if (current()) button.disabled = false
      }
    },
    toggleExample: (_, button) => {
      const f = button.form
      if (!f || f.ariaBusy === 'true') return
      const source = required<HTMLTextAreaElement>('#codeSource', f)
      const next = alternateExample(source.value)
      if (!next) return
      source.value = next
      source.dispatchEvent(new Event('input', { bubbles: true }))
      required('[data-act=verifyJob]', f).focus()
    },
    scheduleCode: (_, button) => {
      if (!button.form) return
      const script = required<HTMLTextAreaElement>('[name=script]', button.form).value
      const receipt = verified.get(button.form)
      const proof = receipt?.script === script ? receipt.proof : undefined
      review({ script, proof, title: tr('Task'), cron: '0 9 * * 1-5', prompt: '' })
    },
    writeScript: (k, b) => {
      if (k === 'verify' || k === 'snippet') {
        const snippet = b.closest('.snippet')?.querySelector('pre')?.textContent
        if (k === 'snippet' && !snippet) return
        origin = null
        dialog(tr('Verify Rattle code'), codeEditor())
        const form = required<HTMLFormElement>('.code-check', modal)
        bind(form)
        if (k === 'snippet' && snippet) {
          const source = required<HTMLTextAreaElement>('#codeSource', form)
          source.value = snippet
          source.dispatchEvent(new Event('input', { bubbles: true }))
        }
        return
      }
      if (!b.closest('dialog')) origin = null
      review({
        title: tr('Project overview'),
        cron: '0 9 * * 1-5',
        prompt: '',
        script: 'fn run() {\n    hex::changes(".");\n}',
      })
    },
    editInThread: (k, b) => {
      const job = state().jobs.find((x) => x.id === k)
      const block = b.closest('.live-job')
      if (!job || !block) return
      const previous = document.querySelector('#chatEdit')
      if (previous) previous.remove()
      block.insertAdjacentHTML('afterend', planCard(job, true, true))
      const form = block.nextElementSibling
      if (!(form instanceof HTMLFormElement)) return
      bind(form)
      form.scrollIntoView({ block: 'nearest' })
    },
    cancelEdit: (k, b) => b.form?.remove(),
    editJob,
    cronPreset: (k, b) => {
      const f = b.form
      if (!f) return
      const [h, m] = (required<HTMLInputElement>('#localTime', f).value || '09:00').split(':')
      required<HTMLInputElement>('[name=cron]', f).value = [`${+m} ${+h} * * 1-5`, `${+m} ${+h} * * *`, '0 * * * *'][+k]
      dates(f)
    },
    inspectTool: async (name, b) => {
      const script = await api('toolSource', { id: name })
      if (!b.isConnected || modal.open) return
      const tool = { name, script }
      dialog(tr('Verify Rattle code'), codeEditor(tool))
      const form = required<HTMLFormElement>('.code-check', modal)
      installed.set(form, tool)
      resetCases(form)
      form.oninput = () => {
        resetCases(form)
        required('#jobSummary', form).replaceChildren()
        required('.hex-error', form).replaceChildren()
        required('.dry-run', form).hidden = true
      }
    },
    openExamples: (_, b) => transferExamples(b, false),
    downloadExamples: (_, b) => transferExamples(b, true),
    captureToolCase: (_, b) => captureCase(b),
    addToolCase: (_, b) => changeCases(b, true),
    removeToolCase: (_, b) => changeCases(b, false),
    runToolCases: async (_, b) => {
      const f = b.form
      if (!f || f.ariaBusy === 'true') return
      const tool = installed.get(f)
      if (!tool) return
      const summary = required('#jobSummary', f)
      summary.replaceChildren()
      required('.dry-run', f).hidden = true
      resetCases(f)
      await wait(f, b, tr('Executing'), async () => {
        const done = await runCases(f, tool,
          input => api('previewTool', { id: tool.name, script: tool.script, input }),
          () => active(f))
        if (done) summary.innerHTML = proofBadge(tool.proof, 'preview')
      })
    },
    verifyJob: (_, b) => inspect(b, false),
    testJob: (_, b) => inspect(b, true),
    rules: () =>
      dialog(
        tr('Hex rules'),
        `<form id="rulesEdit" class="hex-panel"><label>${tr('General instruction')}<textarea name="input" rows="8">${h(state().policy)}</textarea></label><div class="hex-error" role="alert"></div><button class="primary">${tr('Save')}</button></form>`,
      ),
  }
  for (const op of ['pauseJob', 'resumeJob', 'runJob'])
    actions[op] = async (k, b) => {
      const old = b.innerHTML
      b.disabled = true
      b.innerHTML = '<span class="spin"></span>'
      try {
        await api(op, { id: k })
        await render()
        if (op === 'runJob')
          notice(
            state().history.findLast((x) => x.id === k)?.ok === false
              ? tr('Task failed with an error')
              : tr('Report ready'),
          )
      } finally {
        b.innerHTML = old
        b.disabled = false
      }
    }
  async function submit(f: HTMLFormElement, data: Record<string, string>) {
    const btn = required<HTMLButtonElement>('.primary', f)
    if (f.classList.contains('code-check')) return inspect(btn, false)
    return wait(
      f,
      btn,
      f.dataset.flow === 'clock'
        ? tr('Writing and checking the script')
        : f.dataset.flow
          ? tr('Preparing example')
          : tr('Saving'),
      async () => {
        if (!f.closest('dialog')) {
          origin = null
          feedback = {}
        }
        if (f.dataset.flow === 'clock') {
          const input = data.input.trim().replace(/^\/cron\s+/i, '')
          const shift = offset()
          const answer = await api('plan', { input, offset: shift })
          if (active(f)) review({ ...answer, prompt: input, offset: shift })
          return
        }
        if (f.dataset.flow === 'evolve') {
          const answer = await api('suggestRule', {
            input: data.input.replace(/^\/rule\s+/i, ''),
            ...feedback,
          })
          if (!active(f)) return
          proposal = answer
          dialog(
            tr('Is this better?'),
            `<form id="rulePlan" class="hex-panel"><div class="trial"><div>${h(feedback.previous ? feedback.question || tr('Last report') : answer.question)}</div><b><img src="/mark.svg" alt="">${tr('Hex')}</b><div class="pre">${h(answer.answer)}</div></div>
       <label>${tr('Rule for all chats')}<textarea name="input" required rows="3">${h(answer.rule)}</textarea></label><div class="hex-error" role="alert"></div>
       <div class="hex-bottom">${button('close', null, tr('Cancel'), '', 'quiet')}<button class="primary">${tr('Save rule')}</button></div>${bypass()}</form>`,
          )
          return
        }
        if (f.id === 'chatEdit') {
          const original = state().jobs.find((j) => j.id === f.dataset.job)
          if (!original) return
          await api('editJob', { id: original.id, offset: original.offset, prompt: original.prompt, ...data })
          await render()
          notice(tr('Task updated'))
          return
        }
        if (f.id === 'jobPlan') {
          const job = { id: plan.id, prompt: plan.prompt, offset: plan.offset, ...data }
          await api(plan.edit ? 'editJob' : 'createJob', job)
          if (!active(f)) return
          if (origin) clearChat(origin)
          await render()
          if (origin) {
            const saved = state().jobs.find((x) => x.id === job.id)
            if (!saved) return
            dialog(
              tr('Schedule enabled'),
              `<div class="hex-panel"><strong>${h(data.title)}</strong><p>${tr('Next run')} · ${runDate(saved.next, saved.offset) + ' · ' + zone(saved.offset)}<br>${tr('Reports will arrive in a separate chat.')}</p><div class="hex-bottom">${button('page', 'clock', tr('Schedule'), 'clock', 'quiet')}${button('close', null, tr('Done'), '', 'primary')}</div></div>`,
            )
            return
          }
          notice(
            plan.edit ? tr('Task updated') : `${tr('Schedule enabled')} · ` + frequency(data.cron),
          )
          return
        }
        await api(f.id === 'rulePlan' ? 'addRule' : 'replaceRules', {
          input: data.input,
          base: f.id === 'rulePlan' ? proposal.base : state().policy,
        })
        if (!active(f)) return
        if (origin) clearChat(origin)
        await render()
        notice(tr('Rule saved for future messages'))
      },
    )
  }
  return { actions, submit, chat, start, bind, wait, editJob }
}
