import { conversation } from './chat/run.js'
import { dismissMcpMatches } from './chat/mcp.js'
import { keepTaskUsage, taskMessagesBehind } from './chat/tasks.js'
import { reviewBehind } from './chat/task-review.js'
import { required, errorMessage } from './dom.js'
import type { User, State, Members, Stats, Patch, Message } from './types.js'
import { controls, locationFor } from './inside.js'
import { tr, setupLanguages } from './i18n.js'
import { styleChoices } from './choices.js'
import { workflow } from './hex/plans.js'
import { composer } from './chat/composer.js'
import { development } from './chat/develop.js'
import { h, button, ib } from './controls.js'
import { chat } from './chat/feed.js'
import type { Workspace, Commands } from './app/workspace.js'
import { flows } from './hex/flows.js'
import { reviewPlans } from './hex/review.js'
import { skillEditor } from './chat/skills.js'
import { client } from './app/client.js'
import { modelSettings } from './app/settings.js'
import { accountActions } from './app/account.js'
import { personalInbox, type InboxTrace } from './app/inbox.js'
import { brainPage } from './app/brain.js'
import { desk } from './app/desk.js'
import { personalRadar } from './app/radar.js'
import { toolRemoval } from './app/tool-removal.js'
import { memoryActions } from './app/memory.js'
import { workspaceView, enterPage } from './app/view.js'
import { listen } from './app/events.js'
import { navigation } from './app/navigation.js'
import { bindHexViewer } from './app/hex-viewer.js'
import { watch } from './app/polling.js'
import * as access from './access.js'
import * as ui from './ui.js'
import { find as $ } from './dom.js'

const modal = required<HTMLDialogElement>('#modal')
let setup = false,
  me: User,
  s: State,
  page = 'chat',
  id: string = crypto.randomUUID(),
  messages: Message[] = [],
  toastTimer: number,
  draft = ''
const drafts = new Map<string, string>()

const api = client({
  authenticated: () => !!me?.authenticated,
  onSessionEnd: () => { inbox.end(); radar.end(); missions.close(); missions.session() },
  onProgress(chat) {
    if (page === 'chat' && chat === id) thread()
  },
  onRefusal: (op, args, reason) => reviews.reject(op, args, reason),
})
const workspace: Workspace = {
  api, render, modal, notice, dialog,
  get user() { return me },
  get state() { return s },
  get page() { return page },
  get chatId() { return id },
  get messages() { return messages },
  get pending() { return run.pending },
}
const settings = modelSettings(workspace)
const inbox = personalInbox(workspace, target => {
  void render('brain', false, undefined, target).catch(e => notice(errorMessage(e)))
})
const radar = personalRadar(workspace, inbox.refresh)
const hex = flows({
  messages: () => messages,
  state: () => s,
  api,
  dialog,
  notice,
  render,
  modal,
  plainMessage(text) {
    modal.close()
    return run.send(text, true)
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
  picker: settings.openPicker,
})
const modes = controls({ api, modal, dialog, notice, user: () => me, readOnly: quick.readOnly })

const reviews = reviewPlans(workspace, hex.wait, async () => {
  modes.choose(null)
  await render()
  thread(true)
})
const missions = development(workspace, quick.readOnly, () => {
  quick.close()
  closeTaskPanel()
})
const { thread, chrome: paintChrome, restrict, holdEditor, togglePanel, syncPanel, closeTaskPanel } = workspaceView(workspace, {
  drafts, isChecking: () => run.checkingScript, bind: hex.bind,
  repaint() { reviews.repaint(); missions.entry() },
})
function chrome() {
  paintChrome()
  missions.paint()
  if (!viewerTab) { radar.paint(); inbox.badge() }
}
const skills = skillEditor(workspace, hex.wait, commandAllowed, () => quick.close())
function redraw() {
  chrome()
  restrict()
}
const run = conversation(workspace, {
  quick, modes, hex, thread, redraw, commandAllowed, syncPanel,
  updateMessages(rows) { messages = rows },
  setDraft(value) {
    draft = value
    if (!value) drafts.delete(id)
  },
})
const commands: Commands = {
  radar: (_, trigger) => radar.open(trigger),
  develop: missions.open,
  showDevelopment: missions.showDevelopment,
  taskPanel: () => { quick.close(); missions.close(); togglePanel() },
  ...run.actions,
  ...skills.actions,
  ...settings.actions,
  ...accountActions(workspace).actions,
  ...memoryActions(workspace).actions,
  ...toolRemoval(workspace),
}

function notice(text: string) {
  clearTimeout(toastTimer)
  const toast = required('#toast')
  const overlay = modal.open ? modal : $('#developPanel:modal')
  ;(overlay ?? document.body).append(toast)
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
function commandAllowed(k: string): boolean {
  return (
    Object.hasOwn(ui.tools, k) &&
    s.config.tools.split(',').includes(k) &&
    k !== 'edit' &&
    (k !== 'organize' || (!!s.project && s.config.tools.split(',').includes('list'))) &&
    (k !== 'mcp' || (me.role === 'admin' && !quick.readOnly() && !ui.unavailable(s, k))) &&
    !(quick.readOnly() && ['write', 'move', 'mkdir', 'organize', 'remember', 'plugin', 'propose'].includes(k)) &&
    (k !== 'propose' || (me.role === 'admin' && s.config.canPropose)) &&
    (me.role === 'admin' || (me.role === 'operator' && !['write', 'move', 'mkdir', 'organize', 'remember', 'plugin'].includes(k)))
  )
}
let pageData: { messages?: Message[]; members?: Members; stats?: Stats; patches?: Patch[] },
  renderId = 0,
  settingsTab = 'model'
async function render(next = page, reset = false, destination?: string, trace?: InboxTrace) {
  if (next === 'inbox' || next === 'brain') {
    if (me.inboxAvailable !== true || me.role === 'viewer' || viewerTab) next = 'history'
  } else if (me.role !== 'admin' && !['chat', 'access', 'stats', 'history'].includes(next)) next = 'history'
  if (next !== page || reset) { quick.close(); missions.close() }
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
  const initialTask = s?.task
  const readPage = (): Promise<[State, typeof pageData]> => Promise.all([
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
  ])
  const currentPage = () => n === renderId && origin === id
  const { state, extra } = await readPage().then(async ([state, extra]) => {
    if (!currentPage() || me.role !== 'admin' || !extra.messages || state.task?.id !== chatId)
      return { state, extra }
    const advanced = () => {
      const loaded = state.task, current = s?.task
      if (!current || current === initialTask || current.id !== chatId || loaded?.runId !== current.runId) return false
      if (loaded.completed < current.completed || loaded.updated < current.updated || reviewBehind(loaded, current)) return true
      // A pair can start and save a reply within one millisecond, before publication.
      if (loaded.completed !== current.completed || loaded.updated !== current.updated || loaded.staged) return false
      return !!current.staged || (!!current.partner && !loaded.partner && loaded.status === 'running')
    }
    // State and messages are independent reads. Recover a missing report
    // once, then catch up once if a poll overtook either message read.
    if (!advanced() && taskMessagesBehind(state.task, extra.messages))
      extra.messages = await api('messages', { id: chatId })
    if (currentPage() && advanced()) {
      state = await api('state')
      if (currentPage() && state.task?.id === chatId && taskMessagesBehind(state.task, extra.messages))
        extra.messages = await api('messages', { id: chatId })
      if (currentPage() && advanced()) throw Error(tr('Background task changed.'))
    }
    return { state, extra }
  }).finally(() => {
    if (n === renderId) {
      view.inert = false
      view.removeAttribute('aria-busy')
    }
  })
  if (!currentPage()) return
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
  if (page === 'inbox' && next !== page) inbox.leave()
  page = next
  keepTaskUsage(state.task, s?.task)
  s = state
  const hash = locationFor(page, id)
  if (!routes.routing && !same && location.hash !== hash) history.pushState(null, '', hash)
  s.extensions = wasExtensions
  pageData = extra
  s.patches = pageData.patches
  paint(same, y, trace)
  if (!same) enterPage()
}

function paint(same: boolean, y: number, trace?: InboxTrace) {
  const extra = pageData
  chrome()
  if (page === 'inbox') inbox.paint()
  else if (page === 'brain') brainPage(workspace, trace)
  else if (page === 'missions' || page === 'computer') desk(workspace, action)
  else if (page === 'chat') {
    const keep = same && $('#feed') && $<HTMLFormElement>('#compose')
    if (keep) dismissMcpMatches()
    else {
      required('#view').innerHTML = chat()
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
            : ui.page(s, page, quick.readOnly())
    styleChoices(required('#view'))
    required('#view .scroll').scrollTop = y
    if (page === 'settings' && !s.extensions) settings.connectionStatus()
  }
  restrict()
}
async function action(a: string, k = '', btn?: HTMLButtonElement) {
  if (btn && quick.click(a, k, btn)) {
    if (a === 'setMode') {
      if (quick.readOnly()) missions.close()
      missions.entry()
    }
    return
  }
  if (a === 'copyLink') {
    await navigator.clipboard.writeText(new URL(k, location.href).href)
    return notice(tr('Link copied'))
  }
  if (me.role === 'admin' && Object.hasOwn(modes.actions, a)) {
    quick.close()
    return modes.actions[a](k)
  }
  if (Object.hasOwn(commands, a)) return commands[a](k, btn)
  if (btn?.form && (a === 'tryTool' || a === 'replayTool')) return reviews.trial(btn, a === 'replayTool')
  if (a === 'cancelTool' && me.role === 'admin') return reviews.decide($<HTMLFormElement>('#toolPlan'), 'cancel')
  if (a === 'cancelPlan' && me.role === 'admin') return reviews.decide($<HTMLFormElement>('#chatPlan'), 'cancel')
  if (btn && Object.hasOwn(hex.actions, a) && me.role === 'admin') return hex.actions[a](k, btn)
  if (a === 'backChat') return render('chat')
  if (a === 'picker') {
    if (page === 'chat' && $<HTMLButtonElement>('.provider')) {
      modal.close()
      return quick.click('quickModel', '', required<HTMLButtonElement>('.provider'))
    }
    return settings.openPicker()
  }
  if (a === 'settingsTab') {
    if (k === settingsTab) return
    settingsTab = k
    return render('settings', true)
  }
  if (btn && (a === 'approve' || a === 'deny')) return decide(a, k, btn)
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
  if (a === 'new' || a === 'open') {
    if (run.pending) throw Error(tr('Finish the current task first'))
    const next = k || crypto.randomUUID()
    await render('chat', true, next)
    if (innerWidth > 800) return $<HTMLTextAreaElement>('#compose textarea')?.focus({ preventScroll: true })
    return
  }
  if (['unschedule', 'deleteChat', 'rollback'].includes(a)) {
    if (
      !confirm(a === 'rollback' ? tr('Return to previous instruction?') : tr('Delete selected entry?'))
    )
      return
    await api(a, k ? { id: k } : {})
    if (a === 'deleteChat') {
      drafts.delete(k)
      missions.forget(k)
      if (k === id) {
        missions.close()
        id = crypto.randomUUID()
        quick.reset()
        draft = ''
      }
    }
    return render()
  }
  return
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
  if (op === 'compose') return run.send(data.input)
  if (op === 'deleteSkill' || op === 'saveSkill') return skills.submit(f, op, data)
  if (op === 'memory') data.base = s.memoryRevision
  if (op === 'saveNote') {
    await api(op, data)
    modal.close()
    return notice(tr('Saved'))
  }
  if (op === 'chatPlan' || op === 'toolPlan') return reviews.decide(f, 'save', data)
  if (op === 'recall') {
    required('#results').textContent = (await api(op, data)) || tr('Nothing matched')
    return
  }
  if (op === 'limits') return settings.saveSteps()
  if (op === 'answer') {
    await api(op, data)
    modal.close()
    return
  }
  if (op === 'generate') {
    const text = await run.long(() => api('generate', data))
    if (typeof text !== 'string') return settings.showPatch(text)
    return skills.create(text)
  }
  if (f.matches('.hex-request,.hex-panel')) return hex.submit(f, data)
  await api(op, data)
  await render()
  notice(tr('Saved'))
}

// Repaint from memory. Don't resend chat requests or reset one-shot permissions.
function redrawLanguage() {
  quick.close()
  missions.close()
  const view = required('#view')
  const y = view.querySelector('.scroll')?.scrollTop || 0
  // The editor is inserted after rendering. Exclude its fields and details
  // from the positional snapshot so its title cannot replace a chat draft.
  const restoreEditor = holdEditor()
  const fields = 'textarea:not(#inbox textarea), input:not([type=checkbox]), select'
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
  restoreEditor?.()
  const scroll = view.querySelector('.scroll')
  if (scroll) scroll.scrollTop = y
  enterPage()
}

async function init() {
  const session = await api('me')
  missions.session(session.authenticated ? session : undefined)
  if (!session.authenticated) {
    setup = session.setup
    document.body.classList.add('locked')
    required('#view').innerHTML = access.login(setup)
    return
  }
  me = session
  if (me.role === 'admin' && !viewerTab) await api('autoLocal').catch(() => {})
  await routes.follow()
  document.body.classList.remove('locked')
  if (!viewerTab) { radar.start(); inbox.start() }
}

const routes = navigation(workspace, action, hex.editJob, missions)
const viewerTab = bindHexViewer(workspace)
listen(workspace, { action, form, commandAllowed, mcpMatches: run.mcpMatches })
const decide = watch(workspace, redraw)
setupLanguages(redrawLanguage, notice)
  .then(init)
  .catch((e) => {
    required('#view').innerHTML =
      `<div class="empty"><p>${h(errorMessage(e))}</p>${button('refresh', 'history', tr('Retry'))}</div>`
  })
