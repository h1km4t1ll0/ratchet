import { icon } from '../art.js'
import { date, h } from '../controls.js'
import { required } from '../dom.js'
import { tr } from '../i18n.js'
import type { Radar, RadarItem, User } from '../types.js'
import type { Workspace } from './workspace.js'

type Request =
  | { action: 'read' }
  | { action: 'enable' | 'reset'; revision: string }
  | { action: 'dismiss' | 'seen'; revision: string; item: string }
  | { action: 'web'; revision: string; item: string; enabled: boolean }
  | { action: 'vote'; revision: string; item: string; url: string; useful: boolean }

const uuid = (value: string) => typeof value === 'string' &&
  /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value)

function valid(profile: Radar) {
  if (!profile || !uuid(profile.revision) || typeof profile.enabled !== 'boolean' ||
      (profile.webAvailable !== undefined && typeof profile.webAvailable !== 'boolean') ||
      !Array.isArray(profile.items) || (!profile.enabled && profile.items.length) ||
      new Set(profile.items.map(item => item.id)).size !== profile.items.length) return false
  return profile.items.every(item =>
    ((item.firstSource === undefined && item.firstChat === undefined && item.firstCreated === undefined) ||
      (typeof item.firstSource === 'string' && typeof item.firstChat === 'string' &&
        /^[a-zA-Z0-9_-]{1,64}$/.test(item.firstChat) && typeof item.firstCreated === 'number' &&
        Number.isSafeInteger(item.firstCreated) && item.firstCreated >= 0)) &&
    uuid(item.id) && typeof item.chat === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(item.chat) &&
    (item.web === undefined || typeof item.web === 'boolean') &&
    (item.site === undefined || typeof item.site === 'string') &&
    (item.excerpt === undefined || typeof item.excerpt === 'string') &&
    (item.rated === undefined || (Number.isSafeInteger(item.rated) && item.rated >= 0)) &&
    (item.lastVote === undefined || [-1, 0, 1].includes(item.lastVote)) &&
    [item.source, item.query, item.topic, item.title, item.url, item.reason].every(x => typeof x === 'string') &&
    [item.created, item.checked].every(v => Number.isSafeInteger(v) && v >= 0) &&
    typeof item.seen === 'boolean' && (item.status === 'watching' || item.status === 'found' || item.status === 'noticed'))
}

// A saved result remains readable after web access is withdrawn. Match
// both fields against the same destination before showing a link or vote.
function publication({ status, url, site }: RadarItem) {
  if (status !== 'found' || url.length > 1024) return ''
  if ((!site || site === 'news.ycombinator.com') &&
      /^https:\/\/news\.ycombinator\.com\/item\?id=[1-9]\d{0,18}$/.exec(url)?.[0] === url) return 'Hacker News'
  if (site === 'news.google.com' && /^https:\/\/news\.google\.com\/rss\/articles\/[A-Za-z0-9_-]+$/.exec(url)?.[0] === url)
    return 'Google News'
  const wiki = /^https:\/\/((?:en|ru)\.wikipedia\.org)\/\?curid=[1-9]\d*$/.exec(url)
  return wiki && wiki[0] === url && wiki[1] === site ? 'Wikipedia' : ''
}
const linked = (item: RadarItem) => !!publication(item)
const unread = (item: RadarItem) => linked(item) && !item.seen
const label = (item: RadarItem) => item.status === 'noticed' ? tr('One mention') : !linked(item) ? tr('Watching') :
  item.seen ? publication(item) : tr('New match')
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

function canSearch(item: RadarItem) {
  const q = item.query
  return item.status !== 'noticed' && q.length <= 200 && q.trim() === q && [...q].length >= 2 &&
    [...q].length <= 100 && /\p{L}/u.test(q) && /^[\p{L}\p{M}\p{N} +#'’.-]+$/u.test(q)
}

function watch(item: RadarItem, available: boolean, admin: boolean) {
  if (item.status === 'noticed') return `<div class="radar-node radar-hint">
    <b>${icon('chat', 16)}${h(tr('One mention'))}</b>
    <p>${h(tr('Hex will watch this topic if you bring it up again within seven days.'))}</p>
  </div>`
  return `<div class="radar-node radar-watch">
    <div class="radar-lookup">
      <b>${icon(item.web ? 'globe' : 'search', 16)}${h(item.web ? tr('Hacker News and web search') : tr('Search Hacker News for'))}</b>
      <strong dir="auto">${h(item.query)}</strong>
      <small>${item.checked ? h(tr('Last checked')) + ' · ' + h(date(item.checked)) : h(tr('Waiting for the first check'))}</small>
    </div>
    ${item.web || (available && canSearch(item)) ? button('web', item.web ? tr('Stop web searches') : tr('Add web search'),
      item.web ? 'pause' : 'globe', item.web ? 'quiet' : 'secondary') : ''}
    ${!available && item.web !== undefined ? `<small class="radar-unavailable">${h(tr('Web search is unavailable on this server.'))}
      ${admin ? `<span>${h(tr('Start the Docker browser'))} <code>./ratchet discovery</code></span>` : ''}</small>` : ''}
  </div>`
}

function feedback(item: RadarItem) {
  if (item.rated === undefined) return ''
  return `<div class="radar-feedback">
    <small>${h(tr('A rating hides this result and helps Hex pick the next one.'))}</small>
    <div>${button('useful', tr('Useful'), 'thumbUp', 'secondary')}
      ${button('less', tr('Not for me'), 'thumbDown', 'secondary')}</div>
  </div>`
}

function map(item: RadarItem, available: boolean, admin: boolean) {
  const site = publication(item)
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
        ${item.rated ? `<div class="radar-rated" tabindex="-1">${h(tr('Your ratings'))} · ${item.rated}
          ${item.lastVote ? `<span>${h(tr('Last rating'))} · ${h(item.lastVote > 0 ? tr('Useful') : tr('Not for me'))}</span>` : ''}</div>` : ''}
      </div>
    </div>
    ${watch(item, available, admin)}
    ${site ? `<div class="radar-node radar-hit">
      <b>${icon('bolt', 16)}${!item.seen ? h(tr('New match')) + ' · ' : ''}${h(site)}</b>
      <a class="radar-result" href="${h(item.url)}" rel="noopener noreferrer" target="_blank">
        <span dir="auto">${h(item.title)}</span>${icon('expand', 15)}
      </a>
      ${item.excerpt ? `<p class="radar-excerpt" dir="auto">${h(item.excerpt)}</p>` : ''}
      ${item.reason ? `<div class="radar-reason">${h(tr('Why this matched'))}</div><p dir="auto">${h(item.reason)}</p>` : ''}
      ${feedback(item)}
    </div>` : ''}
    <div class="radar-controls">
      ${unread(item) ? button('seen', tr('Mark as read'), 'check', 'quiet') : ''}
      ${button('dismiss', tr('Forget topic'), 'trash')}
    </div>
  </section>`
}

function topics(items: RadarItem[], available: boolean, admin: boolean, current?: RadarItem) {
  if (!current) return `<p class="radar-empty">${icon('chat', 22)}${h(tr('Talk about a topic in chat to start tracking it.'))}</p>`
  return `<div class="radar-body"><section class="radar-list">
    <h3>${h(tr('Interests'))}<small>${items.length}</small></h3>
    <div class="radar-topics">${items.map(row =>
      `<button type="button" data-radar="topic" data-item="${h(row.id)}" aria-pressed="${row.id === current.id}"
        data-new="${unread(row)}">
        <span dir="auto">${h(row.topic)}</span><small>${h(label(row))}</small>
      </button>`).join('')}</div>
    </section>${map(current, available, admin)}</div>`
}

function intro() {
  return `<div class="radar-intro">
    <div class="radar-emblem">${icon('orbit', 32)}</div>
    <h3>${h(tr('Follow your interests'))}</h3>
    <p>${h(tr('Hex checks Hacker News for interests you mention or ask about twice in new messages.'))}</p>
    <p>${h(tr('Hex ranks results locally using your ratings. Each topic needs separate permission for web searches.'))}</p>
    ${button('enable', tr('Turn on Radar'), 'play', 'primary')}
  </div>`
}

function confirmWeb(item: RadarItem) {
  const language = /\p{Script=Cyrillic}/u.test(item.query) ? 'ru' : 'en'
  return `<div class="radar-confirm">
    <h3>${h(tr('Allow web searches for this topic?'))}</h3>
    <p>${h(tr('On each search, Hex will send this query to both sites from a Docker browser. You can stop searches at any time.'))}</p>
    <div class="radar-permission">
      <strong class="radar-query" dir="auto">${h(item.query)}</strong>
      <span>${icon('globe', 16)}news.google.com</span>
      <span>${icon('globe', 16)}${language}.wikipedia.org</span>
    </div>
    <div class="radar-controls">${button('cancel', tr('Cancel'), 'close', 'secondary')}
      ${button('confirm', tr('Allow web searches'), 'check', 'primary')}</div>
  </div>`
}

function confirmErase(topic: boolean) {
  const question = topic ? tr('Forget this topic, its matches and your ratings?') : tr('Erase all tracked topics, excerpts, matches and ratings?')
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
    // A vote in another tab can replace the result without changing its topic.
    const id = item ? item.id + '/' + item.url : ''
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
    if (body.action === 'vote' || body.action === 'web') {
      const item = result.items.find(row => row.id === body.item)
      if (!item || (body.action === 'web' && item.web !== body.enabled) ||
          (body.action === 'vote' && (!item.rated || item.lastVote !== (body.useful ? 1 : -1) || item.url === body.url)))
        throw Error()
    }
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
    let selected = '', confirm: 'reset' | 'dismiss' | 'web' | undefined, profile: Radar | undefined
    let busy = false
    function show(focus?: string) {
      if (!profile || !validDialog()) return
      const { enabled, items } = profile
      const item = items.find(row => row.id === selected) ?? items.find(unread) ?? items[0]
      const before = root.querySelector('.radar-topics')
      const position = before && [before.scrollLeft, before.scrollTop]
      selected = item?.id ?? ''
      root.innerHTML = `${confirm ? '' : `<div class="radar-bar">
        <span>${icon('shield', 16)}${h(tr('Private to you'))}</span>
        ${enabled ? button('refresh', tr('Refresh'), 'refresh') : ''}
      </div>`}
      ${confirm === 'web' ? confirmWeb(item) : confirm ? confirmErase(confirm === 'dismiss') :
        enabled ? topics(items, profile.webAvailable === true, account.role === 'admin', item) : intro()}
      ${enabled && !confirm ? `<div class="radar-foot">${button('reset', tr('Turn off and erase Radar'), 'trash')}</div>` : ''}`
      if (position) root.querySelector('.radar-topics')?.scrollTo(position[0], position[1])
      else root.querySelector('[data-radar=topic][aria-pressed=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      if (focus) root.querySelector<HTMLElement>(focus)?.focus()
      // Start on the disclosure, even if the previous view was scrolled.
      if (confirm) root.scrollTop = 0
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
        if (body.action === 'vote') show('.radar-rated')
        else if (body.action === 'web') show('[data-radar=web]')
        else show(body.action !== 'read' ? '[data-radar=topic][aria-pressed=true], [data-radar=enable], [data-radar=reset]' : undefined)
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
      const item = profile.items.find(row => row.id === selected)
      if (action === 'topic') {
        selected = control.dataset.item || ''
        show('[data-radar=topic][aria-pressed=true]')
      } else if (action === 'useful' || action === 'less') {
        if (item && linked(item) && item.rated !== undefined) void load({
          action: 'vote', item: selected, revision, url: item.url, useful: action === 'useful',
        })
      } else if (action === 'web' && item && item.status !== 'noticed') {
        if (item.web) return void load({ action, item: selected, enabled: false, revision })
        if (!profile.webAvailable || !canSearch(item)) return
        confirm = action
        show('[data-radar=cancel]')
      } else if (action === 'dismiss' || action === 'reset') {
        confirm = action
        show('[data-radar=cancel]')
      } else if (action === 'cancel') {
        const previous = confirm
        confirm = undefined
        show('[data-radar=' + previous + ']')
      } else if (action === 'confirm' && confirm) {
        if (confirm === 'web') {
          if (profile.webAvailable && item && canSearch(item) && !item.web)
            void load({ action: 'web', item: selected, enabled: true, revision })
        } else void load(confirm === 'reset' ? { action: 'reset', revision } : { action: 'dismiss', item: selected, revision })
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
