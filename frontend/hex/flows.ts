import { formState } from './forms.js'
import { startEdit, saveEdit, scriptSource } from './schedule-edit.js'
import { inspection } from './inspection.js'
import { codeEditor } from './proof.js'
import { required } from '../dom.js'
import type { State, Message, Plan, Feedback, Proposal, Context, Actions } from '../types.js'
import { tr } from '../i18n.js'
import { h, button } from '../controls.js'
import { offset, zone, runDate, frequency } from './calendar.js'
import { scheduleTime } from './schedule-time.js'
import { examples, heading, requestForm, planCard, correctionHistory } from './plans.js'

interface FlowOptions extends Context {
  messages: () => Message[]
  state: () => State
  render: () => Promise<void>
  clearChat: (original: string) => void
  plainMessage: (text: string) => Promise<void>
}

export function flows(options: FlowOptions) {
  const { state, api, dialog, notice, render, modal, clearChat, plainMessage } = options
  const forms = formState(options)
  const { active, wait } = forms
  const editor = inspection(options, forms, review)
  let feedback: Feedback = {},
    plan: Plan & { id: string; offset: string },
    proposal: Proposal,
    origin: string | null = null
  const time = scheduleTime(api, active)
  const bypass = () =>
    origin && !origin.startsWith('/')
      ? button('plainMessage', 'chat', tr('Just send to chat'), '', 'quiet bypass')
      : ''
  function review(data: Plan, edit = false) {
    plan = { ...data, id: data.id || crypto.randomUUID(), offset: data.offset ?? offset() }
    dialog(
      edit ? tr('Edit task') : tr('Hex plan'),
      planCard(plan, edit).replace('</form>', bypass() + '</form>'),
    )
    const f = required<HTMLFormElement>('#jobPlan', modal)
    bind(f)
    return f
  }
  function bind(f: HTMLFormElement | null) {
    if (!f || f.oninput) return
    if (!f.classList.contains('code-check')) time.dates(f)
    f.oninput = (e) => {
      if (!(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) return
      required('.dry-run', f).hidden = true
      time.change(f, e.target)
      if (e.target.name === 'script') editor.invalidate(f, e.target.value)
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
  function editJob(k: string) {
    const job = state().jobs.find((x) => x.id === k)
    if (!job) return
    origin = null
    startEdit(review(job, true), job)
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
    ...editor.actions,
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
      const previous = document.querySelector<HTMLFormElement>('#chatEdit')
      if (previous) {
        if (previous.dataset.job !== k) return editJob(k)
        previous.scrollIntoView({ block: 'nearest' })
        required(previous.classList.contains('comparing') ? '.schedule-review h3' : '[name=title]', previous).focus()
        return
      }
      block.insertAdjacentHTML('afterend', planCard(job, true, true))
      const form = block.nextElementSibling
      if (!(form instanceof HTMLFormElement)) return
      startEdit(form, job)
      bind(form)
      form.scrollIntoView({ block: 'nearest' })
    },
    cancelEdit: (_, b) => b.form?.remove(),
    editJob,
    ...time.actions,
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
        if (op !== 'runJob') {
          await api(op, { id: k })
          await render()
          return
        }
        // Bind to the displayed card. A background poll can update state
        // while an unsaved inline edit keeps the older card on screen.
        const guard = b.closest<HTMLElement>('[data-run-guard]')?.dataset.runGuard
        if (!guard || !/^[0-9a-f]{32}$/.test(guard)) {
          await render()
          notice(tr('Task changed or already ran. No new run started.'))
          return
        }
        const receipt = await api('runJob', { id: k, receipt: 'status', guard }).catch(async error => {
          // A lost response can follow a committed run. Refresh its state,
          // without resubmitting the action or dropping an unrelated draft.
          if (b.isConnected && !modal.open) await render().catch(() => {})
          throw error
        })
        await render()
        if (receipt === true || receipt?.id !== k || typeof receipt.ok !== 'boolean') {
          notice(tr('Could not confirm the task result'))
          return
        }
        notice(receipt.ok ? tr('Report ready') : tr('Task failed with an error'))
      } finally {
        b.innerHTML = old
        b.disabled = false
      }
    }
  async function submit(f: HTMLFormElement, data: Record<string, string>) {
    if (f.classList.contains('comparing')) return
    const btn = required<HTMLButtonElement>('.primary', f)
    if (f.classList.contains('correction-history')) {
      const picker = required<HTMLSelectElement>('[name=correctionChat]', f)
      const list = required('.correction-list', f)
      const id = picker.value
      if (!id || !state().sessions.some(chat => chat.id === id) || !active(f) || f.ariaBusy === 'true') return
      list.replaceChildren()
      picker.onchange = () => {
        list.replaceChildren()
        required('.hex-error', f).textContent = ''
      }
      picker.disabled = true
      return wait(f, btn, tr('Loading…'), async () => {
        const rows = await api('messages', { id })
        if (!active(f) || picker.value !== id || !state().sessions.some(chat => chat.id === id)) return
        if (!Array.isArray(rows) || rows.some(row => typeof row?.role !== 'string'))
          throw Error(tr('Ratchet server unavailable'))
        list.innerHTML = correctionHistory(rows, id)
      }).finally(() => { picker.disabled = false })
    }
    if (f.classList.contains('code-check')) return editor.inspect(btn, false)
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
        if (f.id === 'chatEdit' || (f.id === 'jobPlan' && f.dataset.edit)) {
          const saved = await saveEdit(f, api, () => active(f), () => {
            editor.invalidate(f, scriptSource(f))
            required('.dry-run', f).hidden = true
            time.dates(f)
          })
          if (!saved || !active(f)) return
          if (f.id === 'chatEdit') f.remove()
          await render()
          notice(tr('Task updated'))
          return
        }
        if (f.id === 'jobPlan') {
          const job = { id: plan.id, prompt: plan.prompt, offset: plan.offset, ...data }
          await api('createJob', job)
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
          notice(`${tr('Schedule enabled')} · ` + frequency(data.cron))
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
