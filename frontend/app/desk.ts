import { icon } from '../art.js'
import { h } from '../controls.js'
import { errorMessage, required } from '../dom.js'
import { tr } from '../i18n.js'
import type { BackgroundTask, State } from '../types.js'
import { mcpServers, mcpSetupHint } from '../ui.js'
import { missionGoal, shortGoal, validTaskStatus } from '../chat/mission.js'
import { reviewBehind, sameReview } from '../chat/task-review.js'
import { taskActive } from '../chat/tasks.js'
import { parseCatalog } from '../chat/mcp.js'
import { deskBudget } from './desk-budget.js'
import { deskHistory, type OpenTarget } from './desk-history.js'
import { deskPhases } from './desk-phases.js'
import { confirmedReport } from './desk-receipts.js'
import { deskStatus, hasTaskChat } from './desk-status.js'
import type { Workspace, Action } from './workspace.js'

function launch(computer = false) {
  return `<button type="button" class="primary" data-launch="${computer ? 'computer' : 'backgroundTask'}">
    ${icon(computer ? 'monitor' : 'plus', 17)}${h(computer ? tr('Choose a device') : tr('Start a mission'))}</button>`
}

function timeline(task: BackgroundTask) {
  const { tone, label, next, updated } = deskStatus(task)
  const budget = deskBudget(task)
  const error = task.error ? tr(task.error) : ''
  const review = task.reviewState && ['requested', 'checking', 'repairing', 'approved', 'rejected'].includes(task.reviewState)
  const report = task.status === 'completed' ? tr('View result') : tr('Last report')
  return `<section class="desk-run" data-tone="${tone}" data-run="${h(task.runId)}">
    <div class="desk-status">
      <strong role="status"><span class="desk-label">${label}</span>
        <span class="desk-outage">${h(tr('Task updates unavailable. Retrying…'))}</span></strong>
      <span class="desk-updated">${updated}</span>
    </div>
    <h2><bdi>${h(shortGoal(missionGoal(task) || task.prompt.trim()))}</bdi></h2>
    <div class="desk-advice">
      ${next ? `<p>${h(next)}</p>` : ''}
      ${error && error !== next ? `<p class="danger"><bdi>${h(error)}</bdi></p>` : ''}
    </div>
    <div class="desk-actions">${hasTaskChat(task) ? `
      <a class="deep-link" data-desk-target="run" href="#/chats/${h(task.id)}">${icon('chat', 17)}${h(tr('Open chat'))}</a>
      ${task.completed ? `<button type="button" data-desk-target="report">${icon('log', 16)}${h(report)}</button>` : ''}
      ${review ? `<button type="button" data-desk-target="review">${icon('shield', 16)}${h(tr('Review details'))}</button>` : ''}
    ` : ''}</div>
    <div class="desk-progress" role="status"><span>${h(tr('Phases completed'))}</span><b>${task.completed} / ${task.phases}</b></div>
    <progress max="${task.phases}" value="${task.completed}" aria-label="${h(tr('Phases completed'))}"></progress>
    <div class="desk-ledger">${deskPhases(task)}${budget}</div>
    ${taskActive(task) ? '' : `<div class="desk-restart">${launch()}</div>`}
  </section>`
}

function missions(task: State['task']) {
  if (!validTaskStatus(task ?? null)) return `<p role="status">${h(tr('Task updates unavailable. Retrying…'))}</p>`
  if (task) return timeline(task)
  return `<div class="desk-empty"><span class="hex" aria-hidden="true" data-pose="found"></span>
    <h2>${h(tr('No active mission'))}</h2><p>${h(tr('Plan a task, assign work and review progress in chat.'))}</p>
    ${launch()}</div>`
}

// Keep the progress element, interactive controls and history filters in
// place during polling. An update above a focused row must not move it.
function paintCheckpoint(root: HTMLElement, area: HTMLElement, html: string) {
  const focused = root.querySelector<HTMLElement>(':focus')
  const anchor = focused ?? root.querySelector<HTMLElement>('.desk-history')
  const top = anchor?.getBoundingClientRect().top
  const scroll = root.scrollTop
  const draft = document.createElement('template')
  draft.innerHTML = html
  const old = area.querySelector<HTMLElement>('.desk-run')
  const next = draft.content.querySelector<HTMLElement>('.desk-run')
  if (old && next && old.dataset.run === next.dataset.run) {
    old.dataset.tone = next.dataset.tone
    const children = [...next.children]
    for (const [i, child] of children.entries()) {
      const current = old.children[i]
      if (!current) old.append(child)
      else if (current.isEqualNode(child)) continue
      else if (current.matches('.desk-status')) {
        // Leave the live region mounted, including on timestamp-only updates.
        for (const selector of ['.desk-label', '.desk-updated']) {
          const prior = required(selector, current), incoming = required(selector, child)
          if (!prior.isEqualNode(incoming)) prior.replaceWith(incoming)
        }
      } else if (current.matches('.desk-progress')) {
        required('b', current).textContent = required('b', child).textContent
      } else if (current instanceof HTMLProgressElement && child instanceof HTMLProgressElement) {
        current.max = child.max
        current.value = child.value
      } else current.replaceWith(child)
    }
    while (old.children.length > children.length) old.lastElementChild!.remove()
    if (focused && !focused.isConnected && focused.dataset.deskTarget) {
      const replacement = [...old.querySelectorAll<HTMLElement>('[data-desk-target]')]
        .find(item => item.dataset.deskTarget === focused.dataset.deskTarget)
      replacement?.focus({ preventScroll: true })
    }
  } else area.replaceChildren(draft.content)
  const target = focused ? root.querySelector<HTMLElement>(':focus') : anchor
  if (target?.isConnected && top != null && (focused || top <= root.getBoundingClientRect().top))
    root.scrollTop += target.getBoundingClientRect().top - top
  else root.scrollTop = scroll
}

function supervise(app: Workspace, root: HTMLElement, content: HTMLElement, current: () => boolean) {
  const { state, user } = app
  const area = document.createElement('div')
  area.className = 'desk-current'
  content.append(area)
  let previous = ''
  let shown: State['task']
  const update = () => {
    if (!current()) return
    const task = state.task
    if (shown && task && shown.id === task.id && shown.runId === task.runId &&
        (task.updated < shown.updated || task.completed < shown.completed || reviewBehind(task, shown))) return
    const html = missions(task)
    if (previous !== html) paintCheckpoint(root, area, previous = html)
    // The poller may update the same object in place between clicks.
    shown = task && validTaskStatus(task) ? { ...task } : null
  }
  update()
  root.addEventListener('checkpoint', update)

  let navigation = 0
  const open: OpenTarget = async (id, resolve, missing) => {
    if (!current() || root.closest('[inert]')) return
    if (app.pending) return app.notice(tr('Finish the current task first'))
    const request = ++navigation
    try {
      await app.render('chat', true, id)
      if (request !== navigation || app.user !== user || user.role !== 'admin' || app.pending ||
          app.page !== 'chat' || app.chatId !== id || location.hash !== '#/chats/' + id) return
      const target = resolve()
      if (!target) return app.notice(missing)
      target.tabIndex = -1
      target.focus({ preventScroll: true })
      target.scrollIntoView({ block: 'start' })
    } catch (e) {
      if (current() && request === navigation) app.notice(errorMessage(e))
    }
  }
  area.onclick = event => {
    const link = (event.target as Element).closest<HTMLElement>('[data-desk-target]')
    if (!link || !area.contains(link) || (link instanceof HTMLAnchorElement &&
        (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey))) return
    event.preventDefault()
    const task = shown
    if (!task || !current() || task.id !== state.task?.id || task.runId !== state.task.runId) return
    const target = link.dataset.deskTarget
    void open(task.id, () => {
      const fresh = app.state.task
      const card = document.querySelector<HTMLElement>('#feed .task-card')
      if (!fresh || !validTaskStatus(fresh) || !hasTaskChat(fresh) || fresh.id !== task.id || fresh.runId !== task.runId ||
          fresh.phases !== task.phases || fresh.prompt !== task.prompt || fresh.completed < task.completed ||
          card?.dataset.run !== task.runId) return null
      if (target === 'review') return sameReview(fresh, task) ? card.querySelector<HTMLElement>('.task-review') : null
      if (target !== 'report') return card
      if (!confirmedReport(fresh, app.messages, task.completed)) return null
      return document.querySelector<HTMLElement>(`#feed .msg[data-task-report="${task.completed}"]`)
    }, target === 'report' ? tr('Report no longer available in this chat.') : tr('Background task changed.'))
  }
  deskHistory(app, content, current, open)
}

function devices(s: State) {
  const aliases = mcpServers(s)
  const enabled = s.config.tools.split(',').includes('mcp') && aliases.length
  return `<section class="desk-device"><span class="desk-symbol">${icon('monitor', 30)}</span>
    <p>${h(tr('Connect a browser or desktop from chat. You approve each action.'))}</p>${launch(true)}</section>
    <section class="desk-servers"><div><h2>${h(tr('MCP servers'))}</h2>
      <a class="deep-link" href="#/tools/mcp">${h(tr('Manage servers'))}${icon('right', 15)}</a></div>
    <p>${h(enabled ? tr('See which tools each connected server offers.') : mcpSetupHint())}</p>
    ${enabled ? aliases.map(alias => `<section>
      <div><bdi>${h(alias)}</bdi><button type="button" class="secondary" data-catalog="${h(alias)}">
      ${icon('skill', 16)}${h(tr('Load catalog'))}</button></div><article aria-live="polite"></article>
    </section>`).join('') : ''}</section>`
}

function catalog(text: string) {
  const tools = parseCatalog(text)
  if (!tools) return h(tr('The MCP bridge did not complete the request.'))
  return tools.map(tool => `<details><summary><bdi>${h(tool.name)}</bdi></summary>
    <p><bdi>${h(tool.description)}</bdi></p>
    ${tool.inputSchema.required?.map(field => `<code>${h(field)}</code>`).join(' ') || ''}</details>`).join('') ||
    h(tr('No tools available'))
}

export function desk(app: Workspace, action: Action) {
  const { page, state, user, chatId } = app
  const computer = page === 'computer'
  const title = computer ? tr('Computer') : tr('Missions')
  required('#view').innerHTML = `<div id="desk" class="scroll"><div class="desk-shell">
    <h1>${h(title)}</h1>
    <div class="desk-content"></div></div></div>`
  const root = required('#desk')
  const content = required('.desk-content', root)
  const current = () => root.isConnected && app.state === state && app.page === page && app.user === user && user.role === 'admin'
  if (current()) {
    if (computer) content.innerHTML = devices(state)
    else supervise(app, root, content, current)
  }
  root.onclick = async event => {
    const button = (event.target as Element).closest<HTMLButtonElement>('[data-launch],[data-catalog]')
    if (!button || button.disabled || !current()) return
    const alias = button.dataset.catalog
    button.disabled = true
    try {
      if (alias && computer && mcpServers(state).includes(alias) && state.config.tools.split(',').includes('mcp')) {
        const reply = await app.api('mcpCatalog', { id: alias })
        if (current()) required('article', button.parentElement!.parentElement!).innerHTML = catalog(reply)
      } else if (button.dataset.launch && app.chatId === chatId) {
        if (app.pending) return app.notice(tr('Finish the current task first'))
        await app.render('chat')
        if (app.user === user && app.page === 'chat' && app.chatId === chatId && !app.pending) {
          await action(computer ? 'computer' : 'backgroundTask')
        }
      }
    } catch (e) {
      if (app.user === user && (current() || (button.dataset.launch && app.page === 'chat'))) app.notice(errorMessage(e))
    } finally { button.disabled = false }
  }
}
