import { h } from '../controls.js'
import { required } from '../dom.js'
import { tr } from '../i18n.js'
import type { Agenda } from '../types.js'
import { calendar } from './calendar.js'
import { validRadar } from './radar.js'
import * as view from './agenda-view.js'
import type { Workspace } from './workspace.js'

type Update =
  | { action: 'disconnect' | 'erase-source'; id: string }
  | { action: 'done' | 'dismiss' | 'pause' | 'resume'; id: string }
  | { action: 'calendar'; events: ReturnType<typeof calendar> }
  | { action: 'settings'; semantic: boolean; mail: boolean; zone: string; memory?: boolean }

function acknowledged(req: Update, data: Agenda) {
  switch (req.action) {
    case 'disconnect': return data.connections?.some(link => link.id === req.id && !link.enabled)
    case 'erase-source': return data.connections?.every(link => link.id !== req.id)
    case 'pause': return data.entries.some(row => row.id === req.id && row.status === 'paused')
    case 'resume': return data.entries.some(row => row.id === req.id && (row.status === 'queued' || row.status === 'ready'))
    case 'done': return data.entries.some(row => row.id === req.id && row.status === 'done')
    case 'dismiss': return !data.entries.some(row => row.id === req.id)
    case 'calendar': return data.calendar === req.events.length
    case 'settings': return data.mail === req.mail && data.semantic === req.semantic &&
      data.zone === req.zone && data.memory === req.memory
  }
}

// On other pages retain only a count. Keep the approval revision pinned to
// the plan the person actually reviewed, including while reading a file.
export function personalAgenda(app: Workspace, badge: () => void, mail: (button: HTMLButtonElement) => void, refreshInbox: () => void) {
  const { modal } = app
  let root: HTMLElement | undefined, pane: HTMLElement | undefined
  let data: Agenda | undefined, listener: AbortController | undefined
  let external = false
  let expanded = false, lookup = 0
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
    ++lookup
    expanded = false
    listener?.abort()
    external = false
    close()
    data = root = undefined
    reading = writing = all = false
  }
  function end() { leave(); ready = 0 }

  // Only fetch the topic map on demand. A late read cannot reopen the panel,
  // repopulate another account or retain evidence after consent is revoked.
  async function interests(open: boolean, scroll = false) {
    const token = ++lookup
    if (!root || !visible()) return
    const panel = root.querySelector<HTMLElement>('#agenda-interests')
    if (!panel) return
    expanded = open && data?.memory !== undefined
    root.querySelector('[data-agenda=interests]')?.setAttribute('aria-expanded', String(expanded))
    panel.hidden = !expanded
    panel.replaceChildren()
    if (!expanded) return
    if (scroll) required('.scroll', root).scrollTop = 0
    const owner = app.user
    const active = () => token === lookup && visible() && app.user === owner && panel.isConnected
    panel.innerHTML = `<span role="status">${h(tr('Loading…'))}</span>`
    try {
      const profile = await app.api('radar', { action: 'read', expected: expected() })
      if (!active() || !data) return
      if (!validRadar(profile)) throw Error()
      owner.radarInstant = profile.instant === true
      panel.innerHTML = view.interests(data, profile)
    } catch {
      if (active()) panel.innerHTML = `<span role="alert">${h(tr('Could not refresh Radar. Try again.'))}</span>
        ${view.button('reload', tr('Refresh'), 'refresh')}`
    }
  }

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
    tools.innerHTML = view.tools(next, ready, expanded)
    feed.innerHTML = view.feed(next, all, opened)
    if (initial && ready && !root.querySelector('.inbox-box')) scroll.scrollTop = 0
    if (expanded) void interests(true)
  }
  function failed() {
    if (!visible() || !root) return
    close()
    void interests(false)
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
    const revision = data.revision, owner = app.user, token = ++generation, memory = data.memory
    reading = false
    writing = true
    const target = pane || root
    for (const control of target.querySelectorAll<HTMLButtonElement>('[data-agenda],.agenda-pane input')) control.disabled = true
    try {
      const result = await app.api('agenda', { ...req, expected: expected(), revision })
      if (token !== generation || owner !== app.user || !visible()) return
      if (!view.valid(result) || result.revision === revision || !acknowledged(req, result)) throw Error()
      close()
      if (req.action === 'settings' && result.memory && !memory) expanded = true
      show(result, true)
      if (result.memory !== memory) {
        if (result.memory) required('.scroll', root).scrollTop = 0
        refreshInbox()
      }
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
    let decision: Update | undefined
    const body = action === 'connections' ? view.connections(snapshot.connections || []) :
      action === 'settings' ? view.settings(data, eligible(), zone) :
      row ? view.confirmErase(row.title) : view.importCalendar(snapshot.calendar)
    const title = action === 'connections' ? tr('Account sync') : action === 'calendar' ? tr('Calendar') : view.title()
    app.dialog(title, `<section class="agenda-pane">${body}</section>`)
    const box = required<HTMLElement>('.agenda-pane', modal)
    pane = box
    modal.addEventListener('close', () => {
      if (pane === box && !modal.open) close()
    }, { once: true })
    let events: ReturnType<typeof calendar> = []
    let fileVersion = 0
    let remembered = snapshot.memory
    box.onchange = async e => {
      if (!current(box) || writing || !(e.target instanceof HTMLInputElement)) return
      if (e.target.name === 'semantic' && snapshot.memory !== undefined) {
        const memory = required<HTMLInputElement>('[name=memory]', box)
        if (!e.target.checked) remembered = memory.checked
        memory.checked = e.target.checked && !!remembered
        memory.disabled = !e.target.checked || !eligible() && !snapshot.memory
      }
      if (e.target.type !== 'file') return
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
      else if (action === 'connections' && (key === 'disconnect' || key === 'erase-source')) {
        const id = e.target.closest<HTMLElement>('[data-source]')?.dataset.source
        const link = snapshot.connections?.find(item => item.id === id)
        if (!link || (key === 'disconnect' && !link.enabled)) return
        decision = { action: key, id: link.id }
        box.innerHTML = view.confirmSource(link, key === 'erase-source')
        required('[data-agenda=cancel]', box).focus()
      } else if (action === 'connections' && key === 'confirm-source' && decision) void write(decision)
      else if (key === 'save' && action === 'settings') {
        const semantic = required<HTMLInputElement>('[name=semantic]', box).checked
        const mail = required<HTMLInputElement>('[name=mail]', box).checked
        if ((semantic && !snapshot.semantic && !eligible()) || (mail && !snapshot.linked)) return
        const memory = snapshot.memory !== undefined && required<HTMLInputElement>('[name=memory]', box).checked
        if (memory && (!semantic || !snapshot.memory && !eligible())) return
        void write({ action: 'settings', semantic, mail, zone, ...(snapshot.memory === undefined ? {} : { memory }) })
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
        void refresh().then(() => { if (expanded && root === node) void interests(true) })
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
      if ((action === 'pause' || action === 'resume') && id) {
        const row = data.entries.find(entry => entry.id === id)
        if (row && view.control(row) === action) void write({ action, id })
        return
      }
      if (action === 'interests' || action === 'reload') void interests(action === 'reload' || !expanded, true)
      else if (action === 'learn') open('settings')
      else if (action === 'connections' && data.connections) open('connections')
      else if (action === 'settings' || action === 'calendar' || action === 'dismiss') open(action, id)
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
