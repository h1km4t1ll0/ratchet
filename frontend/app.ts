import { required, errorMessage } from './dom.js'
import { filterFields, mountFilters } from './filters.js'
import type { User, State, Members, Stats, Patch, Change, Message, Result } from './types.js'
import { controls, route, locationFor, copyLink } from './inside.js'
import { tr, setupLanguages } from './i18n.js'
import { styleChoices } from './choices.js'
import { mountReasoning, readReasoning } from './reasoning.js'
import { workflow, flows } from './learning.js'
import { commandMatches, composer, skillDraft } from './composer.js'
import { pick, label } from './models.js'
import { preview, reviewable } from './chat.js'
import * as access from './access.js'
import * as ui from './ui.js'
import { icon } from './art.js'
const { h, button, ib, field, submit } = ui
const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s)
const modal = required<HTMLDialogElement>('#modal')
let setup = false,
  me: User,
  s: State,
  page = 'chat',
  id: string = crypto.randomUUID(),
  messages: Message[] = [],
  pending = false,
  checkingScript = false,
  timer: number,
  toastTimer: number,
  draft = ''
const drafts = new Map<string, string>()
const hex = flows({
  state: () => s,
  api,
  dialog,
  notice,
  render,
  modal,
  plainMessage(text) {
    modal.close()
    return send(text, true)
  },
  clearChat(original) {
    const input = $<HTMLTextAreaElement>('#compose textarea')
    if (input?.value === original) {
      input.value = ''
      input.style.height = ''
      draft = ''
      drafts.delete(id)
      quick.close()
    }
  },
})
const quick = composer({
  state: () => s,
  user: () => me,
  api,
  notice,
  tools: ui.tools,
  allowed: commandAllowed,
  picker: openPicker,
})
const modes = controls({ api, modal, dialog, notice, user: () => me, readOnly: quick.readOnly })
// Remember only rejected draft identities in this tab. The engine checks
// the stored digest for every trial and approval, including after a reload.
const changedProgram = 'The verified program changed since preview. Generate a new draft before approving.'
const changedSample = 'Sample output changed. Generate a new tool.'
const wrongCount = 'Hex blocked a count that does not match the selected unit.'
const blockedSource = new Set([
  wrongCount,
  'Hex could not link the declared helper to the output. Nothing was enabled.',
  'Hex blocked a generated helper without an independent result equation. Nothing was enabled.',
  'Hex could not confirm a different answer on a second input. Nothing was enabled.',
])
const rejectedPlans = new Map<string, string>()
const reviewKey = (chat: string, token: string) => JSON.stringify([me.tenant, chat, token])

function showRejectedPlan() {
  const form = $<HTMLFormElement>('#chatPlan, #toolPlan')
  if (!form?.dataset.token) return
  const reason = rejectedPlans.get(reviewKey(id, form.dataset.token))
  if (!reason) return
  form.dataset.rejected = 'true'
  form.querySelectorAll('.proof, .build-preview').forEach(el => el.remove())
  const result = form.querySelector<HTMLElement>('.dry-run')
  if (result) result.hidden = true
  for (const button of form.querySelectorAll<HTMLButtonElement>('.primary, [data-act=tryTool], [data-act=verifyJob], [data-act=testJob], [data-act=cronPreset]'))
    button.disabled = true
  for (const field of form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea'))
    field.readOnly = true
  const alert = required('.hex-error', form)
  if (!alert.textContent) alert.textContent = tr(reason)
}

async function api<K extends string>(op: K, args: Record<string, unknown> = {}, question?: Message): Promise<Result<K>> {
  const res = await fetch('/api', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Ratchet': '1' },
    body: JSON.stringify({ op, ...args }),
  })
  const result = question && res.headers.get('content-type')?.includes('application/x-ndjson')
    ? await readReasoning(res, String(args.id), question, () => {
        if (page === 'chat' && args.id === id) thread()
      })
    : await res.json().catch(() => ({ error: tr('Ratchet server unavailable') }))
  if (result.error === 'AUTH' && me?.authenticated) {
    location.reload()
    throw Error(tr('Session expired'))
  }
  if ((op === 'tryTool' || op === 'decidePlan') && typeof args.id === 'string' && typeof args.token === 'string') {
    // A refused edit is correctable. Only retire evidence for the actual
    // stored program. Tools use the server's copy and submit no source.
    const refused = blockedSource.has(result.error) && (args.script === undefined ||
      (args.id === id && ui.matchesPendingSource(messages, args.token, args.script)))
    if (result.error === changedProgram || result.error === changedSample || refused)
      rejectedPlans.set(reviewKey(args.id, args.token), result.error)
  }
  if (result.error) throw Error(tr(result.error))
  return result.data
}
function notice(text: string) {
  clearTimeout(toastTimer)
  const toast = required('#toast')
  if (modal.open) modal.append(toast)
  else document.body.append(toast)
  toast.textContent = text
  toastTimer = setTimeout(() => (toast.textContent = ''), 4500)
}
function dialog(title: string, content: string) {
  quick.close()
  if (modal.open) modal.close()
  document.body.append(required('#toast'))
  modal.innerHTML = `<div class="row"><h2 class="grow">${h(title)}</h2>${ib('close', 'close', tr('Close'))}</div>${content}`
  styleChoices(modal)
  modal.showModal()
}
modal.addEventListener('click', (e) => {
  if (e.target !== modal) return
  const r = modal.getBoundingClientRect()
  if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) modal.close()
})
function chrome() {
  const top = $('.recent')?.scrollTop || 0
  const railTop = required('#rail').scrollTop
  const unsent = [...drafts]
    .filter(([key]) => !s.sessions.some((c) => c.id === key))
    .map(([key, text]) => ({ id: key, title: `${tr('Draft')} · ` + text.trim().slice(0, 64) }))
  required('#rail').innerHTML = ui.rail({ ...s, sessions: [...unsent, ...s.sessions] }, page, id, me)
  required('.recent').scrollTop = top
  required('#rail').scrollTop = railTop
  required('#top').innerHTML = ui.top(s, page, id)
  if (page !== 'chat' || s.sessions.some((x) => x.id === id))
    $('#top .online')?.insertAdjacentHTML('beforebegin', copyLink(locationFor(page, id)))
  if (me.role !== 'admin') $('#top [data-act="operator"]')?.remove()
  if ((pending || s.busy) && page !== 'chat' && me.role !== 'viewer')
    required('#top').insertAdjacentHTML('beforeend', button('stop', 'stop', tr('Stop task')))
}
function commandAllowed(k: string): boolean {
  return (
    Object.hasOwn(ui.tools, k) &&
    s.config.tools.split(',').includes(k) &&
    k !== 'edit' &&
    (k !== 'organize' || (!!s.project && s.config.tools.split(',').includes('list'))) &&
    !(quick.readOnly() && ['write', 'move', 'mkdir', 'organize', 'remember', 'plugin', 'propose'].includes(k)) &&
    (k !== 'propose' || (me.role === 'admin' && s.config.canPropose)) &&
    (me.role === 'admin' || (me.role === 'operator' && !['write', 'move', 'mkdir', 'organize', 'remember', 'plugin'].includes(k)))
  )
}
function thread(force = false) {
  const feed = $('#feed')
  if (!feed) return
  const pin = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 140
  const previousY = feed.scrollTop
  const expanded = Array.from(feed.querySelectorAll('details')).map((x) => x.open)
  const fragment = document.createElement('template')
  fragment.innerHTML = ui.feed(s, messages, pending, me.role === 'admin', id, checkingScript, me.tenant)
  const current = feed.querySelector('.thread'),
    next = fragment.content.querySelector('.thread')
  if (current && next) {
    const from = Array.from(current.children),
      to = Array.from(next.children)
    for (let i = 0; i < Math.max(from.length, to.length); i++) {
      if (!to[i]) from[i].remove()
      else if (!from[i]) current.append(to[i])
      else if (from[i].getAttribute('data-thought') && from[i].getAttribute('data-thought') === to[i].getAttribute('data-thought')) continue
      else if (
        !from[i].isEqualNode(to[i]) &&
        !(from[i].hasAttribute('open') && to[i].tagName === 'DETAILS' && from[i].innerHTML === to[i].innerHTML)
      )
        from[i].replaceWith(to[i])
    }
  } else feed.replaceChildren(fragment.content)
  if (!force) feed.querySelectorAll('details').forEach((el, i) => (el.open = !!expanded[i]))
  mountReasoning(feed, id)
  hex.bind($<HTMLFormElement>('#chatPlan'))
  showRejectedPlan()
  restrict()
  feed.scrollTop = pin || force ? feed.scrollHeight : previousY
  const send = $<HTMLButtonElement>('.send')
  if (!send) return
  const running = pending || s.busy
  send.innerHTML = icon(running ? 'stop' : 'arrow', 21)
  send.type = running ? 'button' : 'submit'
  send.ariaLabel = running ? tr('Stop') : tr('Send')
  if (running) send.dataset.act = 'stop'
  else delete send.dataset.act
}
function restrict() {
  if (me.role === 'admin') return
  for (const x of document.querySelectorAll(
    '[data-act="chatSchedule"],[data-act="makeJob"],[data-act="picker"],[data-act="rename"],[data-act="deleteChat"],[data-act="feedback"],[data-id="settings"],[data-id="memory"],[data-id="tool"],[data-act="operator"]',
  ))
    x.remove()
  if (me.role === 'viewer') {
    $<HTMLFormElement>('#compose')?.remove()
    document.querySelectorAll('[data-act="commands"]').forEach((x) => x.remove())
    document.querySelectorAll('[data-act="run"],[data-act="new"]').forEach((x) => x.remove())
  }
}
let pageData: { messages?: Message[]; members?: Members; stats?: Stats; patches?: Patch[] },
  renderId = 0,
  settingsTab = 'model'
async function render(next = page, reset = false, destination?: string) {
  if (me.role !== 'admin' && !['chat', 'access', 'stats', 'history'].includes(next)) next = 'history'
  if (next !== page || reset) quick.close()
  const n = ++renderId,
    same = page === next && !reset,
    origin = id,
    chatId = destination ?? origin
  const wasExtensions = next === 'settings' && settingsTab === 'extensions'
  document.body.classList.remove('open')
  if (modal.open) modal.close()
  // Until both requests succeed, the visible thread, draft and commands
  // belong to the original chat. Only the newest render may unlock it.
  const view = required('#view')
  view.inert = chatId !== origin
  if (view.inert) view.setAttribute('aria-busy', 'true')
  else view.removeAttribute('aria-busy')
  const [state, extra] = await Promise.all([
    api('state'),
    next === 'chat'
      ? api('messages', { id: chatId }).then(messages => ({ messages }))
      : next === 'stats'
        ? api('stats').then(stats => ({ stats }))
        : next === 'access' && me.role === 'admin'
          ? api('members').then(members => ({ members }))
          : wasExtensions
            ? api('patches').then(patches => ({ patches }))
            : {},
  ]).finally(() => {
    if (n === renderId) {
      view.inert = false
      view.removeAttribute('aria-busy')
    }
  })
  if (n !== renderId || origin !== id) return
  if (destination !== undefined) {
    const previous = $<HTMLTextAreaElement>('#compose textarea')?.value ?? draft
    if (previous) drafts.set(id, previous)
    else drafts.delete(id)
    if (id !== chatId) {
      quick.reset()
      modes.choose(null)
    }
    id = chatId
    draft = drafts.get(id) || ''
  }
  const scroller = $('#view .scroll')
  const y = same ? scroller?.scrollTop || 0 : 0
  if (!reset && $<HTMLFormElement>('#compose')) draft = required<HTMLTextAreaElement>('#compose textarea').value
  if (page !== next) modes.choose(null)
  page = next
  s = state
  const hash = locationFor(page, id)
  if (!routing && !same && location.hash !== hash) history.pushState(null, '', hash)
  s.extensions = wasExtensions
  pageData = extra
  s.patches = pageData.patches
  paint(same, y)
  if (!same) enterPage()
}

function paint(same: boolean, y: number) {
  const extra = pageData
  chrome()
  if (page === 'chat') {
    const keep = same && $('#feed') && $<HTMLFormElement>('#compose')
    if (!keep) {
      required('#view').innerHTML = ui.chat()
      required<HTMLTextAreaElement>('#compose textarea').value = draft
      if (draft) required<HTMLTextAreaElement>('#compose textarea').dispatchEvent(new Event('input', { bubbles: true }))
    }
    messages = extra.messages ?? []
    thread(!keep)
    modes.paint()
    quick.refresh()
  } else {
    required('#view').innerHTML =
      page === 'access'
        ? access.access(me, extra.members ?? { members: [] })
        : page === 'stats'
          ? access.stats(extra.stats!, s)
          : ['evolve', 'clock'].includes(page)
            ? workflow(s, page)
            : ui.page(s, page)
    styleChoices(required('#view'))
    required('#view .scroll').scrollTop = y
    if (page === 'settings' && !s.extensions) connectionStatus()
  }
  restrict()
}
async function connectionStatus() {
  const target = $('#probeResult')
  const { provider, model } = s.config
  if (!target || !['mlx', 'local'].includes(provider)) return
  target.textContent = tr('Checking availability…')
  try {
    const ids = await api('models', { provider })
    if (target.dataset.probed) return
    target.textContent = ids.includes(model) ? tr('Model available') : tr('Server available, select a model')
    if (ids.includes(model)) target.classList.add('live')
  } catch (e) {
    if (!target.dataset.probed) target.textContent = errorMessage(e)
  }
}
let stepTimer: number
async function saveSteps(el = $<HTMLInputElement>('#steps')) {
  clearTimeout(stepTimer)
  if (!el || !el.reportValidity() || el.value === s.config.steps) return
  const steps = el.value
  try {
    await api('limits', { steps })
    s.config.steps = steps
  } catch (e) {
    el.value = s.config.steps
    notice(errorMessage(e))
  }
}
function openPicker(show = dialog, dismiss = () => modal.close()) {
  if (me.role !== 'admin') return
  if (s.busy || pending) return notice(tr('Wait for the task to complete'))
  if (!modal.open) modal.querySelector('#picker')?.remove()
  pick(s.config, api, show, async (data) => {
    const f = $('#picker')
    if (!f || (f.closest('dialog') && !modal.open)) return
    await api('connection', data)
    if (f.isConnected) dismiss()
    await render()
    notice(`${tr('Selected')} · ` + label(s.config))
  })
}

async function long<T>(task: () => Promise<T>, schedule = false) {
  if (pending) throw Error(tr('Wait for the current run to finish'))
  checkingScript = schedule
  pending = true
  s.busy = true
  chrome()
  thread()
  let active = false
  timer = setInterval(async () => {
    if (active || page !== 'chat') return
    const session = id
    active = true
    try {
      const rows = await api('messages', { id })
      if (
        pending &&
        page === 'chat' &&
        id === session &&
        (rows.length !== messages.length || rows.at(-1)?.time !== messages.at(-1)?.time)
      ) {
        messages = rows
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
    if (page === 'chat' || page === 'evolve' || page === 'settings') await render()
    else {
      s.busy = false
      chrome()
      restrict()
    }
  }
}
async function send(input: string, ordinary = false) {
  if (!input.trim() || pending) return
  if (s.busy) {
    s.busy = (await api('state')).busy
    if (s.busy) return notice(tr('Finish the current task first'))
  }
  if (page !== 'chat') await render('chat')
  const admin = me.role === 'admin'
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
  if (s.config.provider === 'offline' && !input.startsWith('/') && intent !== 'links') {
    draft = input
    if (me.role !== 'admin') return notice(tr('No model connected yet. Type / for commands.'))
    dialog(
      tr('Connect a model'),
      `<p>${tr('Select a provider for free chat. The draft will remain in the chat. Tool commands work without a model.')}</p>${button('picker', 'model', tr('Select model'), '', 'primary')} ${button('commands', 'terminal', tr('Commands'))}`,
    )
    return
  }
  required<HTMLTextAreaElement>('#compose textarea').value = ''
  required<HTMLTextAreaElement>('#compose textarea').style.height = '66px'
  required('.tools').innerHTML = ''
  draft = ''
  drafts.delete(id)
  const question = { role: 'user', content: input, time: Date.now() }
  messages.push(question)
  thread(true)
  const options = quick.consume()
  const context = modes.consume()
  const chatId = id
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
// Bind the original instruction to this editor, separate from editable form
// controls. Two tabs cannot silently save over each other's changes.
const skillSources = new WeakMap<HTMLFormElement, { id: string; base: string }>()

function skillSize(text: string) {
  const size = new TextEncoder().encode(text).length
  const meter = required('#skillBytes')
  meter.textContent = size + ' / 8192 B'
  meter.classList.toggle('danger', size > 8192)
}

function openCsv(k: string, previous?: ui.CsvQuery) {
  if (pending || !['sum_csv', 'select_csv'].includes(k)) return
  if (!commandAllowed('read')) return notice(tr('Enable file reading to use this query.'))
  const t = required<HTMLTextAreaElement>('#compose textarea')
  quick.close()
  if (t.value.trim()) return notice(tr('Send a message or clear the field first'))
  const files = (s.files || []).filter(name => !/\s/.test(name) && !name.endsWith('/'))
  const csv = files.filter(name => /\.csv$/i.test(name))
  dialog('CSV · ' + (k === 'sum_csv' ? tr('Sum a column') : tr('Filter rows')), `
    <form id="csvQuery">
      ${field(tr('Workspace file'), 'path', previous?.path ?? (csv.length === 1 ? csv[0] : ''), 'text', 'list="csvFiles" required pattern="\\S+" placeholder="data.csv"')}
      <datalist id="csvFiles">${files.map(name => `<option value="${h(name)}"></option>`).join('')}</datalist>
      ${field(tr('Column'), 'column', previous?.column, 'text', 'required pattern="\\S+" placeholder="' + (k === 'sum_csv' ? 'price' : 'id') + '"')}
      ${field(tr('Filter (optional)'), 'filter', previous?.filter, 'text', 'placeholder="category=books,price&lt;=20"')}
      ${filterFields()}
      <output class="pre" aria-live="polite"></output>
      <div class="skill-actions">
        ${me.role === 'admin' && commandAllowed('skill') ? button('saveCsvSkill', 'skill', tr('Save skill')) : ''}
        ${submit(tr('Use in chat'))}
      </div>
    </form>`)
  const f = required<HTMLFormElement>('#csvQuery')
  mountFilters(f)
  const preview = required<HTMLOutputElement>('output', f)
  const update = () => {
    const data = new FormData(f)
    preview.value = ['/' + k, data.get('path') || '…', data.get('column') || '…', String(data.get('filter') || '').trim()].join(' ').trim()
  }
  update()
  f.oninput = update
  f.onsubmit = event => {
    event.preventDefault()
    event.stopPropagation()
    if (pending || !t.isConnected || !commandAllowed('read') || t.value.trim()) return
    update()
    if (new TextEncoder().encode(preview.value).length > 16384) return notice(tr('Enter a message up to 16 KB'))
    t.value = preview.value
    t.dispatchEvent(new Event('input', { bubbles: true }))
    modal.close()
    t.focus()
  }
}

function skillForm(name = '', text = '', removing = false) {
  if (removing) {
    dialog(tr('Delete selected entry?'), `<form id="deleteSkill">
      <h3>${h(name)}</h3><pre class="removed">${h(text)}</pre>
      <div class="hex-error" role="alert"></div>
      <div class="skill-actions">${button('close', 'close', tr('Cancel'))}${submit(tr('Delete'))}</div>
    </form>`)
    skillSources.set(required('#deleteSkill', modal), { id: name, base: text })
    return
  }
  dialog(
    name ? tr('Edit skill') : tr('New skill'),
    `<form id="saveSkill">
      ${field(tr('Name in Latin characters'), 'id', name, 'text', name ? 'readonly' : 'required pattern="[a-zA-Z0-9_\\-]{1,64}"')}
      ${field(tr('Instruction'), 'input', '', 'area', 'required aria-describedby="skillBytes"')}
      <div id="skillBytes"></div>
      <div class="hex-error" role="alert"></div>
      <div class="skill-actions">${name ? button('copySkill', 'copy', tr('Save a copy')) : ''}${submit(tr('Save skill'))}</div>
    </form>`,
  )
  const form = required<HTMLFormElement>('#saveSkill', modal)
  const editor = required<HTMLTextAreaElement>('textarea', form)
  editor.value = text
  editor.oninput = () => skillSize(editor.value)
  skillSize(editor.value)
  skillSources.set(form, { id: name, base: name ? text : '' })
  if (!name) required<HTMLInputElement>('[name=id]', form).focus()
}
function showPatch(text: Change, status = 'ready') {
  const cmd =
    (me.tenant === 'default' ? '' : 'RATCHET_TENANT=' + me.tenant + ' ') + './ratchet review ' + text.id
  const next =
    status === 'ready'
      ? `<p>${tr('Build separately')}</p><section class="snippet"><div class="row"><small class="grow">${tr('Terminal')}</small>${ib('snippet', 'copy', tr('Copy command'))}</div><pre>${h(cmd)}</pre></section>`
      : `<p>${status === 'present' ? tr('The proposed snippet is already in the code.') : tr('Source code has changed. Request a new edit.')}</p>`
  return dialog(
    `${tr('Change')} ` + text.module + '.rt',
    `${text.task ? '<p>' + h(text.task) + '</p>' : ''}<p>${tr('Before')}</p><pre class="removed">${h(text.old)}</pre><p>${tr('Suggestion')}</p><pre class="added">${h(text.input)}</pre><p>${tr('How to verify')}</p><div class="pre">${h(text.test)}</div>${next}`,
  )
}
async function action(a: string, k = '', btn?: HTMLButtonElement) {
  if (btn && quick.click(a, k, btn)) return
  if (a === 'copyLink') {
    await navigator.clipboard.writeText(new URL(k, location.href).href)
    return notice(tr('Link copied'))
  }
  if (me.role === 'admin' && Object.hasOwn(modes.actions, a)) {
    quick.close()
    return modes.actions[a](k)
  }
  if (btn?.form && (a === 'tryTool' || a === 'replayTool') && me.role === 'admin') {
    const f = btn.form
    const token = f.dataset.token
    if (f.dataset.rejected || !token) return
    const key = reviewKey(id, token)
    const replay = a === 'replayTool'
    const result = required(replay ? '.tool-example [role=status]' : '.dry-run', f)
    result.textContent = ''
    result.hidden = true
    return hex.wait(f, btn, tr('Executing'), async () => {
      const sample = ui.pendingExample(messages, token)
      if (!sample) throw Error(tr('Incomplete preview. Generate a new tool.'))
      const input = replay ? sample.input : required<HTMLTextAreaElement>('textarea', f).value
      const output = await api('tryTool', { id, token, input })
      if (typeof output !== 'string' || !/\P{White_Space}/u.test(output))
        throw Error(tr('Ratchet server unavailable'))
      if (replay && output !== sample.expected) {
        rejectedPlans.set(key, changedSample)
        throw Error(tr(changedSample))
      }
      if (!f.isConnected) return
      result.textContent = replay ? tr('Example matched') : output
      result.hidden = false
      result.scrollIntoView({ block: 'nearest' })
    }).finally(async () => {
      showRejectedPlan()
      // Hex closes a disproved count on the server. Refresh only the
      // affected chat, leaving the trial input out of the conversation.
      if (f.isConnected && page === 'chat' && reviewKey(id, token) === key && rejectedPlans.get(key) === wrongCount)
        await render()
    })
  }
  if (a === 'cancelTool' && me.role === 'admin') return decidePlan($<HTMLFormElement>('#toolPlan'), 'cancel')
  if (a === 'cancelPlan' && me.role === 'admin') return decidePlan($<HTMLFormElement>('#chatPlan'), 'cancel')
  if (btn && Object.hasOwn(hex.actions, a) && me.role === 'admin') return hex.actions[a](k, btn)
  if (a === 'backChat') return render('chat')
  if (a === 'picker') {
    if (page === 'chat' && $<HTMLButtonElement>('.provider')) {
      modal.close()
      return quick.click('quickModel', '', required<HTMLButtonElement>('.provider'))
    }
    return openPicker()
  }
  if (a === 'settingsTab') {
    if (k === settingsTab) return
    settingsTab = k
    return render('settings', true)
  }
  if (a === 'minus' || a === 'plus') {
    const el = required<HTMLInputElement>('#steps')
    if (a === 'minus') el.stepDown()
    else el.stepUp()
    clearTimeout(stepTimer)
    stepTimer = setTimeout(() => saveSteps(el), 220)
    return
  }
  if (a === 'patch')
    return showPatch(await api('patch', { id: k }), s.patches?.find((x) => x.id === k)?.status)
  if (a === 'reveal') {
    const el = btn?.closest('.password')?.querySelector('input')
    if (el && btn) {
      el.type = el.type === 'text' ? 'password' : 'text'
      btn.title = btn.ariaLabel =
        el.name === 'token'
          ? el.type === 'text'
            ? tr('Hide key')
            : tr('Show key')
          : el.type === 'text'
            ? tr('Hide password')
            : tr('Show password')
      btn.ariaPressed = String(el.type === 'text')
    }
    return
  }
  if (a === 'logout') {
    await api('logout')
    location.reload()
    return
  }
  if (['changePass', 'createTenant', 'addMember'].includes(a))
    return dialog(
      {
        changePass: tr('Change password'),
        createTenant: tr('Create tenant'),
        addMember: tr('Add member'),
      }[a]!,
      access.invite(a),
    )
  if (a === 'manageMember') {
    const member = (await api('members')).members.find((u) => u.username === k)
    if (!member) return render()
    return dialog(`${tr('Access')} · ` + k, access.manage(member))
  }
  if (['removeMember', 'revokeSessions'].includes(a)) {
    if (
      confirm(
        (a === 'removeMember'
          ? `${tr('Revoke access and close all user sessions')} `
          : `${tr('End all user sessions')} `) +
          k +
          '?',
      )
    ) {
      await api(a, { username: k })
      await render()
    }
    return
  }
  if (['approve', 'deny'].includes(a)) {
    await api(a, { id: k })
    modal.close()
    return
  }
  if (a === 'menu') {
    quick.close()
    required('#toast').textContent = ''
    document.body.classList.toggle(innerWidth <= 800 ? 'open' : 'closed')
    return
  }
  if (a === 'close') return modal.close()
  if (a === 'refresh' && !me?.authenticated) return init()
  if (a === 'page' && k === 'settings') settingsTab = 'model'
  if (a === 'page' || a === 'refresh') return render(k || page)
  if (a === 'probe') {
    const result = required('#probeResult')
    const btn = required<HTMLButtonElement>('[data-act=probe]')
    result.dataset.probed = '1'
    result.className = 'model-status'
    btn.disabled = true
    result.textContent = tr('Waiting for model response…')
    try {
      const response = await api('probe')
      result.textContent = `${tr('Response received in')} ` + (response / 1000).toFixed(2) + ` ${tr('s')}`
      result.className = 'model-status live'
    } catch (e) {
      result.className = 'model-status danger'
      result.textContent = errorMessage(e)
    } finally {
      btn.disabled = false
    }
    return
  }
  if (a === 'new' || a === 'open') {
    if (pending) throw Error(tr('Finish the current task first'))
    const next = k || crypto.randomUUID()
    await render('chat', true, next)
    if (innerWidth > 800) return $<HTMLTextAreaElement>('#compose textarea')?.focus({ preventScroll: true })
    return
  }
  if (a === 'run') {
    modal.close()
    const original = $<HTMLTextAreaElement>('#compose textarea')?.value
    if (original?.trim()) {
      notice(tr('Send a message or clear the field first'))
      return required<HTMLTextAreaElement>('#compose textarea').focus()
    }
    return send(k)
  }
  if (a === 'commands') {
    modal.close()
    if (page !== 'chat') await render('chat')
    return quick.click('quickCommands', '', required<HTMLButtonElement>('[data-act=quickCommands]'))
  }
  if (a === 'csvQuery' || a === 'editCsv') {
    if (a === 'editCsv' && me.role !== 'admin') return
    const previous = a === 'editCsv' ? ui.csvAction(messages[Number(k)]) : undefined
    if (a === 'editCsv' && !previous) return
    if (previous) k = previous.tool
    return openCsv(k, previous)
  }
  if (a === 'receiptSkill') {
    if (me.role !== 'admin' || pending || page !== 'chat' || !commandAllowed('read') || !commandAllowed('skill')) return
    const record = ui.exportRecord(messages, Number(k), me.tenant)
    if (record?.command) return skillForm('', record.command)
    return
  }
  if (a === 'saveCsvSkill' && btn?.form?.matches('#csvQuery')) {
    if (me.role !== 'admin' || pending || !commandAllowed('skill') || !commandAllowed('read')) return
    if (!btn.form.reportValidity()) return
    const text = required<HTMLOutputElement>('output', btn.form).value
    if (!ui.csvSkill(text)) return
    if (new TextEncoder().encode(text).length > 8192) return notice(tr('Instruction exceeds 8 KB'))
    return skillForm('', text)
  }
  if (a === 'applySkill') {
    if (!commandAllowed('skill') || !s.skills.includes(k) || pending) return
    if (page !== 'chat') await render('chat')
    const t = $<HTMLTextAreaElement>('#compose textarea')
    if (!t || !commandAllowed('skill') || !s.skills.includes(k)) return
    const original = t.value
    const instruction = await api('skill', { id: k })
    if (!t.isConnected || t.value !== original || pending) return
    const query = ui.csvSkill(instruction)
    if (query) return openCsv(query.tool, query)
    const next = skillDraft(k, instruction, original)
    if (new TextEncoder().encode(next).length > 16384) return notice(tr('Enter a message up to 16 KB'))
    t.value = next
    t.dispatchEvent(new Event('input', { bubbles: true }))
    t.focus()
    return
  }
  if (a === 'insert') {
    modal.close()
    if (page !== 'chat') await render('chat')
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
  }
  if (a === 'events')
    return dialog(
      tr('Activity log'),
      messages
        .map(
          (m) =>
            `<details><summary>${ui.date(m.time)} · ${h(m.role)}</summary><pre>${h(m.content)}</pre></details>`,
        )
        .join('') || `<p>${tr('No events in this chat yet.')}</p>`,
    )
  if (a === 'snippet') return
  if (a === 'operator') {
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
  }
  if (a === 'rename')
    return dialog(
      tr('Chat title'),
      `<form id="rename"><input type="hidden" name="id" value="${h(k)}">${field(tr('Name'), 'input', s.sessions.find((x) => x.id === k)?.title, 'text', 'required') + submit(tr('Save'))}</form>`,
    )
  if (a === 'skillFromMessage') {
    const m = messages[Number(k)]
    if (me.role === 'admin' && m?.role === 'user' && !pending) skillForm('', m.content)
    return
  }
  if (a === 'copySkill' && btn?.form?.matches('#saveSkill'))
    return skillForm('', required<HTMLTextAreaElement>('textarea', btn.form).value)
  if (a === 'skillForm' || a === 'deleteSkill') {
    const text = k ? await api('skill', { id: k }) : ''
    if (page === 'skill' && !modal.open) skillForm(k, text, a === 'deleteSkill')
    return
  }
  if (a === 'copy') {
    await navigator.clipboard.writeText(messages[+k].content)
    return notice(tr('Response copied'))
  }
  if (a === 'noteDraft') {
    const note = messages[+k].content.replace(/\s+/gu, ' ').trim()
    dialog(tr('Add to memory'), `<form id="saveNote">
      ${field(tr('Knowledge base'), 'input', note, 'area', 'required')}
      <small>${tr('Members of a tenant share history, files, and memory.')}</small>
      <div class="row"><output class="grow"></output>${submit(tr('Save'))}</div></form>`)
    const input = required<HTMLTextAreaElement>('#saveNote textarea')
    const countBytes = () => {
      const bytes = new TextEncoder().encode(input.value.replace(/\s+/gu, ' ').trim()).length
      required('#saveNote output').textContent = bytes + ' / 4096 B'
      required<HTMLButtonElement>('#saveNote .primary').disabled = !bytes || bytes > 4096
    }
    input.oninput = countBytes
    countBytes()
    return input.focus()
  }
  if (a === 'memoryHistory') {
    const rows = await api(a)
    if (btn?.isConnected) dialog(tr('Version history'), ui.memoryHistory(rows))
    return
  }
  if (a === 'clearMemoryHistory') {
    if (!confirm(tr('Delete all previous versions?'))) return
    await api(a)
    return modal.close()
  }
  if (a === 'restoreMemory') {
    const editor = required<HTMLTextAreaElement>('#memory textarea')
    if (editor.value !== editor.defaultValue) return notice(tr('Save your changes first.'))
    await api(a, { id: k, base: s.memoryRevision })
    await render()
    return notice(tr('Saved'))
  }
  if (a === 'feedback') {
    const question =
      messages[+k].job ||
      messages
        .slice(0, +k)
        .reverse()
        .find((x) => x.role === 'user')?.content ||
      ''
    return hex.start('evolve', '', { feedback: { question, previous: messages[+k].content } })
  }
  if (a === 'stop') {
    await api('stop')
    return notice(tr('Stop after current request'))
  }
  if (['unschedule', 'deleteTool', 'deleteChat', 'rollback'].includes(a)) {
    if (
      !confirm(a === 'rollback' ? tr('Return to previous instruction?') : tr('Delete selected entry?'))
    )
      return
    await api(a, k ? { id: k } : {})
    if (a === 'deleteChat') {
      drafts.delete(k)
      if (k === id) {
        id = crypto.randomUUID()
        quick.reset()
        draft = ''
      }
    }
    await render()
  }
}
async function decidePlan(f: HTMLFormElement | null, decision: string, data = {}) {
  if (!f || pending || (decision === 'save' && f.dataset.rejected)) return
  const chatId = id
  return hex.wait(f, required<HTMLButtonElement>('.primary', f), tr('Saving'), async () => {
    await api('decidePlan', { ...data, id: chatId, token: f.dataset.token, decision })
    if (id === chatId && page === 'chat') {
      modes.choose(null)
      await render()
      thread(true)
    }
  }).finally(showRejectedPlan)
}
async function form(f: HTMLFormElement) {
  const data: Record<string, string> = {}
  for (const [key, value] of new FormData(f)) if (typeof value === 'string') data[key] = value
  // The skill, rename and relay forms have a control named "id", which
  // shadows HTMLFormElement.id in browsers.
  const op = f.getAttribute('id') ?? ''
  if (['login', 'bootstrap'].includes(op)) {
    try {
      await api(op, data)
      await init()
    } catch (e) {
      required('.form-error', f).textContent = errorMessage(e)
    }
    return
  }
  if (op === 'password') {
    await api(op, data)
    location.reload()
    return
  }
  if (op === 'compose') return send(data.input)
  if (op === 'deleteSkill' || op === 'saveSkill') {
    const original = skillSources.get(f)
    if (!original) return
    if (original.id) data.id = original.id
    data.base = original.base
  }
  if (op === 'saveSkill') {
    const name = required<HTMLInputElement>('[name=id]', f)
    if (!name.readOnly && s.skills.includes(name.value)) {
      name.focus()
      return notice(tr('Name is already taken'))
    }
    if (!data.input.trim()) return notice(tr('Enter a nonempty instruction up to 8 KB.'))
    if (new TextEncoder().encode(data.input).length > 8192) return notice(tr('Instruction exceeds 8 KB'))
  }
  if (op === 'deleteSkill' || op === 'saveSkill') {
    return hex.wait(f, required<HTMLButtonElement>('.primary', f), tr('Saving'), async () => {
      await api(op, data)
      if (!modal.open || !f.isConnected) return
      // render() closes the dialog before the state request completes.
      // Publish the confirmed name to the chat menu during that gap.
      const name = data.id
      if (page === 'chat' && op === 'saveSkill' && name && !s.skills.includes(name)) s.skills.push(name)
      await render()
      notice(tr('Saved'))
    })
  }
  if (op === 'memory') data.base = s.memoryRevision
  if (op === 'saveNote') {
    await api(op, data)
    modal.close()
    return notice(tr('Saved'))
  }
  if (op === 'chatPlan' || op === 'toolPlan') return decidePlan(f, 'save', data)
  if (op === 'recall') {
    required('#results').textContent = (await api(op, data)) || tr('Nothing matched')
    return
  }
  if (op === 'limits') return saveSteps()
  if (op === 'answer') {
    await api(op, data)
    modal.close()
    return
  }
  if (op === 'generate') {
    const text = await long(() => api('generate', data))
    if (typeof text !== 'string') return showPatch(text)
    return skillForm('', text)
  }
  if (f.matches('.hex-request,.hex-panel')) return hex.submit(f, data)
  await api(op, data)
  await render()
  notice(tr('Saved'))
}
function playHex(hex: HTMLElement) {
  const next = { ready: 'dive', dive: 'found', found: 'ready' }[hex.dataset.pose ?? 'ready']
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
    hex.dataset.pose = next
    return
  }
  if (hex.getAnimations().length) return
  // Change pose below the edge of the button, out of sight.
  const jump = [
    { transform: 'translateY(0)', easing: 'ease-out' },
    { transform: 'translateY(-7%)', offset: 0.35, easing: 'ease-in' },
    { transform: 'translateY(105%)' },
  ]
  const drop = hex.animate(jump, { duration: 250, fill: 'forwards' })
  drop.onfinish = () => {
    hex.dataset.pose = next
    drop.cancel()
    hex.animate(jump, { duration: 310, direction: 'reverse' })
  }
}
document.addEventListener('click', (e) => {
  if (!(e.target instanceof Element)) return
  const b = e.target.closest<HTMLButtonElement>('button[data-act]')
  if (b?.dataset.act === 'hex') return playHex(required('.hex', b))
  if (b?.dataset.act === 'snippet') {
    navigator.clipboard
      .writeText(b.closest('.snippet')?.querySelector('pre')?.textContent ?? '')
      .then(() => notice(tr('Copied')))
    return
  }
  if (b?.dataset.act === 'reveal') b.focus()
  if (b?.dataset.act) action(b.dataset.act, b.dataset.id || '', b).catch((err) => notice(errorMessage(err)))
})
document.addEventListener('submit', (e) => {
  e.preventDefault()
  if (e.target instanceof HTMLFormElement && !e.target.closest('[inert]')) form(e.target).catch((err) => notice(errorMessage(err)))
})
document.addEventListener('change', async (e) => {
  const el = e.target
  if (!(el instanceof HTMLInputElement || el instanceof HTMLSelectElement)) return
  if (el.id === 'steps') return saveSteps()
  if (el.name === 'module')
    required('#generate .primary').textContent = el.value ? tr('Prepare patch') : tr('Prepare skill')
  if (!(el instanceof HTMLInputElement) || !el.dataset.tool) return
  const tools = [...document.querySelectorAll<HTMLInputElement>('[data-tool]:checked')].map((x) => x.dataset.tool).join(',')
  try {
    await api('permissions', { tools })
    s.config.tools = tools
  } catch (err) {
    el.checked = !el.checked
    notice(errorMessage(err))
  }
})
document.addEventListener('input', (e) => {
  if (!(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) return
  if (e.target.form && e.target.matches('#toolPlan textarea')) {
    const f = e.target.form
    required('.dry-run', f).hidden = true
    required('.hex-error', f).textContent = ''
  }
  if (e.target.name === 'tenant' && e.target.closest('.tenant'))
    required('.tenant summary').textContent = `${tr('Workspace')} · ` + e.target.value
  if (e.target.id === 'skillFilter') {
    const cards = [...document.querySelectorAll<HTMLElement>('.saved-skill')]
    for (const card of cards)
      card.hidden = !commandMatches(required('h3', card).textContent ?? '', e.target.value)
    required('#noSkills').hidden = cards.some(card => !card.hidden)
  }
  if (e.target.id === 'filter')
    for (const x of document.querySelectorAll('.page .item'))
      x.classList.toggle('hide', !x.textContent.toLowerCase().includes(e.target.value.toLowerCase()))
  if (e.target.closest('#compose')) {
    e.target.style.height = 'auto'
    e.target.style.height = Math.max(66, e.target.scrollHeight) + 'px'
    const term = e.target.value.toLowerCase()
    const hits = /^\/[a-z]*$/.test(term)
      ? s.config.tools.split(',').filter((k) => commandAllowed(k) && ('/' + k).startsWith(term))
      : []
    required('.tools').innerHTML = hits
      .map(
        (k, n) =>
          `<button role="option" aria-selected="${n === 0}" type="button" data-act="insert" data-id="${k}">${icon(ui.tools[k][0], 16)} <code>/${k}</code> ${h(ui.tools[k][1])}</button>`,
      )
      .join('')
  }
})
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') document.body.classList.remove('open')
  if (!me?.authenticated || me.role === 'viewer' || modal.open) return
  if ((e.metaKey || e.ctrlKey) && e.code === 'Slash' && !e.isComposing && page === 'chat') {
    e.preventDefault()
    const trigger = $<HTMLButtonElement>('[data-act=quickCommands]')
    if (trigger && !trigger.disabled && !pending) {
      if (!$('#commandSearch')) trigger.click()
      $<HTMLInputElement>('#commandSearch')?.focus({ preventScroll: true })
    }
    return
  }
  if ((e.metaKey || e.ctrlKey) && e.code === 'KeyK') {
    e.preventDefault()
    action('new').catch((err) => notice(errorMessage(err)))
  }
  if (!(e.target instanceof Element)) return
  const selected = $('.tools [aria-selected=true]')
  if (selected && e.target.matches('#compose textarea')) {
    if (e.key === 'Escape') {
      required('.tools').innerHTML = ''
      return
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const next = e.key === 'ArrowDown' ? selected.nextElementSibling : selected.previousElementSibling
      if (next) {
        selected.ariaSelected = 'false'
        next.ariaSelected = 'true'
        next.scrollIntoView({ block: 'nearest' })
      }
      return
    }
    if (['Enter', 'Tab'].includes(e.key) && !e.shiftKey) {
      e.preventDefault()
      selected.click()
      return
    }
  }
  if (e.target.matches('#compose textarea') && e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault()
    required<HTMLFormElement>('#compose').requestSubmit()
  }
})
function enterPage() {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return
  $('#view .scroll')?.animate(
    [
      { opacity: 0.3, transform: 'translateY(6px)' },
      { opacity: 1, transform: 'none' },
    ],
    { duration: 180, easing: 'ease-out' },
  )
}

// Repaint from memory. Don't resend chat requests or reset one-shot permissions.
function redrawLanguage() {
  quick.close()
  const view = required('#view')
  const y = view.querySelector('.scroll')?.scrollTop || 0
  const fields = 'textarea, input:not([type=checkbox]), select'
  const values = Array.from(view.querySelectorAll<HTMLTextAreaElement | HTMLInputElement | HTMLSelectElement>(fields), (field) => field.value)
  const open = [...view.querySelectorAll('details')].map((el) => el.open)
  const agentOpen = $<HTMLDetailsElement>('.agent-nav')?.open
  const pose = $('.hex-play .hex')?.dataset.pose
  if (me?.authenticated) {
    if (page === 'chat') {
      draft = $<HTMLTextAreaElement>('#compose textarea')?.value || ''
      pageData = { messages }
    }
    paint(false, y)
    if ($<HTMLDetailsElement>('.agent-nav')) required<HTMLDetailsElement>('.agent-nav').open = !!agentOpen
    if (pose && $('.hex-play .hex')) required('.hex-play .hex').dataset.pose = pose
  } else view.innerHTML = access.login(setup)
  view.querySelectorAll<HTMLTextAreaElement | HTMLInputElement | HTMLSelectElement>(fields).forEach((field, i) => {
    if (values[i] === undefined || field.value === values[i]) return
    field.value = values[i]
    if (field.id === 'filter' || field.name === 'tenant' || field.name === 'script' || field.name === 'cron')
      field.dispatchEvent(new Event('input', { bubbles: true }))
    if (field.name === 'module') field.dispatchEvent(new Event('change', { bubbles: true }))
  })
  view.querySelectorAll('details').forEach((el, i) => (el.open = !!open[i]))
  const scroll = view.querySelector('.scroll')
  if (scroll) scroll.scrollTop = y
  enterPage()
}

let routing = false
async function follow() {
  if (!me?.authenticated) return
  if (pending) {
    history.replaceState(null, '', locationFor(page, id))
    return notice(tr('Finish the current task first'))
  }
  const parsed = route(location.hash)
  const target = parsed?.page || (me.role === 'viewer' ? 'history' : 'chat')
  const key = parsed?.key
  routing = true
  try {
    if (target === 'chat' && key && key !== id) await action('open', key)
    else await render(target)
    if (page !== target) {
      history.replaceState(null, '', locationFor(page, id))
      return notice(tr('Administrator privileges required'))
    }
    if (!parsed) history.replaceState(null, '', locationFor(page, id))
    if (!key || target === 'chat') return
    const row =
      target === 'clock'
        ? document.querySelector(`article[data-job="${key}"]`)
        : document.querySelector(`[data-act="copyLink"][data-id="${location.hash}"]`)?.closest('.item, .saved-skill')
    if (!row) return notice(tr('Item not found'))
    row.classList.add('target')
    row.scrollIntoView({ block: 'center' })
    if (target === 'skill') return await action('skillForm', key)
    const inspector = row.querySelector<HTMLButtonElement>('[data-act=inspectTool]')
    if (target === 'tool' && inspector) return await action('inspectTool', key, inspector)
    if (target === 'clock' && s.jobs.find((j) => j.id === key)?.script) {
      hex.editJob(key)
      const area = modal.querySelector('[name=script]')
      if (area) area.closest('details')!.open = true
    }
  } catch (err) {
    // A hash change updates the URL before the requested messages arrive.
    // Restore the visible chat on failure without replacing a newer route.
    if (target === 'chat' && key && key !== id && route(location.hash)?.key === key && $('#compose'))
      history.replaceState(null, '', locationFor(page, id))
    throw err
  } finally {
    routing = false
  }
}
window.addEventListener('hashchange', () => follow().catch((e) => notice(errorMessage(e))))
document.addEventListener('click', (e) => {
  if (!(e.target instanceof Element)) return
  const a = e.target.closest<HTMLAnchorElement>('a.deep-link')
  if (a && a.hash === location.hash && !e.metaKey && !e.ctrlKey) {
    e.preventDefault()
    follow().catch((e) => notice(errorMessage(e)))
  }
})
modal.addEventListener('close', () => {
  if (
    !routing &&
    !modal.open &&
    ['skill', 'clock'].includes(page) &&
    route(location.hash)?.page === page &&
    route(location.hash)?.key
  )
    history.replaceState(null, '', locationFor(page, id))
})

async function init() {
  const session = await api('me')
  if (!session.authenticated) {
    setup = session.setup
    document.body.classList.add('locked')
    required('#view').innerHTML = access.login(setup)
    return
  }
  me = session
  if (me.role === 'admin') await api('autoLocal').catch(() => {})
  await follow()
  document.body.classList.remove('locked')
}
let polling = false
setInterval(async () => {
  if (polling || !me?.authenticated || modal.open || !(pending || s?.busy)) return
  polling = true
  try {
    if (!pending && s.busy) {
      const state = await api('state')
      if (!state.busy) {
        await render()
        return
      }
    }
    if (me.role !== 'admin') return
    const req = await api('approval')
    if (!req || modal.open) return
    const { id } = req
    dialog(
      tr('Allow action?'),
      `${preview(req)}<div class="row">${button('deny', 'close', tr('Deny'), id)}${reviewable(req) ? button('approve', 'shield', tr('Allow once'), id, 'primary') : ''}</div>`,
    )
  } catch (e) {
    notice(errorMessage(e))
  } finally {
    polling = false
  }
}, 600)
setupLanguages(redrawLanguage, notice)
  .then(init)
  .catch((e) => {
    required('#view').innerHTML =
      `<div class="empty"><p>${h(errorMessage(e))}</p>${button('refresh', 'history', tr('Retry'))}</div>`
  })

// A scheduled report can arrive while a different conversation is open.
setInterval(async () => {
  if (
    !s ||
    pending ||
    modal.open ||
    document.hidden ||
    !s.jobs.some((j) => j.next > 0 && j.next <= Date.now())
  )
    return
  try {
    const previous = s,
      latest = await api('state')
    if (s !== previous || latest.busy || pending || modal.open) return
    if (!latest.jobs.every((j) => !j.next || j.next > Date.now())) return
    if (page === 'clock' && !$('.hex-request')) return render()
    if (page === 'chat' && s.jobs.some((j) => 'job-' + j.id === id)) return render()
    s.jobs = latest.jobs
    s.sessions = latest.sessions
    s.history = latest.history
    chrome()
    restrict()
  } catch (e) {
    notice(errorMessage(e))
  }
}, 15000)
