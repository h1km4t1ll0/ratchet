import { h } from '../controls.js'
import { tr } from '../i18n.js'
import type { BackgroundTask } from '../types.js'
import { phaseTitles, reportButton, taskDependencies } from './mission.js'
import { savedPhase, workingPartner } from './task-state.js'

function phaseFocus(task: BackgroundTask, offline: boolean) {
  const next = task.completed + 1
  const staged = savedPhase(task)
  const partner = staged ? 0 : workingPartner(task)
  const waiting = task.waitingForPhase === 1 || task.waitingForProvider === 1 ||
    task.waitingForWorkspace === 1 || task.waitingForCodex === 1

  function badge(phase: number) {
    if (phase === staged) return ['task-staged', tr('Report saved, waiting to publish')]
    if (task.status !== 'running' || (phase !== next && phase !== partner)) return
    if (offline) return ['task-unconfirmed', tr('Not confirmed')]
    if (waiting) return ['task-waiting', tr('Pending')]
    return partner ? [phase === partner ? 'task-partner' : 'task-working', tr('Working')] : undefined
  }

  return (phase: number) => {
    const current = task.status === 'running' && !waiting && !offline && phase === next && phase !== staged
    const state = badge(phase)
    const mark = state ? `<strong class="${state[0]}"> · ${h(state[1])}</strong>` : ''
    return { current, mark }
  }
}

// Titles describe the plan. Only the checkpoint and loaded replies identify a published report.
export function taskOutline(task: BackgroundTask, reports: ReadonlyMap<number, number>, offline = false) {
  const outline = phaseTitles(task)
  if (!outline) return ''
  const { completed, phases } = task
  const graph = taskDependencies(task.dependencies, phases)
  const available = new Set(reports.values())
  const linked = (phase: number) => phase <= completed && available.has(phase)
  const focus = phaseFocus(task, offline)
  const next = completed < phases ? `<bdi> · ${completed + 1} · ${h(outline[completed])}</bdi>` : ''
  const steps = outline.map((title, index) => {
    const phase = index + 1
    const { current, mark } = focus(phase)
    const attrs = phase <= completed ? ' class="task-done"' : current ? ' aria-current="step"' : ''
    // In a dependency graph distinguish the row's own report from its inputs.
    const name = graph && linked(phase)
      ? `<button type="button" class="task-phase-jump" data-act="taskReport" data-id="${phase}"
          aria-label="${h(tr('Reports') + ' · ' + phase + ' / ' + phases + ' · ' + title)}">${h(title)}</button>`
      : h(title)
    const sources = graph?.[index].map(input => linked(input)
      ? reportButton(input, phases, outline[input - 1])
      : `<span title="${h(outline[input - 1])}">${input}</span>`)
    const inputs = sources?.length
      ? `<div class="task-dependencies" role="group" aria-label="${h(tr('Input'))} · ${h(tr('Reports'))}">← ${h(tr('Reports'))} ${sources.join(' ')}</div>` : ''
    return `<li${attrs}><span dir="auto">${name}</span>${mark}${inputs}</li>`
  })
  return `<details class="task-outline"><summary>${h(tr('Phases'))}${next}</summary><ol>${steps.join('')}</ol></details>`
}

// A wait or lost poll can change without a new checkpoint. Leave the disclosure and links in place.
export function refreshTaskOutline(card: HTMLElement, task: BackgroundTask, offline = false) {
  if (card.dataset.run !== task.runId) return
  const rows = card.querySelectorAll<HTMLElement>('.task-outline > ol > li')
  if (rows.length !== task.phases) return
  const focus = phaseFocus(task, offline)
  const active = card.querySelector('.task-outline button:focus')
  const top = active?.getBoundingClientRect().top
  rows.forEach((row, index) => {
    if (index < task.completed) return
    const { current, mark } = focus(index + 1)
    if (current) row.setAttribute('aria-current', 'step')
    else row.removeAttribute('aria-current')
    row.querySelector(':scope > strong')?.remove()
    if (mark) row.querySelector(':scope > span')?.insertAdjacentHTML('afterend', mark)
  })
  const feed = card.closest('#feed')
  if (feed && active && top != null) feed.scrollTop += active.getBoundingClientRect().top - top
}
