import type { BackgroundTask, State } from '../types.js'
import { h } from '../controls.js'
import { tr } from '../i18n.js'

export function reviewOption(steps: number) {
  const hint = steps > 1
    ? tr('One extra attempt lets the model check the answer before posting. Two more allow one correction and a second check.')
    : tr('Set the step limit to at least 2 to enable review.')
  return `<label class="phase-limit">
    <span class="grow"><span id="reviewTitle">${tr('Review the final answer')}</span><small id="reviewHint">${hint}</small></span>
    <input type="checkbox" class="switch" name="review" aria-labelledby="reviewTitle" aria-describedby="reviewHint"
      ${steps > 1 ? '' : 'disabled'}>
  </label>`
}

// An approved draft can be published even when no attempts remain.
export function remainingAttempts(task: BackgroundTask, staged: number) {
  const phases = task.phases - task.completed - Number(!!staged)
  switch (task.reviewState) {
    case 'requested': return phases + 1
    case 'checking': return 1
    case 'repairing': return 2
    case 'approved':
    case 'rejected': return 0
    default: return phases
  }
}

export function reviewPanel({ reviewState, repairs, reviewNote, status }: BackgroundTask) {
  if (!reviewState) return ''
  const label = {
    requested: tr('Model review requested'),
    checking: repairs ? tr('Model review · Second check') : tr('Model review · First check'),
    repairing: tr('Model review · Correction'),
    approved: repairs ? tr('Model approved the correction') : tr('Model approved the answer'),
    rejected: tr('Model rejected the answer'),
  }[reviewState]
  if (typeof label !== 'string') return ''
  const note = typeof reviewNote === 'string' ? reviewNote.trim() : ''
  const pending = reviewState === 'approved' && ['interrupted', 'stopped', 'failed'].includes(status)
  return `<div class="task-review" data-review-state="${h(reviewState)}" aria-live="polite">
    <strong>${label}</strong>${note ? `<bdi>${h(note)}</bdi>` : ''}
    ${pending ? `<bdi>${tr('Resume posts the saved answer without calling the model.')}</bdi>` : ''}</div>`
}

export function replacementWarning(task: BackgroundTask, staged: number) {
  if (staged) return tr('Starting a new task discards the unpublished report. Replies already in chat stay there.')
  if (task.reviewState && task.reviewState !== 'requested')
    return tr('Starting a new task discards this review and any unpublished answer. Posted replies stay in the chat.')
  return tr('Starting a new task replaces the paused task. Its replies stay in the chat.')
}

export function sameReview(a: State['task'], b: State['task']) {
  return a?.reviewKey === b?.reviewKey && a?.reviewState === b?.reviewState &&
    a?.repairs === b?.repairs && a?.reviewNote === b?.reviewNote
}

// The second check and the first check both have state "checking". A
// delayed read can share the timestamp and phase count of a later verdict.
function progress(task: BackgroundTask) {
  switch (task.reviewState) {
    case 'requested': return 1
    case 'checking': return task.repairs ? 4 : 2
    case 'repairing': return 3
    case 'approved':
    case 'rejected': return 5
    default: return 0
  }
}

export function reviewBehind(task: BackgroundTask, latest: BackgroundTask) {
  return task.completed === latest.completed && progress(task) < progress(latest)
}

export function copyReview(task: BackgroundTask, source: BackgroundTask, card?: HTMLElement) {
  const { reviewState, repairs, reviewKey, reviewNote } = source
  Object.assign(task, { reviewState, repairs, reviewKey, reviewNote })
  const panel = card?.querySelector('.task-review')
  if (panel) panel.outerHTML = reviewPanel(task)
}
