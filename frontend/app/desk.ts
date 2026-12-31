import { icon } from '../art.js'
import { h, ib } from '../controls.js'
import { errorMessage, required } from '../dom.js'
import { tr } from '../i18n.js'
import type { BackgroundTask, State } from '../types.js'
import { mcpServers, mcpSetupHint } from '../ui.js'
import { missionGoal, phaseTitles, shortGoal, usageTotals, validTaskStatus } from '../chat/mission.js'
import { taskLabel } from '../chat/task-review.js'
import { taskActive, workingPartner, savedPhase } from '../chat/tasks.js'
import { parseCatalog } from '../chat/mcp.js'
import type { Workspace, Action } from './workspace.js'

function launch(computer = false) {
  return `<button type="button" class="primary" data-launch="${computer ? 'computer' : 'backgroundTask'}">
    ${icon(computer ? 'monitor' : 'plus', 17)}${h(computer ? tr('Choose a device') : tr('Start a mission'))}</button>`
}

function timeline(task: BackgroundTask) {
  const titles = phaseTitles(task)
  const partner = workingPartner(task)
  const staged = savedPhase(task)
  const phases = Array.from({ length: task.phases }, (_, i) => {
    const n = i + 1
    const done = n <= task.completed || n === staged
    const active = !done && task.status === 'running' && (n === task.completed + 1 || n === partner)
    return `<li class="${done ? 'done' : active ? 'current' : ''}" ${active ? 'aria-current="step"' : ''}>
      <span>${done ? icon('check', 15) : n}</span><bdi>${h(titles?.[i] || tr('Phase') + ' ' + n)}</bdi></li>`
  })
  return `<section class="desk-run"><div class="desk-status">
      <strong>${taskLabel(task, partner)}</strong>
      <span>${h(tr('Phases completed'))} · ${task.completed} / ${task.phases}</span></div>
    <h2><bdi>${h(shortGoal(missionGoal(task) || task.prompt))}</bdi></h2>
    <progress max="${task.phases}" value="${task.completed}" aria-label="${h(tr('Phases completed'))}"></progress>
    <div class="desk-ledger"><ol class="desk-plan">${phases.join('')}</ol>
    <div class="desk-counts">${usageTotals(task, true)}</div></div>
    <a class="deep-link" href="#/chats/${h(task.id)}">${icon('chat', 17)}${h(tr('Open chat'))}${icon('right', 15)}</a>
  </section>`
}

function missions(task: State['task']) {
  if (!validTaskStatus(task ?? null)) return `<p>${h(tr('Task updates unavailable. Retrying…'))}</p>`
  if (task) return timeline(task) + (taskActive(task) ? '' : launch())
  return `<div class="desk-empty"><span class="hex" aria-hidden="true" data-pose="found"></span>
    <h2>${h(tr('No active mission'))}</h2><p>${h(tr('Plan a task, assign work and review progress in chat.'))}</p>
    ${launch()}</div>`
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
  return tools.map(tool => `<details><summary>${icon('down', 15)}<bdi>${h(tool.name)}</bdi></summary>
    <p><bdi>${h(tool.description)}</bdi></p>
    ${tool.inputSchema.required?.map(field => `<code>${h(field)}</code>`).join(' ') || ''}</details>`).join('') ||
    h(tr('No tools available'))
}

export function desk(app: Workspace, action: Action) {
  const { page, state, user, chatId } = app
  const computer = page === 'computer'
  const title = computer ? tr('Computer') : tr('Missions')
  required('#view').innerHTML = `<div id="desk" class="scroll"><div class="desk-shell">
    <header><h1>${h(title)}</h1>${ib('refresh', 'refresh', tr('Refresh'))}</header>
    <div class="desk-content"></div></div></div>`
  const root = required('#desk')
  const content = required('.desk-content', root)
  const current = () => root.isConnected && app.state === state && app.page === page && app.user === user && user.role === 'admin'
  let previous = ''
  const update = () => {
    if (!current()) return
    const next = computer ? devices(state) : missions(state.task)
    if (previous !== next) content.innerHTML = previous = next
  }
  update()
  if (!computer) root.addEventListener('checkpoint', update)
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
