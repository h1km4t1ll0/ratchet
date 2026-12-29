import type { Workspace } from './workspace.js'
import type { BackgroundTask } from '../types.js'
import { h } from '../controls.js'
import { find, required } from '../dom.js'
import { icon } from '../art.js'
import { tr, locale } from '../i18n.js'
import { phaseCounters, phaseRole, phaseTitles, shortGoal, taskDependencies, usageTotals, validTaskStatus } from '../chat/mission.js'
import { savedPhase, taskReports, workingPartner } from '../chat/tasks.js'
import { autoResumeStatus, observationTime, reviewPanel, taskLabel } from '../chat/task-review.js'

function phaseList(task: BackgroundTask, linked: Set<number>, mission: boolean, offline: boolean) {
  const titles = phaseTitles(task)
  const graph = taskDependencies(task.dependencies, task.phases)
  const usage = phaseCounters(task)
  const staged = savedPhase(task), partner = workingPartner(task)
  const working = task.status === 'running' && !offline && !observationTime(task) &&
    !task.waitingForWorkspace && !task.waitingForCodex
  return Array.from({ length: task.phases }, (_, index) => {
    const n = index + 1
    const saved = n <= task.completed
    const active = working && (n === task.completed + 1 || n === partner) && staged !== n
    const state = saved ? 'saved' : staged === n ? 'staged' : active ? 'active' : 'queued'
    const badge = saved ? '' : staged === n ? tr('Report saved, waiting to publish')
      : active ? tr('Working') : task.status === 'running' && !offline ? tr('Queued') : ''
    const label = titles?.[index] || tr('Phase') + ' ' + n
    const inputs = graph?.[index]
    const counters = usage?.[index]
    const count = counters?.meteredCalls ? counters.reportedTokens.toLocaleString(locale) : ''
    const coverage = counters && counters.meteredCalls < counters.callsUsed
      ? ' (' + counters.meteredCalls + '/' + counters.callsUsed + ')' : ''
    const linkedReport = linked.has(n)
    const result = linkedReport && task.status === 'completed' && n === task.phases
    const tag = linkedReport ? 'button' : 'div'
    const open = linkedReport ? `type="button" data-jump="${n}"` : ''
    return `<li><${tag} class="panel-step" data-state="${state}" ${open}>
      <span class="step-index">${saved ? icon('check', 15) + `<span class="step-saved">${tr('Saved')}</span>` : n}</span>
      <span class="step-info">
        <bdi>${h(label)}</bdi>
        ${mission ? phaseRole(n) : ''}
        ${badge || inputs?.length ? `<span class="step-meta">${badge ? `<span>${badge}</span>` : ''}
          ${inputs?.length ? `<span>← ${tr('Reports')} ${inputs.join(', ')}</span>` : ''}</span>` : ''}
        ${counters?.callsUsed ? `<span class="step-meta">${tr('Attempts')} · ${counters.callsUsed}
          ${count ? ' · ' + tr('Reported tokens') + ' · ' + h(count + coverage) : ''}</span>` : ''}
        ${result ? `<strong>${tr('View result')}</strong>` : ''}
      </span>
      ${linkedReport ? icon('right', 16) : ''}
    </${tag}></li>`
  }).join('')
}

// Only surface an edit the chat has already authenticated and parsed.
// The model's original JSON is never treated as proof or executable markup.
function changeLinks() {
  const edits = document.querySelectorAll('#feed [data-task-report="4"] .mission-patch .mission-edit > summary')
  if (!edits.length) return ''
  return `<section class="panel-changes"><h3>${tr('Draft')} · Rattle</h3>${[...edits].map((el, i) =>
    `<button type="button" data-edit="${i}">${icon('edit', 15)}<bdi>${h(el.textContent)}</bdi>${icon('right', 16)}</button>`
  ).join('')}</section>`
}

function contents(task: BackgroundTask, card: HTMLElement, linked: Set<number>) {
  const mission = !!card.querySelector('.mission-input')
  const offline = card.querySelector('.task-offline')?.textContent
  const totals = usageTotals(task, true)
  const goal = card.querySelector('.task-goal')?.textContent?.trim() || task.prompt.trim()
  const partial = task.meteredCalls && task.callsUsed && task.meteredCalls < task.callsUsed
  return `<div class="panel-summary" data-status="${h(task.status)}">
    <strong>${h(shortGoal(goal))}</strong>
    <div class="panel-current">
      <b>${taskLabel(task, workingPartner(task))}</b>
      <span>${task.completed} / ${task.phases}</span>
    </div>
    <progress max="${task.phases}" value="${task.completed}" aria-label="${h(tr('Phases completed'))}"></progress>
    ${task.phases > task.completed ? `<div class="panel-remaining">${tr('Remaining phases')} · ${task.phases - task.completed}</div>` : ''}
    ${autoResumeStatus(task)}
    <div class="panel-warning">${h(offline)}</div>
    ${totals ? `<div class="panel-usage">${totals}</div>` : ''}
    ${partial ? `<small>${tr('Fractions show how many attempts reported tokens.')}</small>` : ''}
  </div>
  <section><h3>${tr('Phases')}</h3>
    <ol>${phaseList(task, linked, mission, !!offline)}</ol>
  </section>
  ${mission && linked.has(4) ? changeLinks() : ''}
  ${reviewPanel(task)}`
}

export function taskPanel(app: Workspace) {
  const narrow = matchMedia('(max-width: 1099px)')
  const trigger = () => find<HTMLButtonElement>('#top [data-act=taskPanel]')
  const current = () => {
    const task = app.state?.task
    const card = find('#feed .task-card')
    if (app.page !== 'chat' || !app.user?.authenticated || app.user.role !== 'admin' || !task ||
        task.id !== app.chatId || !validTaskStatus(task) || !card || card.dataset.run !== task.runId) return
    return { task, card }
  }
  let panel: HTMLDialogElement | undefined
  let owner: Workspace['user'] | undefined

  function close(restore = true) {
    if (!panel) return
    panel.close()
    panel.remove()
    panel = owner = undefined
    trigger()?.setAttribute('aria-expanded', 'false')
    if (restore) trigger()?.focus({ preventScroll: true })
  }

  function position() {
    if (!panel || (panel.open && panel.matches(':modal') === narrow.matches)) return
    const target = panel.querySelector<HTMLElement>(':focus')
    const scroll = panel.scrollTop
    if (panel.open) panel.close()
    if (narrow.matches) panel.showModal()
    else panel.show()
    target?.focus({ preventScroll: true })
    panel.scrollTop = scroll
  }
  narrow.addEventListener('change', position)

  function syncPanel() {
    const source = current()
    if (!source || owner !== app.user || panel?.dataset.run !== source.task.runId ||
        panel.dataset.chat !== app.chatId || !panel.isConnected) close(false)
    if (!source) return trigger()?.remove()
    const { task, card } = source
    if (!trigger()) required('#top .online').insertAdjacentHTML('beforebegin',
      `<button type="button" data-act="taskPanel" aria-controls="taskPanel" aria-expanded="false">
        ${icon('route', 17)}<span></span><b></b>
      </button>`)
    const toggle = trigger()!
    toggle.setAttribute('aria-expanded', String(!!panel))
    toggle.title = toggle.ariaLabel = tr('Task details')
    required('span', toggle).textContent = tr('Task details')
    required('b', toggle).textContent = task.completed + '/' + task.phases
    if (!panel) return
    const linked = new Set(taskReports(task, app.messages).values())
    const body = required('.panel-body', panel)
    const next = document.createElement('template')
    next.innerHTML = contents(task, card, linked)
    const title = required('h2', panel)
    title.textContent = tr('Task details')
    required('[data-close]', panel).ariaLabel = tr('Close')
    required('[data-card]', panel).textContent = tr('Background task')
    if (body.innerHTML === next.innerHTML) return
    const focused = body.querySelector<HTMLElement>('button:focus')
    const top = focused?.getBoundingClientRect().top
    const scroll = panel.scrollTop
    body.replaceChildren(next.content)
    panel.scrollTop = scroll
    if (focused && top != null) {
      const match = Array.from(body.querySelectorAll('button')).find(el =>
        el.dataset.jump === focused.dataset.jump && el.dataset.edit === focused.dataset.edit)
      const target = match || required<HTMLButtonElement>('[data-close]', panel)
      target.focus({ preventScroll: true })
      if (match) panel.scrollTop += match.getBoundingClientRect().top - top
    }
  }

  function jump(button: HTMLButtonElement) {
    const source = current()
    if (!source || !panel?.contains(button) || !button.isConnected || owner !== app.user ||
        panel.dataset.run !== source.task.runId || panel.dataset.chat !== app.chatId || panel.closest('[inert]')) return
    let target: HTMLElement | null = source.card
    if (!button.hasAttribute('data-card')) {
      const phase = button.dataset.edit ? 4 : Number(button.dataset.jump)
      if (![...taskReports(source.task, app.messages).values()].includes(phase)) return
      target = find(`#feed .msg[data-task-report="${phase}"]`)
      if (button.dataset.edit) {
        const edit = target?.querySelectorAll<HTMLDetailsElement>('.mission-patch .mission-edit')[Number(button.dataset.edit)]
        if (!edit) return
        edit.open = true
        target = required<HTMLElement>('summary', edit)
      }
    }
    if (!target) return
    if (panel.matches(':modal') || target === source.card) close(false)
    target.focus({ preventScroll: true })
    target.scrollIntoView({ block: 'start' })
  }

  function togglePanel() {
    if (panel) return close()
    const source = current()
    if (!source || source.card.closest('[inert]') || app.modal.open) return
    owner = app.user
    panel = document.createElement('dialog')
    panel.id = 'taskPanel'
    panel.dataset.run = source.task.runId
    panel.dataset.chat = app.chatId
    panel.setAttribute('aria-labelledby', 'panelHeading')
    panel.innerHTML = `<div class="panel-top">${icon('route', 19)}<h2 id="panelHeading"></h2>
      <button type="button" data-close>${icon('close', 18)}</button></div>
      <div class="panel-body"></div><button type="button" data-card></button>`
    panel.oncancel = event => { event.preventDefault(); close() }
    panel.onkeydown = event => {
      if (event.key === 'Escape' && !event.isComposing) { event.preventDefault(); close() }
    }
    panel.onclick = event => {
      if (!(event.target instanceof Element)) return
      const button = event.target.closest('button')
      if (button?.hasAttribute('data-close')) close()
      else if (button) jump(button)
      else if (event.target === panel && panel.matches(':modal')) {
        const bounds = panel.getBoundingClientRect()
        if (event.clientX < bounds.left || event.clientX > bounds.right ||
            event.clientY < bounds.top || event.clientY > bounds.bottom) close()
      }
    }
    required('#view').append(panel)
    syncPanel()
    position()
  }
  return { togglePanel, syncPanel, closeTaskPanel: () => close(false) }
}
