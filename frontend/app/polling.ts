import { errorMessage } from '../dom.js'
import { tr } from '../i18n.js'
import { preview, reviewable } from '../chat/markdown.js'
import { taskActive } from '../chat/tasks.js'
import { button } from '../controls.js'
import type { Workspace } from './workspace.js'
import { find as $ } from '../dom.js'

// Poll approvals during a run and due reports only while idle.
export function watch(app: Workspace, redraw: () => void) {
  const { api, dialog, modal, notice, render } = app
  const reviewing = () => modal.open || !!$('#developPanel:modal')
  const deciding = new Set<string>()
  let polling = false
  setInterval(async () => {
    if (polling || !app.user?.authenticated || reviewing() || !(app.pending || (app.state?.busy && !taskActive(app.state.task)))) return
    polling = true
    try {
      if (!app.pending && app.state.busy) {
        const state = await api('state')
        if (!state.busy) {
          await render()
          return
        }
      }
      if (app.user.role !== 'admin') return
      const req = await api('approval')
      if (!req || reviewing() || deciding.has(req.id) || !(app.pending || app.state?.busy)) return
      const { id } = req
      dialog(
        tr('Allow action?'),
        `${preview(req)}<div class="row">${button('deny', 'close', tr('Deny'), id)}${reviewable(req) ? button('approve', 'shield', tr('Allow once'), id, 'primary') : ''}</div>`,
      )
    } catch (e) {
      notice(errorMessage(e))
    } finally {
      polling = false
    }
  }, 600)
  // A scheduled report can arrive while a different conversation is open.
  setInterval(async () => {
    if (
      !app.state ||
      app.pending ||
      modal.open ||
      document.hidden ||
      (!app.state.pendingRuns?.length && !app.state.jobs.some((j) => j.next > 0 && j.next <= Date.now()))
    )
      return
    try {
      const previous = app.state,
        latest = await api('state')
      if (app.state !== previous || latest.busy || app.pending || modal.open) return
      const changed = (id: string) => !!previous.pendingRuns?.includes(id) !== !!latest.pendingRuns?.includes(id)
      const pendingChanged = [...(previous.pendingRuns || []), ...(latest.pendingRuns || [])].some(changed)
      if (!pendingChanged && !latest.jobs.every((j) => !j.next || j.next > Date.now())) return
      if (!pendingChanged && previous.pendingRuns?.length &&
          previous.history.at(-1)?.runId === latest.history.at(-1)?.runId &&
          previous.jobs.every(j => latest.jobs.some(x => x.id === j.id && x.next === j.next))) return
      // A claim advances the clock before the report arrives. Keep polling
      // while the scheduler has an outstanding receipt, even for paused jobs.
      if (app.page === 'clock' && !$('.hex-request')) return render()
      if (app.page === 'chat' && !$('#chatEdit')) {
        const jobChat = previous.jobs.some(j => 'job-' + j.id === app.chatId)
        const inline = Array.from(document.querySelectorAll<HTMLElement>('.live-job[data-run-task]'))
        if (jobChat || inline.some(card => changed(card.dataset.runTask!))) return render()
      }
      app.state.pendingRuns = latest.pendingRuns
      app.state.runGuards = latest.runGuards
      app.state.jobs = latest.jobs
      app.state.sessions = latest.sessions
      app.state.history = latest.history
      redraw()
    } catch (e) {
      notice(errorMessage(e))
    }
  }, 15000)

  // The dialog is reused. Escape can dismiss this review while the server
  // is recording a decision, then polling can open a different request.
  return async function decide(action: 'approve' | 'deny', id: string, choice: HTMLButtonElement) {
    const row = choice.parentElement
    const current = () => modal.open && modal.contains(choice)
    if (!row || !current() || !id || choice.disabled || deciding.has(id) || app.user.role !== 'admin') return
    deciding.add(id)
    row.ariaBusy = 'true'
    const buttons = row.querySelectorAll('button')
    for (const button of buttons) button.disabled = true
    try {
      await api(action, { id })
      if (current()) modal.close()
    } catch (e) {
      if (current()) {
        for (const button of buttons) button.disabled = false
        notice(errorMessage(e))
      }
    } finally {
      deciding.delete(id)
      row.ariaBusy = 'false'
    }
  }
}
