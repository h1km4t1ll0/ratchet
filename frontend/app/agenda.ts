import { h } from '../controls.js'
import { required } from '../dom.js'
import { tr } from '../i18n.js'
import type { Agenda } from '../types.js'
import { calendar } from './calendar.js'
import * as view from './agenda-view.js'
import type { Workspace } from './workspace.js'

type Update =
  | { action: 'done' | 'dismiss'; id: string }
  | { action: 'calendar'; events: ReturnType<typeof calendar> }
  | { action: 'settings'; semantic: boolean; mail: boolean; zone: string }

function acknowledged(req: Update, data: Agenda) {
  switch (req.action) {
    case 'done': return data.entries.some(row => row.id === req.id && row.status === 'done')
    case 'dismiss': return !data.entries.some(row => row.id === req.id)
    case 'calendar': return data.calendar === req.events.length
    case 'settings': return data.mail === req.mail && data.semantic === req.semantic && data.zone === req.zone
  }
}

// On other pages retain only a count. Keep the approval revision pinned to
// the plan the person actually reviewed, including while reading a file.
export function personalAgenda(app: Workspace, badge: () => void, mail: (button: HTMLButtonElement) => void) {
  const { modal } = app
  let root: HTMLElement | undefined, pane: HTMLElement | undefined
  let data: Agenda | undefined, listener: AbortController | undefined
  let external = false
  let ready = 0, generation = 0, reading = false, writing = false, all = false
  const allowed = () => app.user?.authenticated && app.user.role !== 'viewer' &&
    app.user.inboxAvailable === true && app.user.agendaAvailable === true &&
    !document.hidden && !document.body.classList.contains('locked')
  const visible = () => allowed() && app.page === 'inbox' && root?.isConnected && location.hash === '#/inbox'
  const current = (box: HTMLElement) => visible() && modal.open && box === pane && modal.contains(box)
  const eligible = () => app.user.radarEnabled === true && app.state.config.provider === 'codex'
  const expected = () => ({ tenant: app.user.tenant, username: app.user.username })

  function close() {
    if (pane && modal.contains(pane)) {
      if (modal.open) modal.close()
      pane.remove()
    }
    pane = undefined
  }
  function leave() {
    ++generation
    listener?.abort()
    external = false
    close()
    data = root = undefined
    reading = writing = all = false
  }
  function end() { leave(); ready = 0 }

  function show(next: Agenda, force = false) {
    ready = next.entries.filter(e => e.status === 'ready').length
    badge()
    if (!root || !visible() || !root.querySelector('.agenda-tools')) return
    if (!force && data && JSON.stringify(data) === JSON.stringify(next)) return
    const tools = required('.agenda-tools', root)
    const feed = required('.agenda-feed', root)
    const scroll = required('.scroll', root)
    const opened = new Set(Array.from(feed.querySelectorAll<HTMLElement>('[open]'), e => e.dataset.entry!))
    const initial = !data
    data = next
    tools.innerHTML = view.tools(next, ready)
    feed.innerHTML = view.feed(next, all, opened)
    if (initial && ready && !root.querySelector('.inbox-box')) scroll.scrollTop = 0
  }
  function failed() {
    if (!visible() || !root) return
    close()
    data = undefined
    const controls = root.querySelector('.agenda-tools')
    if (!controls) return
    controls.innerHTML = `<span role="alert">${h(tr('Could not update your inbox. Refresh to check what was saved.'))}</span>
      ${view.button('retry', tr('Refresh'), 'refresh')}`
    root.querySelector('.agenda-feed')?.replaceChildren()
  }
  async function refresh() {
    if (!allowed() || reading || writing || modal.open) return
    const owner = app.user, token = generation
    const active = () => allowed() && app.user === owner && generation === token && !modal.open
    reading = true
    try {
      const result = await app.api('agenda', { action: 'read', expected: expected() })
      if (!active()) return
      if (!view.valid(result)) throw Error()
      show(result)
    } catch {
      if (active()) failed()
    } finally { if (token === generation) reading = false }
  }
  async function write(req: Update) {
    if (!visible() || !data || writing || !root) return
    const revision = data.revision, owner = app.user, token = ++generation
    reading = false
    writing = true
    const target = pane || root
    for (const control of target.querySelectorAll<HTMLButtonElement>('[data-agenda],.agenda-pane input')) control.disabled = true
    try {
      const result = await app.api('agenda', { ...req, expected: expected(), revision })
      if (token !== generation || owner !== app.user || !visible()) return
      if (!view.valid(result) || result.revision === revision || !acknowledged(req, result)) throw Error()
      close()
      show(result, true)
    } catch {
      if (token === generation && owner === app.user) failed()
    } finally { if (token === generation) writing = false }
  }

  function open(action: string, id?: string) {
    if (!root || !visible() || !data || modal.open || writing) return
    const snapshot = data
    const row = snapshot.entries.find(e => e.id === id)
    if (action === 'dismiss' && !row) return
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
    const body = action === 'settings' ? view.settings(data, eligible(), zone) :
      row ? view.confirmErase(row.title) : view.importCalendar(snapshot.calendar)
    app.dialog(action === 'calendar' ? tr('Calendar') : view.title(), `<section class="agenda-pane">${body}</section>`)
    const box = required<HTMLElement>('.agenda-pane', modal)
    pane = box
    modal.addEventListener('close', () => {
      if (pane === box && !modal.open) close()
    }, { once: true })
    let events: ReturnType<typeof calendar> = []
    let fileVersion = 0
    box.onchange = async e => {
      if (!current(box) || writing || !(e.target instanceof HTMLInputElement) || e.target.type !== 'file') return
      const version = ++fileVersion, file = e.target.files?.[0]
      const preview = required('.agenda-preview', box)
      preview.replaceChildren()
      events = []
      if (!file) return
      try {
        if (file.size > 1048576) throw Error()
        const text = await file.text()
        if (!current(box) || version !== fileVersion || writing) return
        events = calendar(text)
        preview.innerHTML = view.preview(events)
      } catch {
        if (current(box) && version === fileVersion) preview.textContent = tr('Could not read this calendar.')
      }
    }
    box.onclick = e => {
      if (!current(box) || !e.isTrusted || e.detail > 1 || writing || data !== snapshot || !(e.target instanceof Element)) return
      const key = e.target.closest<HTMLButtonElement>('button[data-agenda]')?.dataset.agenda
      if (key === 'cancel') close()
      else if (key === 'save' && action === 'settings') {
        const semantic = required<HTMLInputElement>('[name=semantic]', box).checked
        const mail = required<HTMLInputElement>('[name=mail]', box).checked
        if ((semantic && !snapshot.semantic && !eligible()) || (mail && !snapshot.linked)) return
        void write({ action: 'settings', semantic, mail, zone })
      } else if (key === 'link') {
        close()
        const trigger = root?.querySelector<HTMLButtonElement>('[data-inbox=mail]')
        if (trigger) { external = true; mail(trigger) }
      } else if (key === 'remove' && action === 'calendar') {
        ++fileVersion
        events = []
        box.innerHTML = view.confirmErase(tr('Calendar') + ' · ' + snapshot.calendar)
      } else if (key === 'replace' && events.length) void write({ action: 'calendar', events })
      else if (key === 'erase' && row) void write({ action: 'dismiss', id: row.id })
      else if (key === 'erase' && action === 'calendar') void write({ action: 'calendar', events: [] })
    }
  }

  function attach(node: HTMLElement) {
    root = node
    listener = new AbortController()
    modal.addEventListener('close', () => {
      if (external && visible() && !modal.open && !pane) {
        external = false
        void refresh()
      }
    }, { signal: listener.signal })
    node.addEventListener('click', e => {
      if (!e.isTrusted || e.detail > 1 || !(e.target instanceof Element) || !visible() || writing || root !== node) return
      if (e.target.closest('[data-act=radar],[data-inbox=mail]')) external = true
      const trigger = e.target.closest<HTMLButtonElement>('button[data-agenda]')
      if (!trigger || trigger.disabled) return
      const action = trigger.dataset.agenda
      if (action === 'retry') return void refresh()
      if (!data) return
      const id = trigger.closest<HTMLElement>('[data-entry]')?.dataset.entry
      if (action === 'settings' || action === 'calendar' || action === 'dismiss') open(action, id)
      else if (action === 'done' && id && data.entries.some(row => row.id === id && row.status !== 'done')) void write({ action, id })
      else if (action === 'jump') {
        if (data.entries.length) required('.scroll', node).scrollTop = 0
        else open('settings')
      } else if (action === 'more' || action === 'less') {
        all = action === 'more'
        show(data, true)
      }
    })
  }
  return { attach, leave, end, refresh, ready: () => ready }
}
