import { required, errorMessage } from '../dom.js'
import type { Message } from '../types.js'
import { tr } from '../i18n.js'
import { h, button, date, field, submit } from '../controls.js'
import type { Workspace, Commands } from '../app/workspace.js'
import { find as $ } from '../dom.js'
import type { composer } from './composer.js'
import type { controls } from '../inside.js'
import type { flows } from '../hex/flows.js'

interface ChatOptions {
  quick: Pick<ReturnType<typeof composer>, 'consume' | 'readOnly' | 'click'>
  modes: Pick<ReturnType<typeof controls>, 'current' | 'actions' | 'consume'>
  hex: Pick<ReturnType<typeof flows>, 'chat' | 'start'>
  updateMessages: (messages: Message[]) => void
  setDraft: (value: string) => void
  thread: (force?: boolean) => void
  redraw: () => void
}

export function conversation(app: Workspace, options: ChatOptions) {
  const { api, dialog, modal, notice, render } = app
  const { quick, modes, hex, updateMessages, setDraft, thread, redraw } = options
  let pending = false
  let checkingScript = false

  async function long<T>(task: () => Promise<T>, schedule = false) {
    if (pending) throw Error(tr('Wait for the current run to finish'))
    checkingScript = schedule
    pending = true
    app.state.busy = true
    redraw()
    thread()
    let active = false
    const timer = setInterval(async () => {
      if (active || app.page !== 'chat') return
      const session = app.chatId
      active = true
      try {
        const rows = await api('messages', { id: session })
        if (
          pending &&
          app.page === 'chat' &&
          app.chatId === session &&
          (rows.length !== app.messages.length || rows.at(-1)?.time !== app.messages.at(-1)?.time)
        ) {
          updateMessages(rows)
          thread()
        }
      } catch (e) {
        notice(errorMessage(e))
      } finally {
        active = false
      }
    }, 800)
    try {
      return await task()
    } finally {
      clearInterval(timer)
      pending = false
      checkingScript = false
      if (app.page === 'chat' || app.page === 'evolve' || app.page === 'settings') await render()
      else {
        app.state.busy = false
        redraw()
      }
    }
  }
  async function send(input: string, ordinary = false) {
    if (!input.trim() || pending) return
    if (app.state.busy) {
      app.state.busy = (await api('state')).busy
      if (app.state.busy) return notice(tr('Finish the current task first'))
    }
    if (app.page !== 'chat') await render('chat')
    const admin = app.user.role === 'admin'
    let intent: string | undefined
    if (admin && !ordinary && !modes.current()) {
      if (
        /^(?:хекс[,\s]+)?(?:дай|пришли|покажи|скинь|открой|где|найди|ссылк|show|give|link).{0,30}(?:ссылк|баз[ауые] знаний|список навыков|мои скрипты|(?:internal )?link|knowledge base)/i.test(
          input,
        ) &&
        /(?:знани|памят|навык|скилл|скрипт|расписани|инструмент|чат|настройк|ratchet|skills?|scripts?|knowledge)/i.test(
          input,
        )
      )
        intent = 'links'
      else if (
        $<HTMLFormElement>('#chatPlan') &&
        /^(?:а |нет[,\s]+)?(?:давай|лучше|перенеси|измени|поменяй|сдвинь|сделай|добавь|убери|в \d|по будням|на \d|вместо|change |instead )/i.test(
          input,
        )
      )
        modes.actions.revisePlan(required('#chatPlan').dataset.token ?? '')
      else {
        const kind = hex.chat(input)
        if (kind === true) return
        if (kind) intent = kind
      }
    }
    if (quick.readOnly() && (modes.current() || intent === 'schedule')) return notice(tr('Read only'))
    if (modes.current()?.device && input.trim().startsWith('/')) return notice(tr('Type a message'))
    if (app.state.config.provider === 'offline' && !input.startsWith('/') && intent !== 'links') {
      setDraft(input)
      if (app.user.role !== 'admin') return notice(tr('No model connected yet. Type / for commands.'))
      dialog(
        tr('Connect a model'),
        `<p>${tr('Select a provider for free chat. The draft will remain in the chat. Tool commands work without a model.')}</p>${button('picker', 'model', tr('Select model'), '', 'primary')} ${button('commands', 'terminal', tr('Commands'))}`,
      )
      return
    }
    required<HTMLTextAreaElement>('#compose textarea').value = ''
    required<HTMLTextAreaElement>('#compose textarea').style.height = '66px'
    required('.tools').innerHTML = ''
    setDraft('')
    const question = { role: 'user', content: input, time: Date.now() }
    app.messages.push(question)
    thread(true)
    const options = quick.consume()
    const context = modes.consume()
    const chatId = app.chatId
    await long(
      () => api('chat', {
        id: chatId,
        input,
        ...options,
        ...context,
        intent: context.intent || intent,
        offset: String(-new Date().getTimezoneOffset()),
        stream: 'reasoning',
      }, question),
      (context.intent || intent) === 'schedule' || input.startsWith('/cron ') || input.startsWith('/tool '),
    )
  }

  const actions: Commands = {
    run(k) {
      modal.close()
      const original = $<HTMLTextAreaElement>('#compose textarea')?.value
      if (original?.trim()) {
        notice(tr('Send a message or clear the field first'))
        return required<HTMLTextAreaElement>('#compose textarea').focus()
      }
      return send(k)
    },
    async commands() {
      modal.close()
      if (app.page !== 'chat') await render('chat')
      return quick.click('quickCommands', '', required<HTMLButtonElement>('[data-act=quickCommands]'))
    },
    async insert(k) {
      modal.close()
      if (app.page !== 'chat') await render('chat')
      const t = required<HTMLTextAreaElement>('#compose textarea')
      const existing = t.value.replace(/^\/[a-z]*$/, '')
      if (k === 'list' && !existing) return send('/list')
      if (k === 'organize' && !existing) return send('/organize')
      if (k === 'move') notice('/move a.txt -> docs/a.txt')
      t.value = '/' + k + ' ' + existing
      if (k === 'propose')
        notice(tr('/propose memory edit description · Modules agent, memory, jobs, api, evolve'))
      required('.tools').innerHTML = ''
      t.focus()
      return
    },
    events() {
      return dialog(
        tr('Activity log'),
        app.messages
          .map(
            (m) =>
              `<details><summary>${date(m.time)} · ${h(m.role)}</summary><pre>${h(m.content)}</pre></details>`,
          )
          .join('') || `<p>${tr('No events in this chat yet.')}</p>`,
      )
    },
    async operator() {
      const req = await api('request')
      if (!req)
        return dialog(
          tr('Operator'),
          `<p>${tr('No pending requests.')}</p>` + button('operator', 'history', tr('Refresh')),
        )
      return dialog(
        tr('Operator response'),
        `<details open><summary>${tr('Request context')}</summary><pre>${h(JSON.stringify(req.messages, null, 2))}</pre></details><form id="answer"><input type="hidden" name="id" value="${h(req.id)}">${field(tr('Response or tool JSON'), 'input', '', 'area', 'required') + submit(tr('Reply'))}</form>`,
      )
    },
    rename(k) {
      return dialog(
        tr('Chat title'),
        `<form id="rename"><input type="hidden" name="id" value="${h(k)}">${field(tr('Name'), 'input', app.state.sessions.find((x) => x.id === k)?.title, 'text', 'required') + submit(tr('Save'))}</form>`,
      )
    },
    async copy(k) {
      await navigator.clipboard.writeText(app.messages[+k].content)
      return notice(tr('Response copied'))
    },
    feedback(k) {
      const question =
        app.messages[+k].job ||
        app.messages
          .slice(0, +k)
          .reverse()
          .find((x) => x.role === 'user')?.content ||
        ''
      return hex.start('evolve', '', { feedback: { question, previous: app.messages[+k].content } })
    },
    async stop() {
      await api('stop')
      return notice(tr('Stop after current request'))
    },
  }

  return {
    actions, send, long,
    get pending() { return pending },
    get checkingScript() { return checkingScript },
  }
}
