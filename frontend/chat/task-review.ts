import type { BackgroundTask, State } from '../types.js'
import { icon } from '../art.js'
import { button, h } from '../controls.js'
import { required } from '../dom.js'
import { locale, tr } from '../i18n.js'

export const autoResumeTitle = () => tr('Auto-resume after an engine restart')
export const autoResumeHint = () => tr('Only from a saved checkpoint. Hex won’t automatically retry model calls that were in progress.')

export function autoResumeStatus({ status, autoResume }: BackgroundTask) {
  if (status !== 'running' || autoResume !== 1) return ''
  return `<span class="task-scope task-auto-resume" title="${autoResumeHint()}">${icon('check', 14)}${autoResumeTitle()}</span>`
}

const waitFields = ['waitingForPhase', 'nextPhaseAt', 'waitingForCodex', 'waitingForWorkspace',
  'providerRetries', 'providerRetryAt', 'waitingForProvider'] as const
export const sameWait = (a: State['task'], b: State['task']) => waitFields.every(key => a?.[key] === b?.[key])

export function copyWait(task: BackgroundTask, source: BackgroundTask) {
  for (const key of waitFields) Object.assign(task, { [key]: source[key] })
}

// The engine determines when a wait ends. A browser clock can be ahead
// or behind, so use it only to format the timestamp in the local zone.
export function observationTime(task: BackgroundTask) {
  const { status, waitingForPhase, waitingForProvider, providerRetries = 0 } = task
  const retry = waitingForProvider === 1 && task.retryProvider === 1 &&
    Number.isInteger(providerRetries) && providerRetries >= 1 && providerRetries <= 3
  const time = retry ? task.providerRetryAt : task.nextPhaseAt
  if (status !== 'running' || (!retry && waitingForPhase !== 1) || typeof time !== 'number' ||
      !Number.isSafeInteger(time) || time <= 0) return
  const due = new Date(time)
  if (!Number.isFinite(due.getTime())) return
  const label = due.toLocaleString(locale, {
    day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit',
  })
  const title = retry ? tr('Next provider retry') + ' · ' + providerRetries + '/3' : tr('Next observation')
  return { title, label, iso: due.toISOString() }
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
  { autoResume?: number; retryProvider?: number; review?: number; inspect?: number }

function matchesStart(task: BackgroundTask, sent: StartOptions, direct = false) {
  return task.id === sent.id && /^[a-f0-9]{32}$/.test(task.runId) && !task.workerCalls &&
    task.prompt === sent.prompt && task.phases === sent.phases &&
    (task.callLimit === sent.callLimit || (direct && task.callLimit == null)) &&
    task.autoResume === sent.autoResume && task.retryProvider === sent.retryProvider &&
    (task.parallelism ?? 1) === (sent.parallelism ?? 1) &&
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
