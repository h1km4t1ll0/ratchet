import type { BackgroundTask, Message, State } from '../types.js'
import type { Workspace, Commands } from '../app/workspace.js'
import { Refusal } from '../app/client.js'
import { tr } from '../i18n.js'
import {
  copyUsage, refreshTaskUsage, reportLinks, sameUsage, shortGoal, taskUsage, validTaskStatus,
} from './mission.js'
import { button, field, h, submit } from '../controls.js'
import { errorMessage, find, required } from '../dom.js'
import { icon } from '../art.js'
import { taskLimits, taskOptions, taskTiming } from './task-setup.js'
import { formState } from '../hex/forms.js'
import {
  autoResumeStatus, copyReview, copyWait, exhausted, observationTime, paused, replacementWarning, resumable,
  reviewBehind, reviewPanel, sameReview, sameWait, taskCardGuidance, taskLabel, taskStartProgress,
} from './task-review.js'
import { offline, taskActive, savedPhase, workingPartner } from './task-state.js'
import { pendingReports, reportIndex } from './task-reports.js'
import { taskOutline, refreshTaskOutline } from './task-outline.js'
import { holdTaskFocus, watchTask } from './task-watch.js'

export { taskActive, savedPhase, workingPartner }
export { taskReports, taskResultLoaded, taskMessagesBehind } from './task-reports.js'

// Counters never decrease within one run. A navigation read or a delayed
// Stop response may predate a poll even when both share a timestamp.
export function keepTaskUsage(task: State['task'], latest: State['task']) {
  if (!task || !latest || task.id !== latest.id || task.runId !== latest.runId) return
  // A delayed navigation read can predate an in-place poll. Once the
  // same deadline has passed, only a new checkpoint can add another wait.
  if (samePhase(task, latest) && task.updated <= latest.updated) {
    if ((task.providerRetries ?? 0) < (latest.providerRetries ?? 0)) copyWait(task, latest)
    if (!latest.waitingForPhase && task.nextPhaseAt === latest.nextPhaseAt) delete task.waitingForPhase
    if (!latest.waitingForProvider && task.providerRetryAt === latest.providerRetryAt) delete task.waitingForProvider
  }
  if (reviewBehind(task, latest)) copyReview(task, latest)
  if ((task.callsUsed ?? 0) < (latest.callsUsed ?? 0) || (task.meteredCalls ?? 0) < (latest.meteredCalls ?? 0) ||
      (task.reportedTokens ?? 0) < (latest.reportedTokens ?? 0)) copyUsage(task, latest)
}

const updateWarning = (task: BackgroundTask) => offline.has(task) ? tr('Task updates unavailable. Retrying…') : ''
const retryLabel = (task: BackgroundTask) => offline.has(task) ? tr('Retrying…') : ''

function taskProgress(task: BackgroundTask) {
  const count = `${task.completed}/${task.phases}`
  const label = taskActive(task) ? tr('Phases completed') : taskLabel(task)
  const due = observationTime(task)
  const next = due ? ` · ${due.title} · ${due.label}` : ''
  const title = `${tr('Background task')} · ${label} · ${count}${next}`
  return { count, title: offline.has(task) ? title + ' · ' + updateWarning(task) : title }
}

export function taskLink(task: BackgroundTask) {
  const { count, title } = taskProgress(task)
  const [glyph, style] = taskActive(task) ? ['route', '']
    : task.status === 'completed' ? ['check', ' task-done'] : ['pause', ' task-paused']
  return `<button type="button" class="icon task-link${style}" data-act="open" data-id="${h(task.id)}"
    aria-label="${h(title)}" title="${h(title)}">${icon(glyph)}<span class="clip">${h(count)}</span>
    <span class="task-offline" role="status">${retryLabel(task)}</span></button>`
}

function refreshTaskLink(task: BackgroundTask) {
  const link = find('#top .task-link')
  if (!link || link.dataset.id !== task.id) return
  const { count, title } = taskProgress(task)
  required('.clip', link).textContent = count
  required('.task-offline', link).textContent = retryLabel(task)
  link.ariaLabel = title
  link.title = title
}

function markOffline(task: State['task'], failed: boolean) {
  if (!task || !taskActive(task) || offline.has(task) === failed) return
  if (failed) offline.add(task)
  else offline.delete(task)
  const card = find('#feed .task-card')
  if (card?.dataset.run === task.runId) {
    const restore = holdTaskFocus()
    required('.task-offline', card).textContent = updateWarning(task)
    required('.task-status b', card).innerHTML = taskLabel(task, workingPartner(task))
    refreshTaskOutline(card, task, failed)
    restore?.()
  } else refreshTaskLink(task)
}

export function taskCard(task: BackgroundTask, reports: ReadonlyMap<number, number>, goal?: string) {
  const { status, prompt, completed, phases, runId } = task
  const staged = savedPhase(task)
  const hint = taskCardGuidance(task, staged)
  const warning = exhausted(task, staged) ? tr('Too few attempts left to finish. Start a new task.') : ''
  const control = status === 'running' ? button('taskStop', 'stop', tr('Stop'), runId)
    : resumable(task, staged) ? button('taskResume', 'play', tr('Resume'), runId) : ''
  return `<section class="task-card" data-run="${h(runId)}" data-status="${h(status)}" tabindex="-1" aria-label="${h(tr('Background task'))}">
    <div class="task-heading">
      <span class="hex" aria-hidden="true" data-pose="${taskActive(task) ? 'dive' : status === 'completed' ? 'found' : 'ready'}"></span>
      <div class="grow"><strong>${tr('Background task')}</strong>
        <div class="task-scope">${icon('shield', 14)}${tr('Read only')}</div></div>
      ${control}
    </div>
    <div class="task-goal pre">${h(goal ? shortGoal(goal) : prompt)}</div>
    ${goal ? `<details class="mission-input"><summary>${tr('Request context')}</summary><pre dir="ltr">${h(prompt)}</pre></details>` : ''}
    <div role="status">
      <div class="task-status"><b>${taskLabel(task, workingPartner(task))}</b>
        <span>${tr('Phases completed')} · ${completed} / ${phases}</span>
        ${autoResumeStatus(task)}
        ${staged ? `<span>${staged} · ${tr('Report saved, waiting to publish')}</span>` : ''}</div>
      <div class="task-offline">${updateWarning(task)}</div></div>
    <progress max="${phases}" value="${completed}" aria-label="${h(tr('Phases completed'))}"></progress>
    ${task.error && tr(task.error) !== warning ? `<p class="danger">${h(tr(task.error))}</p>` : ''}
    ${warning ? `<p class="danger task-budget-warning">${h(warning)}</p>` : ''}
    ${hint ? `<p class="task-guidance">${h(hint)}</p>` : ''}
    ${reportLinks(task, reports)}
    ${taskUsage(task)}
    ${reviewPanel(task)}
    ${taskOutline(task, reports, offline.has(task))}
  </section>`
}

interface TaskView {
  thread(force?: boolean): void
  syncPanel(): void
  redraw(): void
  updateMessages(rows: Message[]): void
  setDraft(text: string): void
}

type TaskCommand = 'taskStart' | 'taskResume' | 'taskStop'

function samePhase(a: State['task'], b: State['task']) {
  return a?.id === b?.id && a?.runId === b?.runId && a?.status === b?.status &&
    a?.completed === b?.completed && a?.parallelism === b?.parallelism && a?.retryProvider === b?.retryProvider &&
    a?.partner === b?.partner && a?.staged === b?.staged && a?.autoResume === b?.autoResume
}

// A stale status can arrive after a newer checkpoint even if its usage
// counters can be merged. Reject it before changing controls or busy state.
function staleCheckpoint(task: State['task'], previous: State['task']) {
  return !!task && !!previous && task.runId === previous.runId &&
    (task.id !== previous.id || task.phases !== previous.phases || task.prompt !== previous.prompt ||
      task.completed < previous.completed || task.updated < previous.updated ||
      (!!previous.reviewState && !task.reviewState) || reviewBehind(task, previous))
}

// Returning to a chat gives us a new state object, even if the worker has
// not moved. Suppress duplicate clicks on the same recorded checkpoint.
function sameCheckpoint(a: State['task'], b: State['task']) {
  return samePhase(a, b) && sameReview(a, b) && a?.updated === b?.updated
}

// The worker owns progress. Viewing a card, polling it or reopening a chat
// never submits a phase, even when the last worker was interrupted.
export function backgroundTasks(app: Workspace, view: TaskView, canCopyDraft: (text: string) => boolean) {
  const { api, modal, notice, dialog } = app
  const { wait } = formState(app)
  watchTask(app)
  const starts = taskStartProgress(modal)
  const pollInterval = 1200
  let polling: { state: State; task: State['task'] } | undefined
  let changing: { task: State['task']; op: TaskCommand; started: number } | undefined
  let refresh = false
  let missed = false
  const here = (id: string) => app.page === 'chat' && app.chatId === id && app.user.role === 'admin'
  const busy = () => !!changing && sameCheckpoint(changing.task, app.state.task)

  // A fresh running card may need Stop while an earlier Resume response
  // is still in flight. Only the latest request may update or unlock it.
  function begin(op: TaskCommand) {
    const state = app.state, id = app.chatId
    const request = { task: state.task, op, started: performance.now() }
    changing = request
    polling = undefined
    return {
      current: () => changing === request && state === app.state && state.task === request.task &&
        here(id) && !app.pending && (op === 'taskStop' || !state.busy),
      reconcile() {
        if (changing !== request) return
        if (op === 'taskStart') polling = undefined
        refresh = true
      },
      finish() {
        if (changing === request) changing = undefined
      },
    }
  }

  // A slow message read must not hold up Stop. Only the exact progress
  // snapshot that requested it may refresh this thread.
  async function reports(state: State, task: BackgroundTask) {
    const current = () => here(task.id) && state === app.state && task === state.task && !app.pending
    try {
      const rows = await api('messages', { id: task.id })
      if (!current()) return
      pendingReports.delete(task)
      const restore = holdTaskFocus()
      view.updateMessages(rows)
      view.thread()
      restore?.()
    } catch (e) {
      if (!current()) return
      missed = true
      notice(errorMessage(e))
    }
  }

  function show(task: BackgroundTask | null, start = false) {
    const state = app.state
    const previous = state.task
    const restore = start ? undefined : holdTaskFocus()
    markOffline(previous, false)
    keepTaskUsage(task, previous)
    const usageChanged = !sameUsage(task, previous)
    const reviewChanged = !sameReview(task, previous)
    const waitingChanged = !sameWait(task, previous)
    // Usage, wait state and private review changes publish no messages.
    // Keep the checkpoint object alive for an in-flight message read or Stop.
    if ((usageChanged || reviewChanged || waitingChanged) && !missed && task && previous && samePhase(task, previous) &&
        (!reviewChanged || (taskActive(task) && previous.reviewState && task.reviewState)) && task.error === previous.error &&
        exhausted(task, savedPhase(task)) === exhausted(previous, savedPhase(previous)) &&
        resumable(task, savedPhase(task)) === resumable(previous, savedPhase(previous)) && (!usageChanged || (previous.callLimit != null && previous.callsUsed != null))) {
      copyUsage(previous, task)
      const card = here(task.id) ? find('#feed .task-card') : null
      const current = card?.dataset.run === task.runId ? card : undefined
      if (waitingChanged) {
        copyWait(previous, task)
        if (current) {
          required('.task-status b', current).innerHTML = taskLabel(task, workingPartner(task))
          refreshTaskOutline(current, task)
        } else refreshTaskLink(task)
      }
      if (reviewChanged) copyReview(previous, task, current)
      if (usageChanged && current) refreshTaskUsage(current, task)
      restore?.()
      return
    }
    const changed = usageChanged || waitingChanged || !sameCheckpoint(previous, task) || previous?.error !== task?.error
    if (!changed && !missed) return
    if (task && here(task.id)) {
      const loaded = previous?.runId === task.runId ? pendingReports.get(previous) ?? previous.completed : 0
      if (loaded < task.completed) pendingReports.set(task, loaded)
    }
    state.task = task
    if (taskActive(previous) && !taskActive(task) && !app.pending) state.busy = false
    const navigation = taskActive(previous) !== taskActive(task) || previous?.id !== task?.id ||
      previous?.runId !== task?.runId || (!taskActive(task) && previous?.status !== task?.status)
    if (navigation) view.redraw()
    else if (task && !here(task.id)) refreshTaskLink(task)
    if (changed && app.page === 'chat' && (navigation || task?.id === app.chatId))
      view.thread(start && task?.id === app.chatId)
    restore?.()
    missed = false
    if (task && here(task.id) && !app.pending) void reports(state, task)
  }

  async function poll() {
    if (document.hidden || !app.state || app.user.role !== 'admin' || app.pending) return
    const state = app.state, previous = state.task, user = app.user
    // Give a normal Start reply one poll interval to confirm the draft.
    // A delayed reply must not keep the worker or Stop hidden indefinitely.
    const command = busy() ? changing : undefined
    if (command?.op === 'taskStart' && performance.now() - command.started < pollInterval) return
    if (!command && !refresh && !missed && !taskActive(previous)) return
    if (polling?.state === state && polling.task === previous) return
    const request = { state, task: previous }
    polling = request
    const current = () => polling === request && app.state === state && state.task === previous &&
      app.user === user && user.role === 'admin' && !app.pending
    try {
      const task = await api('taskStatus')
      if (!current()) return
      if (!validTaskStatus(task) || staleCheckpoint(task, previous)) throw Error(tr('Ratchet server unavailable'))
      refresh = false
      show(task)
      starts.update(state.task)
      if (app.page === 'missions') find('#desk')?.dispatchEvent(new Event('checkpoint'))
    } catch (e) {
      if (!current()) return
      markOffline(previous, true)
      if (!refresh && (!taskActive(previous) || modal.open || e instanceof Refusal)) notice(errorMessage(e))
      refresh = true
    } finally {
      const refreshPanel = current()
      if (polling === request) polling = undefined
      if (refreshPanel) view.syncPanel()
    }
  }
  setInterval(poll, pollInterval)
  document.addEventListener('visibilitychange', poll)

  function open(command?: string) {
    const id = app.chatId
    if (!here(id) || busy() || app.pending) return
    const previous = app.state.task
    if (taskActive(previous)) {
      find('.task-card')?.focus()
      return notice(tr('A background task is already running.'))
    }
    if (app.state.busy) return notice(tr('Finish the current task first'))
    if (app.state.config.provider === 'offline') {
      return dialog(tr('Connect a model'), `<p>${tr('Connect a model for this task.')}</p>
        ${button('picker', 'model', tr('Select model'), '', 'primary')}`)
    }
    const original = required<HTMLTextAreaElement>('#compose textarea')
    const steps = Number(app.state.config.steps)
    const draft = !command && canCopyDraft(original.value) ? original.value : ''
    const insert = draft ? `<button id="taskDraft" type="button" class="quiet">${icon('copy', 15)}${tr('Insert draft')}</button>` : ''
    const staged = previous && paused(previous) ? savedPhase(previous) : 0
    const warning = previous && paused(previous)
      ? `<p class="task-warning">${replacementWarning(previous, staged)}
          ${button('open', 'chat', tr('Open'), previous.id, 'quiet')}</p>` : ''
    dialog(tr('Background task'), `<form id="taskStart">
      <div class="task-fields"><fieldset>
      <div class="task-scope">${icon('shield', 16)}${tr('Read only')}</div>
      <p>${tr('Hex posts a reply after each phase. You can close this tab.')}</p>
      ${field(tr('What to assign to Hex?'), 'prompt', '', 'area', 'required autofocus aria-describedby="taskBytes"')}
      <div class="task-input">${insert}<small id="taskBytes"></small></div>
      ${draft ? `<small>${tr('Provider will receive chat context upon sending.')}</small>` : ''}
      ${taskOptions(steps, app.state.config.provider)}
      </fieldset></div>
      ${warning}
      <div class="hex-error" role="alert"></div>
      <div class="hex-bottom">${button('close', null, tr('Cancel'), '', 'quiet')}${submit(tr('Start task'))}</div>
    </form>`)
    const form = required<HTMLFormElement>('#taskStart', modal)
    const input = required<HTMLTextAreaElement>('textarea', form)
    const canRead = () => app.state.config.tools.split(',').includes('read')
    const limits = taskLimits(form, steps, canRead())
    const { phases, limit } = limits
    const timing = taskTiming(form, phases)
    const autoResume = required<HTMLInputElement>('[name=autoResume]', form)
    const start = required<HTMLButtonElement>('.primary', form)
    const meter = required('#taskBytes', form)
    const copy = form.querySelector<HTMLButtonElement>('#taskDraft')
    const current = () => here(id) && form.isConnected && modal.open && original.isConnected
    let inserted = false
    input.value = command?.replace(/^\/task\s*/, '') || ''
    const update = (event?: Event) => {
      const validTiming = timing.update()
      limits.update(event)
      const bytes = new TextEncoder().encode(input.value.trim()).length
      if (copy) copy.hidden = !!input.value || original.value !== draft || !canCopyDraft(draft)
      meter.textContent = bytes + ' / 8192 B'
      meter.classList.toggle('danger', bytes > 8192)
      start.disabled = !bytes || bytes > 8192 || !phases.validity.valid || !limit.validity.valid || !validTiming
    }
    form.oninput = update
    if (copy) copy.onclick = () => {
      if (!current() || app.pending || busy() || input.value || original.value !== draft || !canCopyDraft(draft)) return
      inserted = true
      input.value = draft
      input.dispatchEvent(new Event('input', { bubbles: true }))
      input.focus()
    }
    update()
    form.onsubmit = event => {
      event.preventDefault()
      event.stopPropagation()
      if (busy() || !start.isConnected || start.disabled || !current() || app.pending) return
      if (app.state.busy) return notice(tr('Finish the current task first'))
      if (previous !== app.state.task) {
        start.disabled = true
        required('.hex-error', form).textContent = tr('Task progress changed. Refresh before resuming.')
        return
      }
      const prompt = input.value.trim()
      const cadence = timing.request()
      const finalReview = limits.request()
      if (finalReview.inspect && !canRead()) return notice(tr('File reading is disabled.'))
      const restart = autoResume.checked && !autoResume.disabled ? { autoResume: 1 } : {}
      void wait(form, start, tr('Working'), async () => {
        const request = begin('taskStart')
        try {
          const reviewed = previous && paused(previous)
            ? { runId: previous.runId, completed: previous.completed, staged: staged || undefined, reviewKey: previous.reviewKey } : {}
          const args = {
            id, prompt, phases: phases.valueAsNumber, callLimit: limit.valueAsNumber,
            ...cadence, ...finalReview, ...restart, ...reviewed,
          }
          const confirms = starts.watch(form, previous, args)
          const task = await api('taskStart', args)
          if (!task || !validTaskStatus(task) || !confirms(task)) throw Error(tr('Could not confirm the task result'))
          if (!request.current()) return request.reconcile()
          if (current()) {
            modal.close()
            const sentDraft = inserted && original.value === draft && prompt === draft.trim() && canCopyDraft(draft)
            if ((command && command === original.value) || sentDraft) {
              original.value = ''
              original.dispatchEvent(new Event('input', { bubbles: true }))
              view.setDraft('')
            }
          }
          show(task, true)
        } catch (e) {
          request.reconcile()
          if (request.current() && current()) throw e
        } finally {
          request.finish()
        }
      })
    }
  }

  async function change(op: 'taskResume' | 'taskStop', runId: string, button?: HTMLButtonElement) {
    const task = app.state.task
    const card = button?.closest<HTMLElement>('#feed .task-card')
    if (!task || busy() || app.pending || !here(task.id) || task.runId !== runId || !button?.isConnected || button.disabled ||
        card?.dataset.run !== runId || button.closest('[inert]') ||
        (op === 'taskStop' ? task.status !== 'running' : !resumable(task, savedPhase(task)))) return
    if (op === 'taskResume' && app.state.busy) return notice(tr('Finish the current task first'))
    const request = begin(op)
    // Disabling a focused control sends keyboard users back to the document.
    // Anchor on its run first. A later selection in the draft takes priority.
    const focused = document.activeElement === button
    if (focused) card.focus({ preventScroll: true })
    button.disabled = true
    try {
      const next = await api(op, { runId, completed: task.completed, reviewKey: op === 'taskResume' ? task.reviewKey : undefined })
      if (request.current() && next?.id === task.id && next.runId === runId && validTaskStatus(next) &&
          !staleCheckpoint(next, task)) show(next)
      else request.reconcile()
    } catch (e) {
      request.reconcile()
      if (request.current()) notice(errorMessage(e))
    } finally {
      request.finish()
      button.disabled = false
      if (focused && document.activeElement === card && button.isConnected && !button.closest('[inert]'))
        button.focus({ preventScroll: true })
    }
  }

  function jump(key: string, trigger: HTMLButtonElement | undefined, back: boolean) {
    const task = app.state.task, phase = Number(key)
    const card = find('#feed .task-card')
    if (!task || !here(task.id) || !card || card.dataset.run !== task.runId || !trigger?.isConnected ||
        trigger.closest('[inert]') || reportIndex(task, app.messages, phase) < 0) return
    const reply = find(`#feed .msg[data-task-report="${phase}"]`)
    if (!reply || !(back ? reply : card).contains(trigger)) return
    const target = back ? card : reply
    target.focus({ preventScroll: true })
    target.scrollIntoView({ block: 'start' })
  }

  const actions: Commands = {
    backgroundTask: () => open(),
    taskReport: (key, button) => jump(key, button, false),
    taskOverview: (key, button) => jump(key, button, true),
    taskStop: (key, button) => change('taskStop', key, button),
    taskResume: (key, button) => change('taskResume', key, button),
  }
  return { actions, open }
}
