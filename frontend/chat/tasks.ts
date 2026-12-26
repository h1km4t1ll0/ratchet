import type { BackgroundTask, Message, State } from '../types.js'
import type { Workspace, Commands } from '../app/workspace.js'
import { tr } from '../i18n.js'
import { button, field, h, submit } from '../controls.js'
import { errorMessage, find, required } from '../dom.js'
import { icon } from '../art.js'
import { formState } from '../hex/forms.js'

export const taskActive = (task: State['task']) => task?.status === 'running' || task?.status === 'stopping'
const resumable = (task: BackgroundTask) => task.completed < task.phases &&
  ['stopped', 'interrupted', 'failed'].includes(task.status)

export function taskCard(task: BackgroundTask) {
  const { status, prompt, completed, phases, runId } = task
  const label = {
    running: tr('Working'), stopping: tr('Stopping…'), stopped: tr('Stopped'),
    failed: tr('Task failed with an error'), interrupted: tr('Interrupted'), completed: tr('Done'),
  }[status]
  const control = status === 'running' ? button('taskStop', 'stop', tr('Stop'), runId)
    : resumable(task) ? button('taskResume', 'play', tr('Resume'), runId) : ''
  return `<section class="task-card" data-status="${h(status)}" tabindex="-1" aria-label="${h(tr('Background task'))}">
    <div class="task-heading">
      <span class="hex" aria-hidden="true" data-pose="${taskActive(task) ? 'dive' : status === 'completed' ? 'found' : 'ready'}"></span>
      <div class="grow"><strong>${tr('Background task')}</strong>
        <div class="task-scope">${icon('shield', 14)}${tr('Read only')}</div></div>
      ${control}
    </div>
    <div class="task-goal pre">${h(prompt)}</div>
    <div role="status" class="task-status"><b>${label}</b>
      <span>${tr('Phases completed')} · ${completed} / ${phases}</span></div>
    <progress max="${phases}" value="${completed}" aria-label="${h(tr('Phases completed'))}"></progress>
    ${task.error ? `<p class="danger">${h(tr(task.error))}</p>` : ''}
  </section>`
}

interface TaskView {
  thread(force?: boolean): void
  redraw(): void
  updateMessages(rows: Message[]): void
  setDraft(text: string): void
}

// The worker owns progress. Viewing a card, polling it or reopening a chat
// never submits a phase, even when the last worker was interrupted.
export function backgroundTasks(app: Workspace, view: TaskView) {
  const { api, modal, notice, dialog } = app
  const { wait } = formState(app)
  let polling = false
  let changing = false
  let refresh = false
  let missed = false
  const here = (id: string) => app.page === 'chat' && app.chatId === id && app.user.role === 'admin'

  // A slow message read must not hold up Stop. Only the exact progress
  // snapshot that requested it may refresh this thread.
  async function reports(state: State, task: BackgroundTask) {
    const current = () => here(task.id) && state === app.state && task === state.task && !app.pending
    try {
      const rows = await api('messages', { id: task.id })
      if (!current()) return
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
    const changed = previous?.runId !== task?.runId || previous?.status !== task?.status ||
      previous?.completed !== task?.completed || previous?.error !== task?.error
    if (!changed && !missed) return
    state.task = task
    if (taskActive(previous) && !taskActive(task) && !app.pending) state.busy = false
    const navigation = taskActive(previous) !== taskActive(task) || previous?.id !== task?.id
    if (navigation) view.redraw()
    if (changed && app.page === 'chat' && (navigation || task?.id === app.chatId))
      view.thread(start && task?.id === app.chatId)
    missed = false
    if (task && here(task.id) && !app.pending) void reports(state, task)
  }

  async function poll() {
    if (polling || changing || document.hidden || !app.state || app.user.role !== 'admin') return
    const state = app.state, previous = state.task
    if (!refresh && !missed && !taskActive(previous)) return
    polling = true
    try {
      const task = await api('taskStatus')
      if (changing || app.state !== state || state.task !== previous) return
      refresh = false
      show(task)
    } catch (e) {
      if (!refresh && app.state === state) notice(errorMessage(e))
      refresh = true
    } finally {
      polling = false
    }
  }
  setInterval(poll, 1200)
  document.addEventListener('visibilitychange', poll)

  function open(command?: string) {
    const id = app.chatId
    if (!here(id) || changing || app.pending) return
    const previous = app.state.task
    if (taskActive(previous)) {
      find('.task-card')?.focus()
      return notice(tr('A background task is already running.'))
    }
    if (app.state.config.provider === 'offline') {
      return dialog(tr('Connect a model'), `<p>${tr('Connect a model for this task.')}</p>
        ${button('picker', 'model', tr('Select model'), '', 'primary')}`)
    }
    const original = required<HTMLTextAreaElement>('#compose textarea')
    const warning = previous && resumable(previous)
      ? `<p class="task-warning">${tr('Starting a new task replaces the paused task. Its replies stay in the chat.')}
          ${button('open', 'chat', tr('Open'), previous.id, 'quiet')}</p>` : ''
    dialog(tr('Background task'), `<form id="taskStart">
      <div class="task-scope">${icon('shield', 16)}${tr('Read only')}</div>
      <p>${tr('Hex posts a reply after each phase. You can close this tab.')}</p>
      ${field(tr('What to assign to Hex?'), 'prompt', '', 'area', 'required autofocus aria-describedby="taskBytes"')}
      <small id="taskBytes"></small>
      <label class="phase-limit">${tr('Phases')} · 2–12
        <input type="number" name="phases" value="3" required min="2" max="12" step="1"></label>
      ${warning}
      <div class="hex-error" role="alert"></div>
      <div class="hex-bottom">${button('close', null, tr('Cancel'), '', 'quiet')}${submit(tr('Start task'))}</div>
    </form>`)
    const form = required<HTMLFormElement>('#taskStart', modal)
    const input = required<HTMLTextAreaElement>('textarea', form)
    const phases = required<HTMLInputElement>('[name=phases]', form)
    const start = required<HTMLButtonElement>('.primary', form)
    const meter = required('#taskBytes', form)
    input.value = command?.replace(/^\/task\s*/, '') || ''
    const update = () => {
      const bytes = new TextEncoder().encode(input.value.trim()).length
      meter.textContent = bytes + ' / 8192 B'
      meter.classList.toggle('danger', bytes > 8192)
      start.disabled = !bytes || bytes > 8192 || !phases.validity.valid
    }
    form.oninput = update
    update()
    form.onsubmit = event => {
      event.preventDefault()
      event.stopPropagation()
      const current = () => here(id) && form.isConnected && modal.open && original.isConnected
      if (changing || start.disabled || !current() || app.pending) return
      if (previous !== app.state.task) {
        start.disabled = true
        required('.hex-error', form).textContent = tr('Task progress changed. Refresh before resuming.')
        return
      }
      const prompt = input.value.trim()
      void wait(form, start, tr('Working'), async () => {
        changing = true
        try {
          const reviewed = previous && resumable(previous)
            ? { runId: previous.runId, completed: previous.completed } : {}
          const task = await api('taskStart', { id, prompt, phases: phases.valueAsNumber, ...reviewed })
          if (!task || task.id !== id) throw Error(tr('Could not confirm the task result'))
          if (current()) {
            modal.close()
            if (command && command === original.value) {
              original.value = ''
              original.dispatchEvent(new Event('input', { bubbles: true }))
              view.setDraft('')
            }
          }
          if (previous === app.state.task && here(id)) show(task, true)
          else refresh = true
        } catch (e) {
          refresh = true
          throw e
        } finally {
          changing = false
        }
      })
    }
  }

  async function change(op: 'taskResume' | 'taskStop', runId: string, button?: HTMLButtonElement) {
    const task = app.state.task
    if (!task || changing || !here(task.id) || task.runId !== runId || !button?.isConnected || button.disabled ||
        (op === 'taskStop' ? task.status !== 'running' : !resumable(task))) return
    changing = true
    button.disabled = true
    try {
      const next = await api(op, { runId, completed: task.completed })
      if (task === app.state.task) show(next)
      else refresh = true
    } catch (e) {
      refresh = true
      if (here(task.id)) notice(errorMessage(e))
    } finally {
      changing = false
      button.disabled = false
    }
  }

  const actions: Commands = {
    backgroundTask: () => open(),
    taskStop: (key, button) => change('taskStop', key, button),
    taskResume: (key, button) => change('taskResume', key, button),
  }
  return { actions, open }
}
