import type { BackgroundTask, Message, State } from '../types.js'
import type { Workspace, Commands } from '../app/workspace.js'
import { tr } from '../i18n.js'
import { shortGoal, taskUsage } from './mission.js'
import { button, field, h, submit } from '../controls.js'
import { errorMessage, find, required } from '../dom.js'
import { icon } from '../art.js'
import { formState } from '../hex/forms.js'
import {
  autoResumeStatus, copyReview, remainingAttempts, replacementWarning, reviewBehind, reviewPanel, sameReview,
  legacyFeedback, observationTime, taskLabel, taskLimits, taskOptions, taskStartProgress, taskTiming,
} from './task-review.js'

export const taskActive = (task: State['task']) => task?.status === 'running' || task?.status === 'stopping'
const paused = (task: BackgroundTask) => task.completed < task.phases &&
  ['stopped', 'interrupted', 'failed'].includes(task.status)
const savedPhase = ({ parallelism, completed, phases, staged = 0 }: BackgroundTask) =>
  parallelism === 2 && Number.isInteger(staged) && staged > completed && staged < phases ? staged : 0
const workingPartner = ({ parallelism, completed, phases, partner = 0, status }: BackgroundTask) =>
  parallelism === 2 && status === 'running' && Number.isInteger(partner) && partner > completed + 1 && partner < phases ? partner : 0
const exhausted = (task: BackgroundTask) => paused(task) && task.callLimit != null && task.callsUsed != null &&
  task.callLimit - task.callsUsed < remainingAttempts(task, savedPhase(task))
const resumable = (task: BackgroundTask) => !task.workerCalls && paused(task) && task.reviewState !== 'rejected' &&
  !legacyFeedback(task.reviewNote) && !exhausted(task)

function copyUsage(task: BackgroundTask, source: BackgroundTask) {
  const { callLimit, callsUsed, meteredCalls, reportedTokens, workerCalls } = source
  Object.assign(task, { callLimit, callsUsed, meteredCalls, reportedTokens, workerCalls, updated: Math.max(task.updated, source.updated) })
}

// Counters never decrease within one run. A navigation read or a delayed
// Stop response may predate a poll even when both share a timestamp.
export function keepTaskUsage(task: State['task'], latest: State['task']) {
  if (!task || !latest || task.id !== latest.id || task.runId !== latest.runId) return
  // A delayed navigation read can predate an in-place poll. Once the
  // same deadline has passed, only a new checkpoint can add another wait.
  if (task.waitingForPhase && !latest.waitingForPhase && samePhase(task, latest) &&
      task.updated <= latest.updated && task.nextPhaseAt === latest.nextPhaseAt) delete task.waitingForPhase
  if (reviewBehind(task, latest)) copyReview(task, latest)
  if ((task.callsUsed ?? 0) < (latest.callsUsed ?? 0) || (task.meteredCalls ?? 0) < (latest.meteredCalls ?? 0) ||
      (task.reportedTokens ?? 0) < (latest.reportedTokens ?? 0)) copyUsage(task, latest)
}

function taskProgress(task: BackgroundTask) {
  const count = `${task.completed}/${task.phases}`
  const label = taskActive(task) ? tr('Phases completed') : taskLabel(task)
  const due = observationTime(task)
  const next = due ? ` · ${due.title} · ${due.label}` : ''
  return { count, title: `${tr('Background task')} · ${label} · ${count}${next}` }
}

export function taskLink(task: BackgroundTask) {
  const { count, title } = taskProgress(task)
  const [glyph, style] = taskActive(task) ? ['route', '']
    : task.status === 'completed' ? ['check', ' task-done'] : ['pause', ' task-paused']
  return button('open', glyph, count, task.id, 'icon task-link' + style, title)
}

// During a status refresh the old thread may still contain an interrupted
// attempt. Keep the previous report limit until the new messages arrive.
const pendingReports = new WeakMap<BackgroundTask, number>()

// A retry after interruption writes a new header for the same phase.
// Only its own reply can represent the checkpoint, even if an earlier
// attempt also wrote an answer. Tool traces can precede that reply.
function reportIndex(task: BackgroundTask, messages: Message[], phase: number) {
  const limit = pendingReports.get(task) ?? task.completed
  if (!Number.isInteger(phase) || phase < 1 || phase > limit || phase > task.phases || phase > 12) return -1
  const last = messages.findLastIndex(m => m.role === 'user' && m.taskRun === task.runId && m.phase === phase)
  if (last < 0 || messages[last].phases !== task.phases || messages[last].local) return -1
  for (let n = last + 1; n < messages.length; n++) {
    const row = messages[n]
    if (row.job || row.decision) break
    if (row.role === 'assistant') return n
    if (!['action', 'observation', 'count_receipt', 'export_receipt'].includes(row.role)) break
  }
  return -1
}

export function taskReports(task: BackgroundTask, messages: Message[]) {
  const reports = new Map<number, number>()
  for (let phase = 1; phase <= Math.min(task.completed, 12); phase++) {
    const index = reportIndex(task, messages, phase)
    if (index >= 0) reports.set(index, phase)
  }
  return reports
}

export function taskResultLoaded(task: BackgroundTask, messages: Message[]) {
  // An interruption can advance the checkpoint before its saved reply arrives.
  if (taskActive(task) || pendingReports.has(task)) return false
  return task.status !== 'completed' || reportIndex(task, messages, task.completed) >= 0
}

export function taskMessagesBehind(task: BackgroundTask, messages: Message[]) {
  if (!task.completed || reportIndex(task, messages, task.completed) >= 0) return false
  // The messages API returns only the latest 256 records. An older run
  // that has scrolled out of that window will not reappear on a retry.
  return messages.length < 256 || messages.some(m => m.taskRun === task.runId && m.phase && m.phase <= task.completed)
}

function refreshTaskLink(task: BackgroundTask) {
  const link = find('#top .task-link')
  if (!link || link.dataset.id !== task.id) return
  const { count, title } = taskProgress(task)
  required('.clip', link).textContent = count
  link.ariaLabel = title
  link.title = title
}

function reportButton(phase: number, phases: number, title?: string) {
  const label = `${tr('Reports')} · ${phase} / ${phases}`
  return button('taskReport', null, String(phase), phase, 'secondary', title ? label + ' · ' + title : label)
}

// Never display a partial graph. The last phase must use every preceding report.
function taskDependencies(rows: BackgroundTask['dependencies'], phases: number) {
  if (!Array.isArray(rows) || rows.length !== phases) return
  for (const [index, row] of rows.entries()) {
    if (!Array.isArray(row) || row.length > index || (index > 0 && !row.length)) return
    let last = 0
    for (const phase of row) {
      if (!Number.isInteger(phase) || phase <= last || phase > index) return
      last = phase
    }
  }
  return rows[phases - 1].length === phases - 1 ? rows : undefined
}

// Phase titles are model output. Only the worker's count marks progress.
function taskOutline(task: BackgroundTask, reports: ReadonlyMap<number, number>) {
  const { outline, completed, phases, status } = task
  if (!Array.isArray(outline) || outline.length !== phases || phases < 3 || phases > 12 ||
      !Number.isInteger(completed) || completed < 1 || completed > phases ||
      (status === 'completed') !== (completed === phases)) return ''
  const encoder = new TextEncoder()
  for (const title of outline) {
    if (typeof title !== 'string' || title.length > 160 || encoder.encode(title).length > 160 ||
        !/[^\s\p{Default_Ignorable_Code_Point}\u2800]/u.test(title) ||
        /[\p{Cc}\p{Cs}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(title)) return ''
  }
  const dependencies = taskDependencies(task.dependencies, phases)
  const available = new Set(reports.values())
  const partner = workingPartner(task), staged = savedPhase(task)
  const focus = status === 'completed' ? '' : `<bdi> · ${h(outline[completed])}</bdi>`
  const steps = outline.map((title, index) => {
    const mark = index < completed ? ' class="task-done"'
      : index === completed && status === 'running' && staged !== index + 1 ? ' aria-current="step"' : ''
    const state = partner === index + 1 ? `<strong class="task-partner"> · ${tr('Working')}</strong>`
      : staged === index + 1 ? `<strong class="task-staged"> · ${tr('Report saved, waiting to publish')}</strong>` : ''
    const sources = dependencies?.[index].map(phase => available.has(phase)
      ? reportButton(phase, phases, outline[phase - 1])
      : `<span title="${h(outline[phase - 1])}">${phase}</span>`)
    const inputs = sources?.length
      ? `<div class="task-dependencies" role="group" aria-label="${tr('Input')} · ${tr('Reports')}">← ${tr('Reports')} ${sources.join(' ')}</div>` : ''
    return `<li${mark}><span>${h(title)}</span>${state}${inputs}</li>`
  })
  return `<details class="task-outline"><summary>${tr('Phases')}${focus}</summary><ol>${steps.join('')}</ol></details>`
}

export function taskCard(task: BackgroundTask, reports: ReadonlyMap<number, number>, goal?: string) {
  const { status, prompt, completed, phases, runId } = task
  const staged = savedPhase(task)
  const usage = taskUsage(task)
  const warning = exhausted(task) ? tr('Too few attempts left to finish. Start a new task.') : ''
  const control = status === 'running' ? button('taskStop', 'stop', tr('Stop'), runId)
    : resumable(task) ? button('taskResume', 'play', tr('Resume'), runId) : ''
  const links = [...reports.values()].map(phase => reportButton(phase, phases))
  return `<section class="task-card" data-run="${h(runId)}" data-status="${h(status)}" tabindex="-1" aria-label="${h(tr('Background task'))}">
    <div class="task-heading">
      <span class="hex" aria-hidden="true" data-pose="${taskActive(task) ? 'dive' : status === 'completed' ? 'found' : 'ready'}"></span>
      <div class="grow"><strong>${tr('Background task')}</strong>
        <div class="task-scope">${icon('shield', 14)}${tr('Read only')}</div></div>
      ${control}
    </div>
    <div class="task-goal pre">${h(goal ? shortGoal(goal) : prompt)}</div>
    ${goal ? `<details class="mission-input"><summary>${tr('Request context')}</summary><pre dir="ltr">${h(prompt)}</pre></details>` : ''}
    <div role="status" class="task-status"><b>${taskLabel(task, workingPartner(task))}</b>
      <span>${tr('Phases completed')} · ${completed} / ${phases}</span>
      ${autoResumeStatus(task)}
      ${staged ? `<span>${staged} · ${tr('Report saved, waiting to publish')}</span>` : ''}</div>
    <progress max="${phases}" value="${completed}" aria-label="${h(tr('Phases completed'))}"></progress>
    ${usage ? `<div class="task-usage task-status">${usage}</div>` : ''}
    ${reviewPanel(task)}
    ${taskOutline(task, reports)}
    ${links.length ? `<div class="task-reports">${tr('Reports')}${links.join('')}</div>` : ''}
    ${task.error && tr(task.error) !== warning ? `<p class="danger">${h(tr(task.error))}</p>` : ''}
    ${warning ? `<p class="danger task-budget-warning">${h(warning)}</p>` : ''}
  </section>`
}

interface TaskView {
  thread(force?: boolean): void
  redraw(): void
  updateMessages(rows: Message[]): void
  setDraft(text: string): void
}

type TaskCommand = 'taskStart' | 'taskResume' | 'taskStop'

function samePhase(a: State['task'], b: State['task']) {
  return a?.id === b?.id && a?.runId === b?.runId && a?.status === b?.status &&
    a?.completed === b?.completed && a?.parallelism === b?.parallelism &&
    a?.partner === b?.partner && a?.staged === b?.staged && a?.autoResume === b?.autoResume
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
      view.updateMessages(rows)
      view.thread()
    } catch (e) {
      if (!current()) return
      missed = true
      notice(errorMessage(e))
    }
  }

  function show(task: BackgroundTask | null, start = false) {
    const state = app.state
    const previous = state.task
    keepTaskUsage(task, previous)
    const usageChanged = task?.callsUsed !== previous?.callsUsed || task?.callLimit !== previous?.callLimit ||
      task?.meteredCalls !== previous?.meteredCalls || task?.reportedTokens !== previous?.reportedTokens
    const reviewChanged = !sameReview(task, previous)
    const waitingChanged = task?.waitingForWorkspace !== previous?.waitingForWorkspace ||
      task?.waitingForCodex !== previous?.waitingForCodex || task?.waitingForPhase !== previous?.waitingForPhase ||
      task?.nextPhaseAt !== previous?.nextPhaseAt
    // Usage, wait state and private review changes publish no messages.
    // Keep the checkpoint object alive for an in-flight message read or Stop.
    if ((usageChanged || reviewChanged || waitingChanged) && !missed && task && previous && samePhase(task, previous) &&
        (!reviewChanged || (taskActive(task) && previous.reviewState && task.reviewState)) && task.error === previous.error &&
        exhausted(task) === exhausted(previous) && (!usageChanged || (previous.callLimit != null && previous.callsUsed != null))) {
      copyUsage(previous, task)
      const card = here(task.id) ? find('#feed .task-card') : null
      const current = card?.dataset.run === task.runId ? card : undefined
      if (waitingChanged) {
        previous.waitingForWorkspace = task.waitingForWorkspace
        previous.waitingForCodex = task.waitingForCodex
        previous.waitingForPhase = task.waitingForPhase
        previous.nextPhaseAt = task.nextPhaseAt
        if (current) required('.task-status b', current).innerHTML = taskLabel(task, workingPartner(task))
        else refreshTaskLink(task)
      }
      if (reviewChanged) copyReview(previous, task, current)
      if (usageChanged && current) required('.task-usage', current).innerHTML = taskUsage(task)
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
    missed = false
    if (task && here(task.id) && !app.pending) void reports(state, task)
  }

  async function poll() {
    if (document.hidden || !app.state || app.user.role !== 'admin' || app.pending) return
    const state = app.state, previous = state.task
    // Give a normal Start reply one poll interval to confirm the draft.
    // A delayed reply must not keep the worker or Stop hidden indefinitely.
    const command = busy() ? changing : undefined
    if (command?.op === 'taskStart' && performance.now() - command.started < pollInterval) return
    if (!command && !refresh && !missed && !taskActive(previous)) return
    if (polling?.state === state && polling.task === previous) return
    const request = { state, task: previous }
    polling = request
    const current = () => polling === request && app.state === state && state.task === previous && !app.pending
    try {
      const task = await api('taskStatus')
      if (!current()) return
      refresh = false
      show(task)
      starts.update(state.task)
    } catch (e) {
      if (!current()) return
      if (!refresh) notice(errorMessage(e))
      refresh = true
    } finally {
      if (polling === request) polling = undefined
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
      <label class="phase-limit"><span>${tr('Phases')}<small>2–12</small></span>
        <input type="number" name="phases" value="3" required min="2" max="12" step="1"></label>
      <label class="phase-limit"><span>${tr('Model attempt limit')}<small id="taskRange"></small></span>
        <input type="number" name="callLimit" required step="1" aria-describedby="taskLimitHint"></label>
      <small id="taskLimitHint">${tr('Failed and cancelled calls count toward the limit.')}</small>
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
          if (!task || !confirms(task)) throw Error(tr('Could not confirm the task result'))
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
    if (!task || busy() || app.pending || !here(task.id) || task.runId !== runId || !button?.isConnected || button.disabled ||
        (op === 'taskStop' ? task.status !== 'running' : !resumable(task))) return
    if (op === 'taskResume' && app.state.busy) return notice(tr('Finish the current task first'))
    const request = begin(op)
    button.disabled = true
    try {
      const next = await api(op, { runId, completed: task.completed, reviewKey: op === 'taskResume' ? task.reviewKey : undefined })
      if (request.current() && next?.id === task.id && next.runId === runId) show(next)
      else request.reconcile()
    } catch (e) {
      request.reconcile()
      if (request.current()) notice(errorMessage(e))
    } finally {
      request.finish()
      button.disabled = false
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
