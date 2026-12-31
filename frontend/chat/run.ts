import { installedRun, numericDraft, operand, reportOperand } from './local.js'
import { backgroundTasks, taskActive } from './tasks.js'
import { mcpServers, mcpSetupHint } from '../ui.js'
import { dismissMcpMatches, fieldCommand, fieldsForm, mcpDraft, mcpFields } from './mcp.js'
import { selectQuantity } from '../hex/event-result.js'
import { chatQuantity, openReport } from '../hex/local-reports.js'
import { required, errorMessage } from '../dom.js'
import type { Message } from '../types.js'
import { locale, tr } from '../i18n.js'
import { h, button, date, field, submit } from '../controls.js'
import type { Workspace, Commands } from '../app/workspace.js'
import { find as $ } from '../dom.js'
import type { composer } from './composer.js'
import type { controls } from '../inside.js'
import type { flows } from '../hex/flows.js'

interface ChatOptions {
  commandAllowed(key: string): boolean
  quick: Pick<ReturnType<typeof composer>, 'consume' | 'readOnly' | 'click'>
  modes: Pick<ReturnType<typeof controls>, 'current' | 'actions' | 'consume'>
  hex: Pick<ReturnType<typeof flows>, 'chat' | 'start'>
  updateMessages: (messages: Message[]) => void
  setDraft: (value: string) => void
  thread: (force?: boolean) => void
  syncPanel: () => void
  redraw: () => void
}

// Only a submitted message may send this header to the local classifier.
// Keep possible local inputs out of the model task shortcut.
function localHeader(input: string) {
  const cut = input.indexOf(':')
  if (cut > 0) return input.slice(0, cut + 1)
  if (/^(?:convert|how\s+many|сколько|переведи)\s/iu.test(input.trimStart()) &&
      /[0-9]|\.\p{L}+(?:[\s.?]|$)/u.test(input)) return input
  return undefined
}

export function conversation(app: Workspace, options: ChatOptions) {
  const { api, dialog, modal, notice, render } = app
  const { quick, modes, hex, updateMessages, setDraft, thread, redraw, commandAllowed } = options
  let resolving = false
  let pending = false
  let checkingScript = false
  const tasks = backgroundTasks(app, options, text => !resolving && !modes.current() &&
    !!text.trim() && !text.trimStart().startsWith('/') && !localHeader(text))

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
    if (!input.trim() || pending || resolving) return
    if (!ordinary && /^\/task(?:\s|$)/.test(input)) {
      if (app.user.role !== 'admin') return notice(tr('Administrator privileges required'))
      return tasks.open(input)
    }
    // A worker acquires the workspace between polls. Keep the draft in
    // place rather than clearing it for a turn the server cannot accept.
    if (taskActive(app.state.task)) return notice(tr('Finish the current task first'))
    if (app.state.busy) {
      const state = app.state
      const field = $<HTMLTextAreaElement>('#compose textarea')
      const value = field?.value
      resolving = true
      try {
        state.busy = (await api('state')).busy
      } finally {
        resolving = false
      }
      if (state !== app.state || field?.value !== value || (field && !field.isConnected)) return
      if (state.busy || taskActive(state.task)) return notice(tr('Finish the current task first'))
    }
    if (app.page !== 'chat') await render('chat')
    const admin = app.user.role === 'admin'
    if (/^\/mcp(?:\s|$)/i.test(input.trimStart())) {
      if (!admin) return notice(tr('Administrator privileges required'))
      if (quick.readOnly()) return notice(tr('Read only'))
      if (!commandAllowed('mcp')) return notice(mcpServers(app.state).length
        ? [tr('Tools'), tr('MCP servers'), tr('Enable')].join(' → ') : mcpSetupHint())
      if (modes.current()) return notice(tr('Send a message or clear the field first'))
    }
    let intent: string | undefined
    // Resolve the header only. A payload such as "every day" is data,
    // even when a provider or the schedule shortcut is available.
    let local = false
    const header = localHeader(input)
    if (admin && header && !input.startsWith('/') && !modes.current()) {
      const field = required<HTMLTextAreaElement>('#compose textarea')
      const session = app.chatId
      const value = field.value
      resolving = true
      try {
        local = (await api('localTask', { input: header })) === true
      } finally {
        resolving = false
      }
      if (!field.isConnected || app.page !== 'chat' || app.chatId !== session || value !== field.value ||
        pending || modes.current() || app.state.busy) return
      if (local && quick.readOnly()) return notice(tr('Read only'))
    }
    if (!local && admin && !ordinary && !modes.current()) {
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
    if (!local && app.state.config.provider === 'offline' && !input.startsWith('/') && intent !== 'links') {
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
        radarOwner: app.user.radarEnabled ? { tenant: app.user.tenant, username: app.user.username } : undefined,
        ...options,
        ...context,
        intent: context.intent || intent,
        localOnly: local || undefined,
        offset: String(-new Date().getTimezoneOffset()),
        stream: 'reasoning',
      }, question),
      local || (context.intent || intent) === 'schedule' || input.startsWith('/cron ') || input.startsWith('/tool '),
    )
  }

  // Copy only the rule. The previous payload might contain private text.
  function insertQuestion(prefix: string, example: string, suffix = '') {
    const field = required<HTMLTextAreaElement>('#compose textarea')
    if (field.value || pending || resolving || modes.current()) {
      notice(tr('Send a message or clear the field first'))
      return field.focus()
    }
    field.value = prefix + example + suffix
    field.dispatchEvent(new Event('input', { bubbles: true }))
    field.focus()
    field.setSelectionRange(prefix.length, prefix.length + example.length)
  }

  function canDraft(key: string, button: HTMLButtonElement) {
    return app.page === 'chat' && button.isConnected && button.dataset.id === key &&
      commandAllowed('mcp') && button.closest<HTMLElement>('.mcp-catalog')?.dataset.chat === app.chatId
  }

  // Only complete a bare alias prefix. An exact alias must keep its normal
  // Enter behavior even if another server name starts with the same text.
  function mcpMatches(value: string) {
    const prefix = value.match(/^\/mcp ([A-Za-z0-9_-]{0,64})$/)?.[1]
    if (prefix === undefined || app.page !== 'chat' || pending || resolving || modes.current() ||
        !commandAllowed('mcp')) return []
    const aliases = mcpServers(app.state)
    return aliases.includes(prefix) ? [] : aliases.filter(alias => alias.startsWith(prefix))
  }

  const actions: Commands = {
    ...tasks.actions,
    completeMcp(alias, button) {
      const field = $<HTMLTextAreaElement>('#compose textarea')
      if (!field || !button?.isConnected || !button.closest('#compose .tools') || button.closest('[inert]')) return
      if (field.value !== button.dataset.prefix || !mcpMatches(field.value).includes(alias)) {
        dismissMcpMatches()
        return
      }
      field.value = '/mcp ' + alias
      field.dispatchEvent(new Event('input', { bubbles: true }))
      field.focus()
    },
    mcpFields(key, b) {
      if (!b || !canDraft(key, b)) return
      const original = required<HTMLTextAreaElement>('#compose textarea')
      const occupied = () => original.value !== '' || pending || resolving || !!modes.current()
      if (occupied()) return notice(tr('Send a message or clear the field first'))
      const { chatId, user } = app
      const entry = mcpFields(app.messages, app.state, key)
      if (!entry) return notice(tr('Refresh'))
      dialog(tr('Fill in fields'), fieldsForm(entry.path, entry.fields))
      const form = required<HTMLFormElement>('#mcpFields', modal)
      modal.addEventListener('close', function discard() {
        if (modal.open && form.isConnected) return
        modal.removeEventListener('close', discard)
        form.remove()
      })
      const error = required('.hex-error', form)
      form.oninput = () => { error.textContent = '' }
      form.onsubmit = event => {
        event.preventDefault()
        event.stopPropagation()
        if (!modal.open || !form.isConnected) return
        // A task report may redraw the feed while the dialog is open.
        // Recheck the recorded discovery, even if its old button is gone.
        if (!original.isConnected || app.page !== 'chat' || app.chatId !== chatId || user !== app.user ||
            !commandAllowed('mcp') || mcpFields(app.messages, app.state, key)?.source !== entry.source) {
          error.textContent = tr('Refresh')
          return
        }
        if (occupied()) {
          error.textContent = tr('Send a message or clear the field first')
          return
        }
        const result = fieldCommand(entry.path, entry.fields, new FormData(form))
        if (!result.text) {
          const index = result.index
          error.textContent = (index === undefined ? '' : entry.fields[index].name + ' · ') + result.error
          if (index !== undefined) {
            const picker = form.querySelector<HTMLElement>('button[data-choice="field' + index + '"]')
            const input = picker ?? form.querySelector<HTMLElement>('[name="field' + index + '"]')
            input?.focus()
          }
          return
        }
        modal.close()
        insertQuestion(result.text, '', '')
      }
    },
    mcpDraft(key, b) {
      if (!b || !canDraft(key, b)) return
      const draft = mcpDraft(app.messages, app.state, key)
      if (!draft) return notice(tr('Refresh'))
      const { text, at, length } = draft
      insertQuestion(text.slice(0, at), text.slice(at, at + length), text.slice(at + length))
    },
    limitExample() {
      const prefix = locale === 'ru' ? 'Поместится ли в 24 байта: ' : 'Does this fit in 24 UTF-8 bytes: '
      insertQuestion(prefix, locale === 'ru' ? 'Завтра в 10' : 'Tomorrow at 10')
    },
    scheduleAnswer(k, b) {
      if (app.user.role !== 'admin' || !b?.isConnected || b.dataset.id !== k || app.pending) return
      const run = installedRun(app.messages, Number(k))
      const source = reportOperand(app.messages, Number(k))
      const displayed = b.closest('.saved-run')?.querySelector('.proof-info code')?.textContent
      if (!run || !source || displayed !== run.proof) return
      openReport({ api, dialog, modal, notice, render, state: () => app.state }, { ...run, ...source })
    },
    reuseLocal(k) {
      const message = app.messages[Number(k)]
      if (!message?.local || message.role !== 'user') return
      const source = operand(app.messages, Number(k) + 3)
      if (source?.sourceKind === 'file') {
        const at = message.content.indexOf(source.input)
        if (at < 0) return
        return insertQuestion(message.content.slice(0, at), source.input, message.content.slice(at + source.input.length))
      }
      const end = message.content.indexOf(':')
      if (message.content.trimStart().startsWith('/')) return
      if (end > 0) insertQuestion(message.content.slice(0, end + 1) + ' ', '')
      else {
        const draft = numericDraft(app.messages, Number(k))
        if (draft) insertQuestion(draft.prefix, '', draft.suffix)
      }
    },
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
      const chatId = app.chatId
      if (app.page !== 'chat') await render('chat')
      if (app.page !== 'chat' || app.chatId !== chatId) return
      const t = required<HTMLTextAreaElement>('#compose textarea')
      if (k === 'mcp' || k.startsWith('mcp ')) {
        if (!commandAllowed('mcp') || (k !== 'mcp' && !mcpServers(app.state).includes(k.slice(4)))) return
        // Never attach existing text to a command for an external server.
        if (modes.current() || (t.value && !'/mcp'.startsWith(t.value))) {
          notice(tr('Send a message or clear the field first'))
          return t.focus()
        }
        t.value = k === 'mcp' ? '/mcp ' : '/' + k
        t.dispatchEvent(new Event('input', { bubbles: true }))
        return t.focus()
      }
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
    async copy(k, button) {
      const row = app.messages[+k]
      if (!row || !button?.isConnected || app.page !== 'chat') return
      const value = button.closest('.msg')?.querySelector<HTMLElement>('.report-quantity')
      const answer = chatQuantity(app.state, app.chatId, row)
      if (answer || value) {
        // Never substitute the underlying number, a proof or a different
        // message when the displayed receipt has changed.
        if (!answer || !value || value.textContent !== answer.text) return notice(tr('Refresh'))
        try {
          await navigator.clipboard.writeText(answer.text)
        } catch {
          if (value.isConnected && value.textContent === answer.text) selectQuantity(value, notice)
          return
        }
      } else {
        await navigator.clipboard.writeText(row.content)
      }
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
      if (!pending && taskActive(app.state.task)) return
      await api('stop')
      return notice(tr('Stop after current request'))
    },
  }

  return {
    actions, send, long, mcpMatches,
    get pending() { return pending },
    get checkingScript() { return checkingScript },
  }
}
