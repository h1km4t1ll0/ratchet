import { installedRun } from '../chat/local.js'
import { tr } from '../i18n.js'
import type { Commands, Workspace } from './workspace.js'

export function toolRemoval(app: Workspace): Commands {
  let pending = false

  async function remove(id: string, button: HTMLButtonElement, sameView: () => boolean, receipt?: string) {
    const current = () => app.user.role === 'admin' && !app.pending && !app.modal.open &&
      button.isConnected && !button.closest('[inert]') && app.state.custom?.includes(id) && sameView()
    if (pending || !current()) return
    pending = true
    button.ariaBusy = 'true'
    try {
      const review = receipt
        ? await app.api('reviewRunRemoval', { id, receipt })
        : await app.api('reviewToolRemoval', { id })
      if (!current()) return
      if (!review || review.id !== id || typeof review.generation !== 'string' ||
          !/^[0-9a-f]{32}$/.test(review.generation) || typeof review.reports !== 'string') {
        return app.notice(tr('Ratchet server unavailable'))
      }
      const jobs = review.reports ? review.reports.split(',') : []
      if (jobs.length > 64 || jobs.some((job, i) => !/^local-[0-9a-f]{32}$/.test(job) || (i > 0 && jobs[i - 1] >= job))) {
        return app.notice(tr('Ratchet server unavailable'))
      }
      // Never replace a stale review, retry the write or put job IDs in markup.
      const question = tr('Delete tool?') + '\n' + id + '\n\n' + tr('Reports that will stop') + ' · ' + jobs.length
      if (!confirm(question) || !current()) return
      await app.api('deleteTool', { id, generation: review.generation, reports: review.reports, decision: 'delete' })
      if (current()) {
        await app.render()
        app.notice(tr('Tool removed') + ' · ' + id)
      }
    } finally {
      button.removeAttribute('aria-busy')
      pending = false
    }
  }

  return {
    deleteTool(id, button) {
      if (!button) return
      return remove(id, button, () => app.page === 'tool' && button.dataset.id === id)
    },
    deleteSavedTool(key, button) {
      if (!button || !/^(?:0|[1-9]\d*)$/.test(key)) return
      const step = Number(key)
      const chat = app.chatId
      const messages = app.messages
      const run = installedRun(messages, step)
      if (!run) return
      const sameView = () => app.page === 'chat' && app.chatId === chat && app.messages === messages &&
        button.dataset.id === key && button.closest('.saved-run')?.querySelector('.proof-info code')?.textContent === run.proof
      return remove(run.id, button, sameView, run.receipt)
    },
  }
}
