import { icon } from '../art.js'
import { h } from '../controls.js'
import { tr } from '../i18n.js'
import type { BackgroundTask } from '../types.js'
import { phaseCounters, phaseTitles } from '../chat/mission.js'
import { savedPhase, workingPartner } from '../chat/tasks.js'
import { validDeskBudget } from './desk-budget.js'

export function deskPhases(task: BackgroundTask) {
  const titles = phaseTitles(task)
  const counters = validDeskBudget(task) ? phaseCounters(task) : undefined
  const staged = savedPhase(task)
  // The parallel worker releases its slot when its report is staged.
  const partner = staged ? 0 : workingPartner(task)
  const waiting = task.waitingForPhase === 1 || task.waitingForProvider === 1 ||
    task.waitingForWorkspace === 1 || task.waitingForCodex === 1
  const next = task.completed + 1
  const rows = Array.from({ length: task.phases }, (_, i) => {
    const n = i + 1
    const active = task.status === 'running' && (n === next || n === partner)
    const state = n <= task.completed ? 'done' : n === staged ? 'staged'
      : active ? waiting ? 'waiting' : 'current' : ''
    const label = state === 'staged' ? tr('Report saved, waiting to publish')
      : state === 'current' ? tr('Working') : state === 'waiting' ? tr('Pending') : ''
    const calls = counters?.[i].callsUsed
    const detail = [label, calls ? tr('Attempts') + ' ' + calls : ''].filter(Boolean).join(' · ')
    const marker = state === 'done' ? `<span role="img" aria-label="${h(tr('Done'))}">${icon('check', 15)}</span>`
      : `<span>${n}</span>`
    const current = state === 'current' && n === next ? ' aria-current="step"' : ''
    return `<li class="${state}"${current}>${marker}<div><bdi>${h(titles?.[i] || tr('Phase') + ' ' + n)}</bdi>${
      detail ? ` <small>${h(detail)}</small>` : ''}</div></li>`
  })
  return `<ol class="desk-plan" aria-label="${h(tr('Phases'))}">${rows.join('')}</ol>`
}
