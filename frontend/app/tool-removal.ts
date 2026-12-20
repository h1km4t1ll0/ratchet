import { tr } from '../i18n.js'
import type { Workspace } from './workspace.js'

export function toolRemoval(app: Workspace) {
  let pending = false
  return async (id: string, button?: HTMLButtonElement) => {
    const current = () => app.page === 'tool' && app.user.role === 'admin' && !app.modal.open &&
      button?.isConnected && button.dataset.id === id && app.state.custom?.includes(id)
    if (!button || pending || !current()) return
    pending = true
    button.ariaBusy = 'true'
    try {
      const review = await app.api('reviewToolRemoval', { id })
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
      if (current()) await app.render()
    } finally {
      button.removeAttribute('aria-busy')
      pending = false
    }
  }
}
