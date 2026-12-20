import { errorMessage } from '../dom.js'
import { tr } from '../i18n.js'
import { preview, reviewable } from '../chat/markdown.js'
import { button } from '../controls.js'
import type { Workspace } from './workspace.js'
import { find as $ } from '../dom.js'

// Poll approvals during a run and due reports only while idle.
export function watch(app: Workspace, redraw: () => void) {
  const { api, dialog, modal, notice, render } = app
  let polling = false
  setInterval(async () => {
    if (polling || !app.user?.authenticated || modal.open || !(app.pending || app.state?.busy)) return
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
      if (!req || modal.open) return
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
      !app.state.jobs.some((j) => j.next > 0 && j.next <= Date.now())
    )
      return
    try {
      const previous = app.state,
        latest = await api('state')
      if (app.state !== previous || latest.busy || app.pending || modal.open) return
      if (!latest.jobs.every((j) => !j.next || j.next > Date.now())) return
      if (app.page === 'clock' && !$('.hex-request')) return render()
      if (app.page === 'chat' && app.state.jobs.some((j) => 'job-' + j.id === app.chatId)) return render()
      app.state.jobs = latest.jobs
      app.state.sessions = latest.sessions
      app.state.history = latest.history
      redraw()
    } catch (e) {
      notice(errorMessage(e))
    }
  }, 15000)
}
