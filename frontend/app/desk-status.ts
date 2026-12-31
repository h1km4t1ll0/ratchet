import type { BackgroundTask } from '../types.js'
import { h } from '../controls.js'
import { locale, tr } from '../i18n.js'
import { savedPhase, workingPartner } from '../chat/tasks.js'
import { legacyFeedback, observationTime, remainingAttempts, taskLabel } from '../chat/task-review.js'
import { validDeskBudget } from './desk-budget.js'

type Tone = 'active' | 'waiting' | 'blocked' | 'paused' | 'done'

export const hasTaskChat = (task: BackgroundTask) => task.error !== 'Task chat no longer exists.'

function lastUpdate(updated: number) {
  const value = new Date(updated)
  if (updated <= 0 || !Number.isFinite(value.getTime())) return ''
  const local = value.toLocaleString(locale, {
    day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit',
  })
  return h(tr('Task updated')) + ' · <time datetime="' + value.toISOString() + '">' + h(local) + '</time>'
}

function currentStep(task: BackgroundTask) {
  switch (task.reviewState) {
    case 'checking': return task.repairs === 1 ? tr('Model review · Second check') : tr('Model review')
    case 'repairing': return tr('Model review · Correction')
    case 'approved': return task.repairs === 1 ? tr('Model approved the correction') : tr('Model approved the answer')
  }
  const staged = savedPhase(task)
  if (staged) return tr('Phase') + ' ' + staged + ' · ' + tr('Report saved, waiting to publish')
  return task.reviewState === 'requested' ? tr('Model review requested') : ''
}

// Only chat can offer a Resume control. Match its checkpoint rules here,
// including publication of an approved answer with zero attempts left.
export function deskStatus(task: BackgroundTask) {
  const label = taskLabel(task, savedPhase(task) ? 0 : workingPartner(task))
  const updated = lastUpdate(task.updated)
  const status = (tone: Tone, next = '') => ({ tone, label, next, updated })
  if (task.status === 'completed') return status('done', tr('Review the result in chat'))
  if (task.status === 'stopping') return status('waiting')
  if (task.status === 'running') {
    if (observationTime(task) || task.waitingForWorkspace === 1) return status('waiting')
    if (task.waitingForCodex === 1) return status('blocked')
    return status('active', currentStep(task))
  }

  if (task.reviewState === 'rejected') return status('blocked', tr('Model rejected the answer'))
  if (legacyFeedback(task.reviewNote))
    return status('blocked', tr('This review used a multiline reason. Start a new task.'))
  if (task.workerCalls || !hasTaskChat(task))
    return status('blocked', tr('Task cannot be resumed.'))

  if (task.callLimit !== undefined || task.callsUsed !== undefined) {
    if (!validDeskBudget(task)) return status('blocked', tr('Check the model attempt limit.'))
    if (task.callLimit - task.callsUsed < remainingAttempts(task, savedPhase(task)))
      return status('blocked', tr('Too few attempts left to finish. Start a new task.'))
  }
  if (task.reviewState === 'approved')
    return status('paused', tr('Resume posts the saved answer without calling the model.'))
  return status('paused', task.status === 'interrupted'
    ? tr('The worker stopped. Check the last chat reply before resuming.') : tr('Resume in chat'))
}
