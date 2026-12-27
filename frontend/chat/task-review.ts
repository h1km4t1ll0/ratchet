import type { BackgroundTask, State } from '../types.js'
import { icon } from '../art.js'
import { button, h } from '../controls.js'
import { required } from '../dom.js'
import { locale, tr } from '../i18n.js'

const autoResumeTitle = () => tr('Auto-resume after an engine restart')
const autoResumeHint = () => tr('Only from a saved checkpoint. Hex won’t automatically retry model calls that were in progress.')

export function autoResumeStatus({ status, autoResume }: BackgroundTask) {
  if (status !== 'running' || autoResume !== 1) return ''
  return `<span class="task-scope task-auto-resume" title="${autoResumeHint()}">${icon('check', 14)}${autoResumeTitle()}</span>`
}

// The engine determines when a wait ends. A browser clock can be ahead
// or behind, so use it only to format the timestamp in the local zone.
export function observationTime(task: BackgroundTask) {
  const { status, waitingForPhase, nextPhaseAt } = task
  if (status !== 'running' || waitingForPhase !== 1 || typeof nextPhaseAt !== 'number' ||
      !Number.isSafeInteger(nextPhaseAt) || nextPhaseAt <= 0) return
  const due = new Date(nextPhaseAt)
  if (!Number.isFinite(due.getTime())) return
  const label = due.toLocaleString(locale, {
    day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit',
  })
  return { title: tr('Next observation'), label, iso: due.toISOString() }
}

export function taskLabel(task: BackgroundTask, partner = 0) {
  const { status, waitingForWorkspace, waitingForCodex, completed } = task
  const due = observationTime(task)
  if (due) return `<span class="task-waiting-phase">${due.title} · <time datetime="${due.iso}">${h(due.label)}</time></span>`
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

type StartOptions = Pick<BackgroundTask, 'id' | 'prompt' | 'phases' | 'callLimit' | 'intervalMinutes' | 'parallelism'> &
  { autoResume?: number; review?: number; inspect?: number }

function matchesStart(task: BackgroundTask, sent: StartOptions, direct = false) {
  return task.id === sent.id && /^[a-f0-9]{32}$/.test(task.runId) && !task.workerCalls &&
    task.prompt === sent.prompt && task.phases === sent.phases &&
    (task.callLimit === sent.callLimit || (direct && task.callLimit == null)) &&
    task.autoResume === sent.autoResume && (task.parallelism ?? 1) === (sent.parallelism ?? 1) &&
    task.intervalMinutes === sent.intervalMinutes && !!task.reviewState === !!sent.review && task.inspect === sent.inspect
}

// Start assigns the run ID on the server. A status read can offer a link
// to matching work, but only the direct reply can confirm the submission.
export function taskStartProgress(modal: HTMLDialogElement) {
  const observers = new WeakMap<HTMLFormElement, (task: State['task']) => void>()
  function watch(form: HTMLFormElement, previous: State['task'], sent: StartOptions) {
    let observed: string | undefined
    const footer = required('.hex-bottom', form)
    observers.set(form, task => {
      if (!observed && (!task || task.runId === previous?.runId)) return
      form.ariaBusy = 'false'
      // The settings shown here can no longer change this run. Keep them
      // read-only even when a delayed request releases its own controls.
      required<HTMLFieldSetElement>('.task-fields fieldset', form).disabled = true
      form.querySelector('.task-warning')?.remove()
      required('.hex-error', form).textContent = ''
      if (!task || (observed && observed !== task.runId) || !matchesStart(task, sent)) {
        observers.delete(form)
        footer.innerHTML = '<div class="grow">' + tr('Background task changed.') + '</div>' +
          button('close', null, tr('Close'), '', 'quiet')
        return
      }
      if (!observed) {
        observed = task.runId
        footer.setAttribute('role', 'status')
        footer.innerHTML = '<div class="grow"></div>' + button('open', 'chat', tr('Open'), task.id, 'primary')
      }
      const label = required('.grow', footer)
      const progress = taskLabel(task) + ' · ' + h(task.completed) + ' / ' + h(task.phases)
      if (label.innerHTML !== progress) label.innerHTML = progress
    })
    // Older servers omit usage from their Start response.
    return (task: BackgroundTask) => task.runId !== previous?.runId &&
      (!observed || task.runId === observed) && matchesStart(task, sent, true)
  }
  function update(task: State['task']) {
    const form = modal.open && modal.querySelector<HTMLFormElement>('#taskStart')
    if (form) observers.get(form)?.(task)
  }
  return { watch, update }
}

export function taskOptions(steps: number, provider: string) {
  const pairing = ['local', 'openai', 'deepseek', 'openrouter', 'codex'].includes(provider)
    ? `<label class="phase-limit"><span class="grow"><span>${tr('Run independent phases in pairs')}</span>
        <small>${tr('Phases')} · 4–12</small></span>
        <input type="checkbox" class="switch" name="parallelism"></label>` : ''
  return `${intervalOptions()}
    ${pairing}
    ${reviewOption(steps)}
    <label class="phase-limit">
      <span class="grow"><span id="autoResumeTitle">${autoResumeTitle()}</span><small id="autoResumeHint">${autoResumeHint()}</small></span>
      <input type="checkbox" class="switch" name="autoResume" autocomplete="off"
        aria-labelledby="autoResumeTitle" aria-describedby="autoResumeHint">
    </label>`
}

function waitDuration(minutes: number, unitDisplay: 'long' | 'short') {
  const parts: string[] = []
  for (const [unit, scale] of [['day', 1440], ['hour', 60], ['minute', 1]] as const) {
    const count = Math.floor(minutes / scale)
    if (count) parts.push(new Intl.NumberFormat(locale, { style: 'unit', unit, unitDisplay }).format(count))
    minutes %= scale
  }
  return new Intl.ListFormat(locale, { style: 'narrow', type: 'unit' }).format(parts)
}

function intervalOptions() {
  const choices = [1, 5, 15, 30, 60, 180, 360, 720, 1440].map(minutes =>
    `<option value="${minutes}">${h(waitDuration(minutes, 'long'))}</option>`)
  return `<label>${tr('Time between observations')}
    <select name="intervalMinutes" autocomplete="off" aria-describedby="intervalHint">
      <option value="">${tr('No delay')}</option>${choices.join('')}
      <option value="custom">${tr('Custom interval')}</option>
    </select>
    <small id="intervalHint">${tr('Use at least 3 phases, one at a time. Hex starts now and summarizes right after the last observation.')}</small>
  </label>
  <label class="phase-limit" id="customInterval" hidden>
    <span>${tr('Interval in minutes')}<small>1–1440</small></span>
    <input type="number" name="customInterval" autocomplete="off" min="1" max="1440" step="1" required disabled>
  </label>`
}

// A pair would collect both observations at once. Keep the two opt-ins
// mutually exclusive, without changing the budget or restart policy.
export function taskTiming(form: HTMLFormElement, phases: HTMLInputElement) {
  const pair = form.querySelector<HTMLInputElement>('[name=parallelism]')
  const interval = required<HTMLSelectElement>('[name=intervalMinutes]', form)
  const option = required('#customInterval', form)
  const custom = required<HTMLInputElement>('[name=customInterval]', form)
  // Keep the total in view beside the submit controls on a narrow screen.
  required('.hex-bottom', form).insertAdjacentHTML('beforebegin', `
    <div id="taskWait" class="task-status" aria-live="polite" aria-atomic="true" hidden>
      <span>${tr('Minimum total wait')}</span><strong></strong>
    </div>`)
  const wait = required('#taskWait', form)
  const total = required('strong', wait)
  function preview(minutes?: number) {
    // The first observation and the final synthesis have no preceding gap.
    const gaps = phases.valueAsNumber - 2
    const value = !minutes ? '' : gaps === 1 ? waitDuration(minutes, 'short')
      : `${gaps.toLocaleString(locale)} × ${waitDuration(minutes, 'short')} = ${waitDuration(gaps * minutes, 'short')}`
    wait.hidden = !value
    if (total.textContent !== value) total.textContent = value
  }
  function update() {
    if (pair) {
      pair.disabled = !phases.validity.valid || phases.valueAsNumber < 4 || !!interval.value
      if (pair.disabled) pair.checked = false
    }
    if (phases.validity.valid && phases.valueAsNumber < 3) {
      interval.value = ''
      custom.value = ''
    }
    interval.disabled = !phases.validity.valid || phases.valueAsNumber < 3 || !!pair?.checked
    option.hidden = interval.value !== 'custom'
    custom.disabled = option.hidden || interval.disabled
    const valid = custom.disabled || custom.validity.valid
    preview(valid ? request().intervalMinutes : undefined)
    return valid
  }
  function request() {
    if (pair?.checked && !pair.disabled) return { parallelism: 2 }
    if (interval.disabled || !interval.value) return {}
    return { intervalMinutes: interval.value === 'custom' ? custom.valueAsNumber : Number(interval.value) }
  }
  return { update, request }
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

export const legacyFeedback = (note?: string) => typeof note === 'string' && /[\u2028\u2029]/.test(note)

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
  const pending = ['interrupted', 'stopped', 'failed'].includes(status)
  const action = legacyFeedback(reviewNote) ? tr('This review used a multiline reason. Start a new task.')
    : reviewState === 'approved' ? tr('Resume posts the saved answer without calling the model.') : ''
  return `<div class="task-review" data-review-state="${h(reviewState)}" aria-live="polite">
    <strong>${label}</strong>${source}${note ? `<bdi>${h(note)}</bdi>` : ''}
    ${pending && action ? `<bdi>${h(action)}</bdi>` : ''}</div>`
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
