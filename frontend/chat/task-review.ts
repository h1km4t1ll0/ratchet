import type { BackgroundTask, State } from '../types.js'
import { icon } from '../art.js'
import { h } from '../controls.js'
import { required } from '../dom.js'
import { tr } from '../i18n.js'

const autoResumeTitle = () => tr('Auto-resume after an engine restart')
const autoResumeHint = () => tr('Only from a saved checkpoint. Hex won’t automatically retry model calls that were in progress.')

export function autoResumeStatus({ status, autoResume }: BackgroundTask) {
  if (status !== 'running' || autoResume !== 1) return ''
  return `<span class="task-scope task-auto-resume" title="${autoResumeHint()}">${icon('check', 14)}${autoResumeTitle()}</span>`
}

export function taskLabel({ status, waitingForWorkspace, waitingForCodex, completed }: BackgroundTask, partner = 0) {
  if (status === 'running' && waitingForWorkspace === 1)
    return `<span class="task-waiting-workspace">${tr('Waiting for the workspace')}</span>`
  if (status === 'running' && waitingForCodex === 1)
    return `<span class="task-waiting-codex">${tr('Codex disconnected. Run ./ratchet codex on the host.')}</span>`
  return {
    running: tr('Working') + (partner ? ` · ${completed + 1} + ${partner}` : ''),
    stopping: tr('Stopping…'), stopped: tr('Stopped'), failed: tr('Task failed with an error'),
    interrupted: tr('Interrupted'), completed: tr('Done'),
  }[status]
}

export function taskOptions(steps: number, provider: string) {
  const pairing = ['local', 'openai', 'deepseek', 'openrouter', 'codex'].includes(provider)
    ? `<label class="phase-limit"><span class="grow"><span>${tr('Run independent phases in pairs')}</span>
        <small>${tr('Phases')} · 4–12</small></span>
        <input type="checkbox" class="switch" name="parallelism"></label>` : ''
  return `${pairing}
    ${reviewOption(steps)}
    <label class="phase-limit">
      <span class="grow"><span id="autoResumeTitle">${autoResumeTitle()}</span><small id="autoResumeHint">${autoResumeHint()}</small></span>
      <input type="checkbox" class="switch" name="autoResume" autocomplete="off"
        aria-labelledby="autoResumeTitle" aria-describedby="autoResumeHint">
    </label>`
}

function reviewOption(steps: number) {
  const hint = steps > 1
    ? tr('One extra attempt lets the model check the answer before posting. Two more allow one correction and a second check.')
    : tr('Set the step limit to at least 2 to enable review.')
  return `<label class="phase-limit">
    <span class="grow"><span id="reviewTitle">${tr('Review the final answer')}</span><small id="reviewHint">${hint}</small></span>
    <input type="checkbox" class="switch" name="review" aria-labelledby="reviewTitle" aria-describedby="reviewHint"
      ${steps > 1 ? '' : 'disabled'}>
  </label>
  <label class="phase-limit" id="inspectOption" hidden>
    <span class="grow"><span id="inspectTitle">${tr('Check against a workspace file')}</span><small id="inspectHint"></small></span>
    <input type="checkbox" class="switch" name="inspect" autocomplete="off" disabled
      aria-labelledby="inspectTitle" aria-describedby="inspectHint">
  </label>`
}

// Keep the administrator's custom limit intact when either option changes.
export function taskLimits(form: HTMLFormElement, steps: number, canRead: boolean) {
  const phases = required<HTMLInputElement>('[name=phases]', form)
  const limit = required<HTMLInputElement>('[name=callLimit]', form)
  const range = required('#taskRange', form)
  const review = required<HTMLInputElement>('[name=review]', form)
  const option = required('#inspectOption', form)
  const inspect = required<HTMLInputElement>('[name=inspect]', form)
  required('#inspectHint', form).textContent = canRead
    ? tr('If an attempt remains, Hex can send one page of a workspace file to the model for another check.')
    : tr('File reading is disabled.')
  const reviewing = () => review.checked && !review.disabled
  const inspecting = () => reviewing() && canRead && inspect.checked && !inspect.disabled
  let customLimit = false
  function update(event?: Event) {
    option.hidden = !reviewing()
    inspect.disabled = option.hidden || !canRead
    if (inspect.disabled) inspect.checked = false
    if (event?.target === limit) customLimit = limit.valueAsNumber !== Number(limit.max)
    if (phases.validity.valid && (!event || event.target === phases || event.target === review || event.target === inspect)) {
      const count = phases.valueAsNumber
      limit.min = String(count + Number(reviewing()) + Number(inspecting()))
      limit.max = String(count * steps)
      if (!customLimit) limit.value = limit.max
      range.textContent = limit.min === limit.max ? limit.min : `${limit.min}–${limit.max}`
    }
    range.classList.toggle('danger', !limit.validity.valid)
  }
  function request() {
    if (!reviewing()) return {}
    return inspecting() ? { review: 1, inspect: 1 } : { review: 1 }
  }
  return { phases, limit, update, request }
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

export function reviewPanel({ reviewState, repairs, reviewNote, reviewPath, reviewPage, status }: BackgroundTask) {
  if (!reviewState) return ''
  const source = typeof reviewPath === 'string' && reviewPath.length > 0 && reviewPath.length <= 512 &&
    typeof reviewPage === 'string' && /^[1-8]$/.test(reviewPage)
    ? `<bdi class="task-source">${h(reviewPath)} · ${tr('Page')} ${h(reviewPage)}</bdi>` : ''
  const label = {
    requested: tr('Model review requested'),
    checking: repairs ? tr('Model review · Second check') :
      source ? tr('Model review · Checking the source') : tr('Model review · First check'),
    repairing: tr('Model review · Correction'),
    approved: repairs ? tr('Model approved the correction') : tr('Model approved the answer'),
    rejected: tr('Model rejected the answer'),
  }[reviewState]
  if (typeof label !== 'string') return ''
  const note = typeof reviewNote === 'string' ? reviewNote.trim() : ''
  const pending = reviewState === 'approved' && ['interrupted', 'stopped', 'failed'].includes(status)
  return `<div class="task-review" data-review-state="${h(reviewState)}" aria-live="polite">
    <strong>${label}</strong>${source}${note ? `<bdi>${h(note)}</bdi>` : ''}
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
    a?.repairs === b?.repairs && a?.reviewNote === b?.reviewNote && a?.inspect === b?.inspect &&
    a?.reviewPath === b?.reviewPath && a?.reviewPage === b?.reviewPage
}

// The initial check, source check and correction check share one state.
// A delayed read can share the timestamp and phase count of a later verdict.
function progress(task: BackgroundTask) {
  switch (task.reviewState) {
    case 'requested': return 1
    case 'checking': return task.repairs ? 5 : task.reviewPath ? 3 : 2
    case 'repairing': return 4
    case 'approved':
    case 'rejected': return 6
    default: return 0
  }
}

export function reviewBehind(task: BackgroundTask, latest: BackgroundTask) {
  return task.completed === latest.completed && progress(task) < progress(latest)
}

export function copyReview(task: BackgroundTask, source: BackgroundTask, card?: HTMLElement) {
  const { reviewState, repairs, reviewKey, reviewNote, inspect, reviewPath, reviewPage } = source
  Object.assign(task, { reviewState, repairs, reviewKey, reviewNote, inspect, reviewPath, reviewPage })
  const panel = card?.querySelector('.task-review')
  if (panel) panel.outerHTML = reviewPanel(task)
}
