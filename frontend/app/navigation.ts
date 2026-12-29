import { errorMessage, find as $, required } from '../dom.js'
import { route, locationFor } from '../inside.js'
import { tr } from '../i18n.js'
import type { Workspace, Action } from './workspace.js'

// The rail and toolbar survive a refresh, but their buttons are replaced.
// Follow the same classes used by menu clicks, Escape and route changes.
function bindSidebar(app: Workspace, action: Action) {
  const rail = required('#rail'), top = required('#top'), main = required('main')
  const mobile = matchMedia('(max-width: 800px)')
  const modifier = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl'
  const classes = document.body.classList
  required('#veil').tabIndex = -1
  let drawer = false
  let focused: HTMLElement | null = null
  let previous: { page: string; user: Workspace['user']; links: HTMLDetailsElement | null } | undefined
  document.addEventListener('focusin', e => {
    focused = e.target instanceof HTMLElement && rail.contains(e.target) ? e.target : null
  })

  function sync() {
    const locked = classes.contains('locked')
    if ((locked || !mobile.matches) && classes.contains('open')) classes.remove('open')
    const overlay = classes.contains('open')
    const expanded = !locked && (mobile.matches ? overlay : !classes.contains('closed'))
    const inside = rail.contains(document.activeElement)
    rail.inert = !expanded
    main.inert = overlay
    rail.setAttribute('role', overlay ? 'dialog' : 'navigation')
    rail.ariaLabel = tr('Menu')
    if (overlay) rail.setAttribute('aria-modal', 'true')
    else rail.removeAttribute('aria-modal')
    const menu = $('#top [data-act=menu]')
    if (menu) {
      menu.setAttribute('aria-controls', rail.id)
      menu.setAttribute('aria-expanded', String(expanded))
      menu.setAttribute('aria-keyshortcuts', 'Control+B Meta+B')
      menu.ariaLabel = expanded ? tr('Close menu') : tr('Menu')
      menu.title = menu.ariaLabel + ' · ' + modifier + ' B'
    }
    const title = $('#top > .clip')
    if (title) title.title = title.textContent ?? ''
    const next = $('#rail .new')
    if (next) {
      next.setAttribute('aria-keyshortcuts', 'Control+K Meta+K')
      next.ariaLabel = tr('New chat')
      required('kbd', next).textContent = modifier + ' K'
    }
    const current = app.page === 'access' ? $('#rail .account') : $('#rail .active')
    current?.setAttribute('aria-current', 'page')
    const links = $<HTMLDetailsElement>('#rail .agent-nav')
    // A background task can refresh the entire rail while someone is
    // navigating it by keyboard. Never carry focus across accounts or pages.
    if (previous && previous.page === app.page && previous.user === app.user) {
      if (links && previous.links && previous.links !== links) links.open = previous.links.open
      const old = focused
      if (expanded && old && !old.isConnected && document.activeElement === document.body) {
        const replacement = [...rail.querySelectorAll<HTMLElement>('button, summary')].find(item =>
          item.tagName === old.tagName && item.dataset.act === old.dataset.act && item.dataset.id === old.dataset.id)
        replacement?.focus({ preventScroll: true })
      }
    }
    if (!expanded || !focused?.isConnected) focused = null
    previous = locked ? undefined : { links, page: app.page, user: app.user }

    if (overlay && (!drawer || document.activeElement === document.body))
      $('#rail [data-act=menu]')?.focus()
    else if (!locked && !overlay && (drawer || (!expanded && inside)))
      menu?.focus({ preventScroll: true })
    drawer = overlay
  }
  const observer = new MutationObserver(sync)
  observer.observe(document.body, { attributeFilter: ['class'] })
  observer.observe(rail, { childList: true })
  observer.observe(top, { childList: true })
  mobile.addEventListener('change', sync)
  sync()

  document.addEventListener('keydown', e => {
    if (e.defaultPrevented || e.isComposing || app.modal.open || $('#developPanel:modal') || classes.contains('locked')) return
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.code === 'KeyB') {
      if (e.target instanceof HTMLElement && e.target.isContentEditable) return
      e.preventDefault()
      if (!e.repeat) action('menu').catch(err => app.notice(errorMessage(err)))
    }
    if (!drawer || e.key !== 'Tab') return
    const first = $('#rail [data-act=menu]'), last = $('#rail .account')
    if (document.activeElement === (e.shiftKey ? first : last)) {
      e.preventDefault()
      const target = e.shiftKey ? last : first
      target?.focus()
    }
  })
}

export function navigation(app: Workspace, action: Action, editJob: (id: string) => void,
  missions: { invite(digest: string): void; close(): void }) {
  bindSidebar(app, action)
  const { render, modal, notice } = app
  let routing = false
  async function follow(): Promise<void> {
    if (!app.user?.authenticated) return
    if (app.pending) {
      history.replaceState(null, '', locationFor(app.page, app.chatId))
      return notice(tr('Finish the current task first'))
    }
    const fragment = location.hash, user = app.user
    const parsed = route(fragment)
    const target = parsed?.page || (app.user.role === 'viewer' ? 'history' : 'chat')
    const key = parsed?.key
    routing = true
    try {
      if (target === 'chat' && key && key !== app.chatId) await action('open', key)
      else await render(target)
      if (fragment !== location.hash || user !== app.user) return
      if (app.page !== target) {
        history.replaceState(null, '', locationFor(app.page, app.chatId))
        return notice(tr('Administrator privileges required'))
      }
      if (parsed?.mission && app.chatId === key) {
        if (app.user.role !== 'admin') return notice(tr('Administrator privileges required'))
        return missions.invite(parsed.mission)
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
      if (target === 'chat' && key && key !== app.chatId && fragment === location.hash && user === app.user && $('#compose'))
        history.replaceState(null, '', locationFor(app.page, app.chatId))
      throw err
    } finally {
      routing = false
    }
  }
  window.addEventListener('hashchange', () => {
    // Even in the same chat a different fragment invalidates the old status read.
    if (!app.pending) missions.close()
    follow().catch((e) => notice(errorMessage(e)))
  })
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
