import { errorMessage } from '../dom.js'
import { route, locationFor } from '../inside.js'
import { tr } from '../i18n.js'
import type { Workspace, Action } from './workspace.js'
import { find as $ } from '../dom.js'

export function navigation(app: Workspace, action: Action, editJob: (id: string) => void) {
  const { render, modal, notice } = app
  let routing = false
  async function follow(): Promise<void> {
    if (!app.user?.authenticated) return
    if (app.pending) {
      history.replaceState(null, '', locationFor(app.page, app.chatId))
      return notice(tr('Finish the current task first'))
    }
    const parsed = route(location.hash)
    const target = parsed?.page || (app.user.role === 'viewer' ? 'history' : 'chat')
    const key = parsed?.key
    routing = true
    try {
      if (target === 'chat' && key && key !== app.chatId) await action('open', key)
      else await render(target)
      if (app.page !== target) {
        history.replaceState(null, '', locationFor(app.page, app.chatId))
        return notice(tr('Administrator privileges required'))
      }
      if (!parsed) history.replaceState(null, '', locationFor(app.page, app.chatId))
      if (!key || target === 'chat') return
      const row =
        target === 'clock'
          ? document.querySelector(`article[data-job="${key}"]`)
          : document.querySelector(`[data-act="copyLink"][data-id="${location.hash}"]`)?.closest('.item, .saved-skill')
      if (!row) return notice(tr('Item not found'))
      row.classList.add('target')
      row.scrollIntoView({ block: 'center' })
      if (target === 'skill') {
        await action('skillForm', key)
        return
      }
      const inspector = row.querySelector<HTMLButtonElement>('[data-act=inspectTool]')
      if (target === 'tool' && inspector) await action('inspectTool', key, inspector)
      if (target === 'clock' && app.state.jobs.find((j) => j.id === key)?.script) {
        editJob(key)
        const area = modal.querySelector('[name=script]')
        if (area) area.closest('details')!.open = true
      }
    } catch (err) {
      // A hash change updates the URL before the requested messages arrive.
      // Restore the visible chat on failure without replacing a newer route.
      if (target === 'chat' && key && key !== app.chatId && route(location.hash)?.key === key && $('#compose'))
        history.replaceState(null, '', locationFor(app.page, app.chatId))
      throw err
    } finally {
      routing = false
    }
  }
  window.addEventListener('hashchange', () => follow().catch((e) => notice(errorMessage(e))))
  document.addEventListener('click', (e) => {
    if (!(e.target instanceof Element)) return
    const a = e.target.closest<HTMLAnchorElement>('a.deep-link')
    if (a && a.hash === location.hash && !e.metaKey && !e.ctrlKey) {
      e.preventDefault()
      follow().catch((e) => notice(errorMessage(e)))
    }
  })
  modal.addEventListener('close', () => {
    if (
      !routing &&
      !modal.open &&
      ['skill', 'clock'].includes(app.page) &&
      route(location.hash)?.page === app.page &&
      route(location.hash)?.key
    )
      history.replaceState(null, '', locationFor(app.page, app.chatId))
  })

  return { follow, get routing() { return routing } }
}
