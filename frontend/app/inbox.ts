import { h } from '../controls.js'
import { required } from '../dom.js'
import { tr } from '../i18n.js'
import type { Inbox, InboxMessage, User } from '../types.js'
import { observeInbox } from './inbox-focus.js'
import { composer, delivery, empty, preferences, shell, validInbox } from './inbox-view.js'
import { personalAgenda } from './agenda.js'
import { mailSettings } from './mail.js'
import type { Workspace } from './workspace.js'

type Mutation =
  | { action: 'open' | 'expose'; id: string }
  | { action: 'vote'; id: string; vote: 1 | -1 }
  | { action: 'reply'; id: string; revision: string; input: string; nonce: string; codex?: true }
  | { action: 'passive'; enabled: boolean; revision: string }

function acknowledged(req: Mutation, data: Inbox) {
  if (req.action === 'passive') return data.passive === req.enabled && data.revision !== req.revision
  const row = data.messages.find(m => m.id === req.id)
  if (!row) return false
  if (req.action === 'vote') return row.vote === req.vote
  if (req.action === 'reply') return data.revision !== req.revision && row.replies.at(-1)?.input === req.input
  return req.action === 'open' ? row.opened : row.seen
}

// Private replies have their own route, API, input and owner. No message or
// draft from this page is appended to the workspace thread or its history.
export type InboxTrace = Pick<InboxMessage, 'item' | 'created' | 'title' | 'site'>
export function personalInbox(app: Workspace, trace: (target: InboxTrace) => void) {
  const mail = mailSettings(app)
  const agenda = personalAgenda(app, badge, mail.open, refresh)
  let owner: User | undefined
  let root: HTMLElement | undefined
  let data: Inbox | undefined
  let unwatch: (() => void) | undefined
  let unread = 0, generation = 0, step = 0, last = 0
  let reading = false, writing = 0, reconcile = false
  const enabled = () => !!owner && owner === app.user && owner.authenticated && owner.role !== 'viewer' &&
    owner.inboxAvailable === true && !document.body.classList.contains('locked')
  const visible = () => enabled() && app.page === 'inbox' && location.hash === '#/inbox' &&
    !!root?.isConnected && !document.hidden
  function badge() {
    const count = document.querySelector<HTMLElement>('#rail .inbox-link b')
    if (!count) return
    const total = unread + agenda.ready()
    count.hidden = !total
    count.textContent = total ? String(total) : ''
  }
  function stop() {
    unwatch?.()
    unwatch = undefined
  }
  function leave() {
    ++generation
    agenda.leave()
    reading = false
    writing = 0
    reconcile = false
    data = undefined
    stop()
    root?.remove()
    root = undefined
  }
  function end() {
    leave()
    mail.end()
    agenda.end()
    owner = undefined
    unread = 0
    badge()
  }
  function fail() {
    if (!visible() || !root) return
    stop()
    data = undefined
    root.innerHTML = `<div class="inbox-empty" role="alert">
      <p>${h(tr('Could not update your inbox. Refresh to check what was saved.'))}</p>
      <button class="secondary" type="button" data-inbox="retry">${h(tr('Refresh'))}</button></div>`
  }
  function select(row?: InboxMessage) {
    if (!root) return
    const box = required('.inbox-compose', root)
    if (!row) { box.replaceChildren(); return }
    if (box.querySelector<HTMLElement>('[data-reply]')?.dataset.reply !== row.id)
      box.innerHTML = composer(row, app.state.config.provider === 'codex')
    required<HTMLTextAreaElement>('textarea', box).focus({ preventScroll: true })
    root.querySelector(`article[data-delivery="${row.id}"]`)?.scrollIntoView({ block: 'nearest' })
  }

  function display(next: Inbox, req?: Mutation) {
    unread = next.messages.filter(row => !row.seen).length
    badge()
    if (!root || !visible()) return
    const previous = data
    data = next
    const opts = required('.inbox-options', root)
    if (previous?.passive !== next.passive) opts.innerHTML = preferences(next.passive)
    const feed = required('.inbox-thread', root)
    const scroll = required('.scroll', root)
    const atBottom = !previous || scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop < 50
    const reply = root.querySelector<HTMLElement>('[data-reply]')?.dataset.reply
    if (req?.action === 'reply' || reply && !next.messages.some(row => row.id === reply && row.replies.length < 10)) select()
    // Opening a link and reading a card must not reset the visibility
    // clock of other cards, scroll the page or discard a private draft.
    const same = previous && previous.passive === next.passive && previous.messages.length === next.messages.length &&
      next.messages.every((m, i) => {
        const old = previous.messages[i]
        return m.id === old.id && m.vote === old.vote && m.replies.length === old.replies.length &&
          JSON.stringify(m.context) === JSON.stringify(old.context)
      })
    if (same) {
      for (const row of next.messages) {
        const article = root.querySelector<HTMLElement>(`[data-delivery="${row.id}"]`)
        if (!article) continue
        article.dataset.seen = String(row.seen)
        article.dataset.opened = String(row.opened)
        if (row.seen) article.querySelector('[data-exposure]')?.removeAttribute('data-exposure')
      }
      return
    }
    const opened = new Set([...feed.querySelectorAll<HTMLElement>('article:has(details[open])')].map(a => a.dataset.delivery))
    stop()
    feed.innerHTML = next.messages.length ? next.messages.slice().reverse().map(delivery).join('') : empty()
    for (const article of feed.querySelectorAll<HTMLElement>('article')) {
      if (opened.has(article.dataset.delivery)) required<HTMLDetailsElement>('details', article).open = true
    }
    if (req?.action === 'reply') {
      root.querySelector(`[data-delivery="${req.id}"] .inbox-answer:last-child`)?.scrollIntoView({ block: 'nearest' })
    } else if (atBottom && (previous || !agenda.ready())) scroll.scrollTop = scroll.scrollHeight
    unwatch = observeInbox(root, id => {
      if (visible() && id && data?.messages.some(row => row.id === id && !row.seen))
        void write({ action: 'expose', id })
    })
  }
  async function refresh(includeAgenda = true) {
    if (!owner || !enabled() || document.hidden || reading || writing ||
        (app.page === 'inbox' && !root?.querySelector('.inbox-thread'))) return
    if (includeAgenda) void agenda.refresh()
    const token = generation, request = ++step
    const expected = { tenant: owner.tenant, username: owner.username }
    reading = true
    try {
      const result = await app.api('inbox', { expected, action: 'read' })
      if (token !== generation || request !== step || !enabled() || document.hidden) return
      if (!validInbox(result)) throw Error()
      display(result)
    } catch {
      if (token === generation && request === step) fail()
    } finally { if (token === generation) reading = false }
  }
  async function write(req: Mutation) {
    if (!owner || !visible() || !data || !root) return
    const exclusive = req.action !== 'open' && req.action !== 'expose'
    if (exclusive && root.ariaBusy === 'true') return
    const token = generation, request = ++step
    const expected = { tenant: owner.tenant, username: owner.username }
    const shell = root
    if (writing) reconcile = true
    if (exclusive) {
      shell.ariaBusy = 'true'
      for (const field of shell.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('.inbox-box input,textarea')) field.disabled = true
    }
    writing++
    try {
      const result = await app.api('inbox', { expected, ...req })
      if (token !== generation || !visible()) return
      if (!validInbox(result) || !acknowledged(req, result)) throw Error()
      if (request > last || exclusive) {
        last = Math.max(last, request)
        display(result, req)
      }
    } catch {
      if (token === generation) fail()
    } finally {
      if (token === generation) {
        writing--
        // Clicks, replies and impressions can finish in a different order
        // from their commits. Re-read once, without replaying any mutation.
        if (!writing && reconcile && data) {
          reconcile = false
          void refresh()
        }
        if (exclusive) {
          shell.removeAttribute('aria-busy')
          for (const field of shell.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('.inbox-box input,textarea')) field.disabled = false
        }
      }
    }
  }
  function send() {
    if (!root || !data || root.ariaBusy === 'true') return
    const box = root.querySelector<HTMLElement>('[data-reply]')
    const row = data.messages.find(m => m.id === box?.dataset.reply)
    if (!box || !row || row.replies.length >= 10) return
    const input = required<HTMLTextAreaElement>('textarea', box).value.trim()
    if (!input || [...input].length > 500) return
    const opt = box.querySelector<HTMLInputElement>('[data-codex]')
    const codex = opt?.checked && app.state.config.provider === 'codex'
    if (opt) opt.checked = false
    void write({ action: 'reply', id: row.id, input, nonce: crypto.randomUUID(), revision: data.revision,
      ...(codex ? { codex: true } : {}) })
  }
  function click(e: MouseEvent) {
    if (!visible() || !e.isTrusted || !(e.target instanceof Element) || !root || e.detail > 1) return
    const button = e.target.closest<HTMLButtonElement>('button[data-inbox]')
    const action = button?.dataset.inbox
    if (action === 'retry') { paint(); return }
    if (action === 'mail' && button) { mail.open(button); return }
    if (!data) return
    const id = e.target.closest<HTMLElement>('article')?.dataset.delivery
    const row = data.messages.find(m => m.id === id)
    if (row && e.target.closest('a.radar-result') && (e.button === 0 || e.button === 1)) {
      if (!row.opened) void write({ action: 'open', id: row.id })
      return
    }
    if (!button || button.disabled || root.ariaBusy === 'true' || e.button !== 0) return
    if (action === 'preferences') {
      const pane = required('.inbox-options', root)
      pane.hidden = !pane.hidden
      button.ariaExpanded = String(!pane.hidden)
    } else if (action === 'passive') void write({ action, enabled: !data.passive, revision: data.revision })
    else if (action === 'cancel') select()
    else if (action === 'send') send()
    else if (row && action === 'trace' && !app.modal.open)
      trace({ item: row.item, created: row.created, title: row.title, site: row.site })
    else if (row && action === 'reply') select(row)
    else if (row && !row.vote && (action === 'up' || action === 'down'))
      void write({ action: 'vote', id: row.id, vote: action === 'up' ? 1 : -1 })
  }
  function paint() {
    leave()
    const view = required('#view')
    view.innerHTML = shell(mail.button(), app.user.agendaAvailable === true)
    root = required<HTMLElement>('#inbox', view)
    root.onclick = root.onauxclick = click
    if (app.user.agendaAvailable === true) agenda.attach(root)
    root.onkeydown = e => {
      if (e.isTrusted && !e.isComposing && e.target instanceof HTMLTextAreaElement && e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault()
        if (!e.repeat) send()
      }
    }
    void refresh()
  }
  function start() {
    if (app.user.role === 'viewer' || app.user.inboxAvailable !== true) return
    owner = app.user
    void refresh()
  }
  document.addEventListener('visibilitychange', () => {
    if (!owner || !enabled()) return
    if (document.hidden) {
      leave()
      agenda.end()
      unread = 0
      badge()
    } else if (app.page === 'inbox') paint()
    else void refresh()
  })
  let tick = 0
  window.setInterval(() => {
    if (++tick % 3 === 0) void refresh()
    else if (owner?.radarInstant && visible() && !app.modal.open) void refresh(false)
  }, 10000)
  return { start, refresh, badge, paint, leave, end }
}
