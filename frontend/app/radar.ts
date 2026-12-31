import { icon } from '../art.js'
import { date, h } from '../controls.js'
import { required } from '../dom.js'
import { tr } from '../i18n.js'
import type { Radar, RadarItem, User } from '../types.js'
import type { Workspace } from './workspace.js'

type Write = 'enable' | 'dismiss' | 'seen' | 'reset'
type Request = { action: 'read' } | { action: Write; revision: string; item?: string }

const uuid = (value: string) => typeof value === 'string' &&
  /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value)

function valid(profile: Radar) {
  if (!profile || !uuid(profile.revision) || typeof profile.enabled !== 'boolean' ||
      !Array.isArray(profile.items) || (!profile.enabled && profile.items.length) ||
      new Set(profile.items.map(item => item.id)).size !== profile.items.length) return false
  return profile.items.every(item =>
    ((item.firstSource === undefined && item.firstChat === undefined && item.firstCreated === undefined) ||
      (typeof item.firstSource === 'string' && typeof item.firstChat === 'string' &&
        /^[a-zA-Z0-9_-]{1,64}$/.test(item.firstChat) && typeof item.firstCreated === 'number' &&
        Number.isSafeInteger(item.firstCreated) && item.firstCreated >= 0)) &&
    uuid(item.id) && typeof item.chat === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(item.chat) &&
    [item.source, item.query, item.topic, item.title, item.url, item.reason].every(x => typeof x === 'string') &&
    [item.created, item.checked].every(v => Number.isSafeInteger(v) && v >= 0) &&
    typeof item.seen === 'boolean' && (item.status === 'watching' || item.status === 'found' || item.status === 'noticed'))
}

const linked = (item: RadarItem) => item.status === 'found' &&
  /^https:\/\/news\.ycombinator\.com\/item\?id=[1-9]\d*$/.exec(item.url)?.[0] === item.url
const unread = (item: RadarItem) => linked(item) && !item.seen
const label = (item: RadarItem) => item.status === 'noticed' ? tr('One mention') : item.status === 'watching' ? tr('Watching') :
  item.seen ? 'Hacker News' : tr('New match')
const button = (action: string, text: string, glyph: string, style = 'quiet') =>
  `<button type="button" class="${style}" data-radar="${action}">${icon(glyph, 16)}${h(text)}</button>`

// Draw the evidence from the private account response. Never treat a stored
// excerpt or a public headline as Markdown, a command or a navigation target.
function source(text: string, chat: string, created: number) {
  return `<blockquote dir="auto">${h(text)}</blockquote>
    <div class="radar-origin">
      <a class="deep-link radar-source" href="#/chats/${h(chat)}">${h(tr('Open source chat'))}${icon('right', 14)}</a>
      <time>${h(date(created))}</time>
    </div>`
}

function map(item: RadarItem) {
  const match = linked(item)
  return `<section class="radar-map">
    <div class="radar-branch">
      <div class="radar-node">
        <b>${icon('chat', 16)}${h(tr('Your message'))}</b>
        ${item.firstSource && item.firstChat && item.firstCreated !== undefined ?
          source(item.firstSource, item.firstChat, item.firstCreated) : ''}
        ${source(item.source, item.chat, item.created)}
      </div>
      <div class="radar-node radar-interest">
        <b>${icon('orbit', 16)}${h(tr('Detected interest'))}</b>
        <h3 dir="auto">${h(item.topic)}</h3>
      </div>
    </div>
    ${item.status === 'noticed' ? `<div class="radar-node radar-hint">
      <b>${icon('chat', 16)}${h(tr('One mention'))}</b>
      <p>${h(tr('Hex will watch this topic if you bring it up again within seven days.'))}</p>
    </div>` : `<div class="radar-node radar-watch">
      <b>${icon('search', 16)}${h(tr('Search Hacker News for'))}</b>
      <strong dir="auto">${h(item.query)}</strong>
      <small>${item.checked ? h(tr('Last checked')) + ' · ' + h(date(item.checked)) : h(tr('Waiting for the first check'))}</small>
    </div>`}
    ${match ? `<div class="radar-node radar-hit">
      <b>${icon('bolt', 16)}${h(label(item))}</b>
      <a class="radar-result" href="${h(item.url)}" rel="noopener noreferrer" target="_blank">
        <span dir="auto">${h(item.title)}</span>${icon('expand', 15)}
      </a>
      ${item.reason ? `<div class="radar-reason">${h(tr('Why this matched'))}</div><p dir="auto">${h(item.reason)}</p>` : ''}
    </div>` : ''}
    <div class="radar-controls">
      ${unread(item) && match ? button('seen', tr('Mark as read'), 'check', 'secondary') : ''}
      ${button('dismiss', tr('Forget topic'), 'trash')}
    </div>
  </section>`
}

function topics(items: RadarItem[], current?: RadarItem) {
  if (!current) return `<p class="radar-empty">${icon('chat', 22)}${h(tr('Talk about a topic in chat to start tracking it.'))}</p>`
  return `<div class="radar-body"><section class="radar-list">
    <h3>${h(tr('Interests'))}<small>${items.length}</small></h3>
    <div class="radar-topics">${items.map(row =>
      `<button type="button" data-radar="topic" data-item="${h(row.id)}" aria-pressed="${row.id === current.id}"
        data-new="${unread(row)}">
        <span dir="auto">${h(row.topic)}</span><small>${h(label(row))}</small>
      </button>`).join('')}</div>
    </section>${map(current)}</div>`
}

function intro() {
  return `<div class="radar-intro">
    <div class="radar-emblem">${icon('orbit', 32)}</div>
    <h3>${h(tr('Follow your interests'))}</h3>
    <p>${h(tr('Hex checks Hacker News for interests you mention or ask about twice in new messages.'))}</p>
    <p>${h(tr('Matching runs locally without a model. Your searches stay private. Alerts appear here.'))}</p>
    ${button('enable', tr('Turn on Radar'), 'play', 'primary')}
  </div>`
}

function confirmErase(topic: boolean) {
  const question = topic ? tr('Forget this topic and its matches?') : tr('Erase all tracked topics, excerpts and matches?')
  const description = topic ? tr('Hex keeps a fingerprint to avoid suggesting the same topic again.') : ''
  return `<div class="radar-confirm">
    <h3>${h(question)}</h3>${description ? `<p>${h(description)}</p>` : ''}
    <div class="radar-controls">${button('cancel', tr('Cancel'), 'close', 'secondary')}
      ${button('confirm', topic ? tr('Forget topic') : tr('Turn off and erase Radar'), 'trash', 'secondary danger')}
    </div>
  </div>`
}

const triggerSelector = '#top [data-act="radar"]'

export function personalRadar(app: Workspace) {
  const { modal } = app
  let owner: User | undefined
  let enabled = false, unreadId = '', generation = 0, checking = false, toastTimer = 0
  let visibility = 0
  let writing: Promise<Radar> | undefined

  const active = () => owner && app.user === owner && owner.authenticated && owner.role !== 'viewer' &&
    !document.body.classList.contains('locked')
  const notice = () => document.querySelector('.radar-notice')
  function hide() {
    clearTimeout(toastTimer)
    notice()?.remove()
  }
  function mark() {
    const trigger = document.querySelector<HTMLButtonElement>(triggerSelector)
    if (!trigger) return
    trigger.dataset.unseen = String(!!unreadId)
    trigger.title = trigger.ariaLabel = unreadId ? tr('Hex found a match') : tr('Hex Radar')
  }
  function paint() {
    if (app.page !== 'chat') hide()
    if (app.page !== 'chat' || app.user.role === 'viewer') return
    required('#top .online').insertAdjacentHTML('beforebegin',
      `<button type="button" class="icon" data-act="radar" aria-haspopup="dialog">${icon('orbit', 19)}</button>`)
    mark()
  }
  function update(profile: Radar, announce: boolean) {
    enabled = profile.enabled
    if (owner) owner.radarEnabled = enabled
    const item = profile.items.find(unread)
    const id = item?.id || ''
    const fresh = id && unreadId !== id
    unreadId = id
    mark()
    if (!id) hide()
    if (!item || !fresh || !announce || app.page !== 'chat' || document.hidden || modal.open) return
    hide()
    // Keep the notification outside the thread and the workspace state.
    required('main').insertAdjacentHTML('beforeend',
      `<div class="radar-notice" role="status"><button type="button" data-act="radar">
        ${icon('orbit', 20)}<span><b>${h(tr('Hex found a match'))}</b>
        <span class="radar-preview"><strong dir="auto">${h(item.topic)}</strong> · <bdi>${h(item.title)}</bdi></span>
        </span>${icon('right', 16)}</button></div>`)
    toastTimer = window.setTimeout(hide, 12000)
  }
  async function request(account: User, body: Request) {
    const expected = { tenant: account.tenant, username: account.username }
    const result = await app.api('radar', { ...body, expected })
    if (!valid(result) || (body.action !== 'read' && (body.revision === result.revision ||
      result.enabled !== (body.action !== 'reset')))) throw Error()
    return result
  }
  async function poll() {
    if (!owner || !active() || !enabled || app.page !== 'chat' || document.hidden ||
        checking || writing || modal.open || document.querySelector('#developPanel:modal')) return
    const token = generation, visible = visibility
    checking = true
    try {
      const result = await request(owner, { action: 'read' })
      if (token === generation && visible === visibility && active() && !document.hidden && !modal.open)
        update(result, true)
    } catch {
      // Preserve the last known badge on transient failures. The dialog
      // requires a fresh read before it can reveal evidence or accept edits.
    } finally { checking = false }
  }
  function end() {
    ++generation
    owner = undefined
    enabled = false
    unreadId = ''
    writing = undefined
    hide()
    const root = modal.querySelector('#radar')
    if (root) { root.remove(); modal.close() }
    document.querySelector(triggerSelector)?.remove()
  }
  function start() {
    owner = app.user
    enabled = owner.radarEnabled === true
    void poll()
  }
  function open(trigger?: HTMLButtonElement) {
    if (!owner || !active() || modal.open || !trigger?.isConnected || trigger.closest('[inert]') ||
        !trigger.matches(triggerSelector + ', .radar-notice button') || document.hidden) return
    const account = owner
    const hash = location.hash
    const token = ++generation
    hide()
    app.dialog(tr('Hex Radar'), '<section id="radar"></section>')
    const root = required('#radar', modal)
    const validDialog = () => active() && token === generation && modal.open &&
      modal.contains(root) && hash === location.hash && app.page === 'chat'
    modal.addEventListener('close', () => {
      if (!modal.open) {
        root.remove()
        if (trigger.closest('.radar-notice') || !trigger.isConnected) document.querySelector<HTMLButtonElement>(triggerSelector)?.focus()
      }
    }, { once: true })
    let selected = '', confirm: 'reset' | 'dismiss' | undefined, profile: Radar | undefined
    let busy = false
    function show(focus?: string) {
      if (!profile || !validDialog()) return
      const { enabled, items } = profile
      const item = items.find(row => row.id === selected) ?? items.find(unread) ?? items[0]
      selected = item?.id ?? ''
      root.innerHTML = `<div class="radar-bar">
        <span>${icon('shield', 16)}${h(tr('Private to you'))}</span>
        ${enabled && !confirm ? button('refresh', tr('Refresh'), 'refresh') : ''}
      </div>
      ${confirm ? confirmErase(confirm === 'dismiss') : enabled ? topics(items, item) : intro()}
      ${enabled && !confirm ? `<div class="radar-foot">${button('reset', tr('Turn off and erase Radar'), 'trash')}</div>` : ''}`
      if (focus) root.querySelector<HTMLButtonElement>(focus)?.focus()
    }
    async function load(body: Request) {
      if (busy || !validDialog()) return
      busy = true
      root.setAttribute('aria-busy', 'true')
      if (!profile) root.innerHTML = `<p role="status">${h(tr('Loading…'))}</p>`
      for (const control of root.querySelectorAll('button')) control.disabled = true
      try {
        if (writing) await writing.catch(() => {})
        if (!validDialog()) return
        const promise = request(account, body)
        if (body.action !== 'read') writing = promise
        const result = await promise.finally(() => { if (writing === promise) writing = undefined })
        if (token !== generation || !active()) return
        if (validDialog() || body.action !== 'read') update(result, false)
        if (!validDialog()) return
        profile = result
        confirm = undefined
        show(body.action !== 'read' ? '[data-radar=topic][aria-pressed=true], [data-radar=enable], [data-radar=reset]' : undefined)
      } catch {
        if (!validDialog()) return
        profile = undefined
        root.innerHTML = `<p role="alert">${h(tr('Could not refresh Radar. Try again.'))}</p>
          ${button('refresh', tr('Refresh'), 'refresh', 'secondary')}`
      } finally {
        busy = false
        root.removeAttribute('aria-busy')
      }
    }
    root.onclick = e => {
      if (!(e.target instanceof Element) || !e.isTrusted || e.detail > 1 || busy || !validDialog()) return
      const control = e.target.closest<HTMLButtonElement>('button[data-radar]')
      if (!control || control.disabled || !root.contains(control)) return
      const action = control.dataset.radar
      if (action === 'refresh') return void load({ action: 'read' })
      if (!profile) return
      const revision = profile.revision
      if (action === 'topic') {
        selected = control.dataset.item || ''
        show('[data-radar=topic][aria-pressed=true]')
      } else if (action === 'dismiss' || action === 'reset') {
        confirm = action
        show('[data-radar=cancel]')
      } else if (action === 'cancel') {
        const previous = confirm
        confirm = undefined
        show('[data-radar=' + previous + ']')
      } else if (action === 'confirm' && confirm) {
        void load(confirm === 'reset' ? { action: 'reset', revision } : { action: 'dismiss', item: selected, revision })
      } else if (action === 'seen') void load({ action, item: selected, revision })
      else if (action === 'enable') void load({ action, revision })
    }
    void load({ action: 'read' })
  }

  window.setInterval(poll, 30000)
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) return void poll()
    // Another tab can replace the authentication cookie. Require a fresh
    // account read before revealing private details again.
    ++visibility
    hide()
    const root = modal.querySelector('#radar')
    if (root) { root.remove(); modal.close() }
  })
  return { start, end, paint, open }
}
