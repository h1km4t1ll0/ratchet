import { icon } from '../art.js'
import { date, h } from '../controls.js'
import { required } from '../dom.js'
import { tr } from '../i18n.js'
import type { Radar, RadarItem, RadarPreference, RadarSuggestion, User } from '../types.js'
import type { Workspace } from './workspace.js'
import { followed, reviewHistory } from './radar-history.js'
import {
  alternatives, button, changeHour, consent, digest, listing, matched, modeTitle, nextCheck,
  publication, schedule, validScout, type ScoutAction,
} from './scout.js'

type Request =
  | ScoutAction
  | { action: 'read' }
  | { action: 'follow'; revision: string; row: RadarSuggestion }
  | { action: 'enable' | 'reset'; revision: string }
  | { action: 'dismiss' | 'seen' | 'resumeScout' | 'resumeInterest'; revision: string; item: string }
  | { action: 'web'; revision: string; item: string; enabled: boolean }
  | { action: 'vote'; revision: string; item: string; url: string; useful: boolean }

const uuid = (value: string) => typeof value === 'string' &&
  /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value)

export const validTitleWord = (term: string) => typeof term === 'string' && /^[\p{Alphabetic}\p{N}]{2,32}$/u.test(term)
export const ruleAction = (mode: RadarPreference['mode']) =>
  mode === 'hide' ? tr('Hide matches') : mode === 'lower' ? tr('Rank lower') : tr('Rank higher')

function validIntent({ intentPaused, intentReason, intentChat, intentSource, status, scout, nextRun, web }: RadarItem) {
  const empty = intentReason === undefined && intentChat === undefined && intentSource === undefined
  if (intentPaused !== true) return empty && (intentPaused === undefined || intentPaused === false)
  return status !== 'noticed' && scout === false && nextRun === 0 && typeof web === 'boolean' &&
    (empty || ((intentReason === 'postponed' || intentReason === 'cancelled') && typeof intentChat === 'string' &&
      /^[a-zA-Z0-9_-]{1,64}$/.test(intentChat) && typeof intentSource === 'string' && !!intentSource.trim() &&
      [...intentSource].length <= 160))
}

export function validRadar(profile: Radar) {
  if (!profile || !uuid(profile.revision) || typeof profile.enabled !== 'boolean' ||
      (profile.rankRatings !== undefined && typeof profile.rankRatings !== 'boolean') ||
      (profile.historyAvailable !== undefined && typeof profile.historyAvailable !== 'boolean') ||
      (profile.webAvailable !== undefined && typeof profile.webAvailable !== 'boolean') ||
      !Array.isArray(profile.items) || !validScout(profile) || (!profile.enabled && profile.items.length) ||
      new Set(profile.items.map(item => item.id)).size !== profile.items.length) return false
  return profile.items.every(item => validIntent(item) &&
    (item.preference === undefined || item.status !== 'noticed' && item.preference && Object.keys(item.preference).length === 2 &&
      ['boost', 'lower', 'hide'].includes(item.preference.mode) && validTitleWord(item.preference.term)) &&
    (item.learned === undefined || item.learned === false || item.learned === true && !!item.firstSource && item.firstChat !== item.chat) &&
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

const linked = (item: RadarItem) => !!publication(item)
const unread = (item: RadarItem) => linked(item) && !item.seen
// Older unread topics may precede the latest delivery in creation order.
function latest(items: RadarItem[]) {
  return items.filter(unread).sort((a, b) => b.checked - a.checked)[0]
}
export const pauseReason = (item: RadarItem) => item.intentReason === 'postponed' ? tr('Purchase postponed') :
  item.intentReason === 'cancelled' ? tr('Search cancelled') : tr('Paused')
const label = (item: RadarItem) => item.intentPaused ? tr('Paused') :
  item.status === 'noticed' ? tr('One mention') : !linked(item) ? tr('Watching') :
  item.seen ? publication(item) : tr('New match')

// Draw the evidence from the private account response. Never treat a stored
// excerpt or a public headline as Markdown, a command or a navigation target.
function source(text: string, chat: string, created?: number) {
  return `<blockquote dir="auto">${h(text)}</blockquote>
    <div class="radar-origin">
      <a class="deep-link radar-source" href="#/chats/${h(chat)}">${h(tr('Open source chat'))}${icon('right', 14)}</a>
      ${created === undefined ? '' : `<time>${h(date(created))}</time>`}
    </div>`
}

function canSearch(item: RadarItem) {
  const q = item.query
  return !item.intentPaused && item.status !== 'noticed' && q.length <= 200 && q.trim() === q && [...q].length >= 2 &&
    [...q].length <= 100 && /\p{L}/u.test(q) && /^[\p{L}\p{M}\p{N} +#'’,.₽-]+$/u.test(q)
}

function watch(item: RadarItem, profile: Radar, admin: boolean) {
  const available = profile.webAvailable === true
  if (item.intentPaused) return `<div class="radar-node radar-watch radar-hold">
    <div class="radar-lookup">
      <b>${icon('pause', 16)}${h(pauseReason(item))}</b>
      <strong dir="auto">${h(item.query)}</strong>
      ${item.intentSource && item.intentChat ? source(item.intentSource, item.intentChat) : ''}
      <small>${h(tr('Hex will wait for you to resume this topic.'))}</small>
    </div>
    ${button('resumeInterest', item.web ? tr('Resume web searches') : tr('Resume searches'), 'play', 'secondary')}
    ${item.web ? button('web', tr('Stop web searches'), 'pause') : ''}
  </div>`
  if (item.status === 'noticed') return `<div class="radar-node radar-hint">
    <b>${icon('chat', 16)}${h(tr('One mention'))}</b>
    <p>${h(tr('Hex will watch this topic if you bring it up again within seven days.'))}</p>
  </div>`
  const resume = available && profile.scout && !item.scout && canSearch(item)
  const next = item.scout && nextCheck(item.nextRun, profile.zone)
  const title = item.scout ? modeTitle(profile) : item.web ? tr('Hacker News and web search') : tr('Search Hacker News for')
  return `<div class="radar-node radar-watch">
    <div class="radar-lookup">
      <b>${icon(item.web ? 'globe' : 'search', 16)}${h(title)}</b>
      <strong dir="auto">${h(item.query)}</strong>
      <small>${next || (item.checked ? h(tr('Last checked')) + ' · ' + h(date(item.checked)) : h(tr('Waiting for the first check')))}</small>
    </div>
    ${resume ? button('resumeScout', profile.instant ? tr('Resume') : tr('Resume daily searches'), 'play', 'secondary') : ''}
    ${item.web ? button('web', tr('Stop web searches'), 'pause') :
      !resume && available && canSearch(item) ? button('web', tr('Add web search'), 'globe', 'secondary') : ''}
    ${!available && profile.scout === undefined && item.web !== undefined ? `<small class="radar-unavailable">${h(tr('Web search is unavailable on this server.'))}
      ${admin ? `<span>${h(tr('Start the Docker browser'))} <code>./ratchet discovery</code></span>` : ''}</small>` : ''}
  </div>`
}

function feedback(item: RadarItem, multiple: boolean, enabled: boolean) {
  if (item.rated === undefined) return ''
  return `<div class="radar-feedback">
    ${enabled ? `<small>${h(multiple ? tr('Rate the first match to improve future picks and clear this digest.') :
      tr('A rating hides this result and helps Hex pick the next one.'))}</small>` : ''}
    <div>${button('useful', tr('Useful'), 'thumbUp', 'secondary')}
      ${button('less', tr('Not for me'), 'thumbDown', 'secondary')}</div>
  </div>`
}

function map(item: RadarItem, profile: Radar, admin: boolean) {
  const evidence = `<div class="radar-branch">
      <div class="radar-node">
        <b>${icon('chat', 16)}${h(tr('Your message'))}</b>
        ${item.firstSource && item.firstChat && item.firstCreated !== undefined ?
          source(item.firstSource, item.firstChat, item.firstCreated) : ''}
        ${source(item.source, item.chat, item.created)}
      </div>
      <div class="radar-node radar-interest">
        <b>${icon('orbit', 16)}${h(item.learned ? tr('Linked across two chats') : tr('Detected interest'))}</b>
        <h3 dir="auto">${h(item.topic)}</h3>
        ${item.preference ? `<small>${h(tr('Private title rule'))} · ${h(ruleAction(item.preference.mode))}
          · <bdi>${h(item.preference.term)}</bdi></small>` : ''}
        ${item.rated ? `<div class="radar-rated" tabindex="-1">${h(tr('Your ratings'))} · ${item.rated}
          ${item.lastVote ? `<span>${h(tr('Last rating'))} · ${h(item.lastVote > 0 ? tr('Useful') : tr('Not for me'))}</span>` : ''}</div>` : ''}
      </div>
    </div>`
  const extra = alternatives(item)
  const bundle = item.bundle && linked(item)
  const mark = unread(item) ? button('seen', tr('Mark as read'), 'check') : ''
  const reason = item.reason ? `<p dir="auto">${h(item.reason)}</p>` : ''
  return `<section class="radar-map">
    ${bundle ? '' : evidence + watch(item, profile, admin)}
    ${linked(item) ? `<div class="radar-node radar-hit">
      ${listing(item, extra)}
      ${reason && !bundle ? `<div class="radar-reason">${h(tr('Why this matched'))}</div>${reason}` : ''}
      ${feedback(item, extra.length > 0, profile.rankRatings !== false)}
    </div>` : ''}
    ${item.scout && mark ? `<div class="radar-read">
      <small>${h(tr('Mark as read or rate a match to get the next update.'))}</small>${mark}
    </div>` : ''}
    ${bundle ? `<details class="radar-trace">
      <summary>${icon('route', 17)}${h(tr('Why this matched'))}</summary>
      ${reason}${matched(item)}${evidence}
    </details>${watch(item, profile, admin)}` : ''}
    <div class="radar-controls">
      ${item.scout ? '' : mark}
      ${button('dismiss', tr('Forget topic'), 'trash')}
    </div>
  </section>`
}

function topics(profile: Radar, admin: boolean, current?: RadarItem) {
  const { items } = profile
  if (!current) return `<p class="radar-empty">${icon('chat', 22)}${h(tr('Talk about a topic in chat to start tracking it.'))}</p>`
  return `<div class="radar-body"><section class="radar-list">
    <h3>${h(tr('Interests'))}<small>${items.length}</small></h3>
    <div class="radar-topics">${items.map(row =>
      `<button type="button" data-radar="topic" data-item="${h(row.id)}" aria-pressed="${row.id === current.id}"
        data-new="${unread(row)}">
        <span dir="auto">${h(row.topic)}</span><small>${h(label(row))}</small>
      </button>`).join('')}</div>
    </section>${map(current, profile, admin)}</div>`
}

function intro() {
  return `<div class="radar-intro">
    <div class="radar-emblem">${icon('orbit', 32)}</div>
    <h3>${h(tr('Follow your interests'))}</h3>
    <p>${h(tr('Hex checks Hacker News for interests you mention or ask about twice in new messages.'))}</p>
    <p>${h(tr('Hex ranks results locally using your ratings. Web searches are optional.'))}</p>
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

export function personalRadar(app: Workspace, refreshInbox: () => void) {
  const { modal } = app
  let owner: User | undefined
  let enabled = false, unreadId = '', generation = 0, checking = false, toastTimer = 0
  let visibility = 0
  let writing: Promise<Radar> | undefined

  const active = () => !!owner && app.user === owner && owner.authenticated && owner.role !== 'viewer' &&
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
    if (owner) {
      owner.radarEnabled = enabled
      owner.radarInstant = profile.instant === true
    }
    const item = latest(profile.items)
    // A vote in another tab can replace the result without changing its topic.
    const id = item ? item.id + '/' + item.url : ''
    const fresh = id && unreadId !== id
    unreadId = id
    mark()
    if (!id) hide()
    if (fresh && announce) refreshInbox()
    if (!item || !fresh || !announce || app.page !== 'chat' || document.hidden || modal.open) return
    hide()
    // Keep the notification outside the thread and the workspace state.
    const more = alternatives(item).length
    const detail = item.bundle ? item.excerpt : item.title
    const heading = tr('Hex found a match') + (item.bundle ? ' · ' + publication(item) + (more ? ' +' + more : '') : '')
    required('main').insertAdjacentHTML('beforeend',
      `<div class="radar-notice" role="status"><button type="button" data-act="radar">
        ${icon('orbit', 20)}<span><b>${h(heading)}</b>
        <span class="radar-preview"><strong dir="auto">${h(item.bundle ? item.title : item.topic)}</strong>
          ${detail ? ' · <bdi>' + h(detail) + '</bdi>' : ''}</span>
        </span>${icon('right', 16)}</button></div>`)
    toastTimer = window.setTimeout(hide, 12000)
  }
  async function request(account: User, body: Request) {
    const expected = { tenant: account.tenant, username: account.username }
    const result = body.action === 'follow'
      ? await app.api('radarFollow', { expected, revision: body.revision, event: body.row.event })
      : await app.api('radar', { ...body, expected })
    if (!validRadar(result) || (body.action !== 'read' && (body.revision === result.revision ||
      result.enabled !== (body.action !== 'reset')))) throw Error()
    if (body.action === 'follow' && !followed(result, body.row)) throw Error()
    if (body.action === 'scout' && (result.scout !== body.enabled || result.hour !== body.hour ||
      result.zone !== body.zone || (body.instant === undefined ? result.instant : result.instant !== body.instant))) throw Error()
    if (body.action === 'vote' || body.action === 'web' || body.action === 'resumeScout' || body.action === 'resumeInterest') {
      const item = result.items.find(row => row.id === body.item)
      if (!item || (body.action === 'resumeScout' && !item.scout) || (body.action === 'web' && item.web !== body.enabled) ||
          (body.action === 'resumeInterest' && item.intentPaused !== false) ||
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
        !trigger.matches(triggerSelector + ', .radar-notice button, :is(#inbox,#brain) [data-act="radar"]') || document.hidden) return
    if (owner.inboxAvailable && trigger.closest('.radar-notice')) {
      hide()
      void app.render('inbox').catch(() => app.notice(tr('Could not refresh Radar. Try again.')))
      return
    }
    const account = owner
    const hash = location.hash
    const token = ++generation
    hide()
    app.dialog(tr('Hex Radar'), '<section id="radar"></section>')
    const root = required('#radar', modal)
    const validDialog = () => active() && token === generation && modal.open &&
      modal.contains(root) && hash === location.hash && ['chat', 'inbox', 'brain'].includes(app.page)
    modal.addEventListener('close', () => {
      if (!modal.open) {
        root.remove()
        if (app.page === 'inbox') refreshInbox()
        if (trigger.closest('.radar-notice') || !trigger.isConnected) document.querySelector<HTMLButtonElement>(triggerSelector)?.focus()
      }
    }, { once: true })
    let selected = trigger.dataset.topic || '', confirm: 'reset' | 'dismiss' | 'web' | 'scout' | undefined, profile: Radar | undefined
    let digestRequested = trigger.hasAttribute('data-digest')
    let busy = false
    const past = reviewHistory(app, account, root, validDialog, failed)
    function failed() {
      if (!validDialog()) return
      past.clear()
      profile = undefined
      root.innerHTML = `<p role="alert">${h(tr('Could not refresh Radar. Try again.'))}</p>
        ${button('refresh', tr('Refresh'), 'refresh', 'secondary')}`
    }
    function show(focus?: string) {
      if (!profile || !validDialog()) return
      const { enabled, items } = profile
      const item = items.find(row => row.id === selected) ?? latest(items) ?? items[0]
      const before = root.querySelector('.radar-topics')
      const position = before && [before.scrollLeft, before.scrollTop]
      selected = item?.id ?? ''
      root.innerHTML = `${confirm ? '' : `<div class="radar-bar">
        <span>${icon('shield', 16)}${h(tr('Private to you'))}</span>
        ${enabled && profile.historyAvailable ? button('history', tr('Review past chats'), 'history') : ''}
        ${enabled ? button('refresh', tr('Refresh'), 'refresh') : ''}
      </div>`}
      ${confirm === 'scout' ? consent(profile) : confirm === 'web' ? confirmWeb(item) : confirm ? confirmErase(confirm === 'dismiss') :
        enabled ? digest(profile, account.role === 'admin') + topics(profile, account.role === 'admin', item) : intro()}
      ${enabled && !confirm ? `<div class="radar-foot">${button('reset', tr('Turn off and erase Radar'), 'trash')}</div>` : ''}`
      if (position) root.querySelector('.radar-topics')?.scrollTo(position[0], position[1])
      else root.querySelector('[data-radar=topic][aria-pressed=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      if (confirm === 'scout' && profile.instant !== undefined) focus = '[name=radar-mode]:checked'
      if (focus) root.querySelector<HTMLElement>(focus)?.focus()
      // Start on the disclosure, even if the previous view was scrolled.
      if (confirm) root.scrollTop = 0
    }
    async function load(body: Request) {
      if (busy || !validDialog()) return
      busy = true
      root.setAttribute('aria-busy', 'true')
      if (!profile) root.innerHTML = `<p role="status">${h(tr('Loading…'))}</p>`
      for (const control of root.querySelectorAll<HTMLButtonElement | HTMLInputElement>('button,input')) control.disabled = true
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
        if (digestRequested && body.action === 'read' && profile.enabled && profile.webAvailable && profile.scout !== undefined) {
          digestRequested = false
          confirm = 'scout'
          show('[data-radar=cancel]')
        } else if (body.action === 'follow') {
          selected = followed(profile, body.row)!.id
          past.show(profile, '[data-event="' + body.row.event + '"]')
        } else if (body.action === 'vote') show('.radar-rated')
        else if (body.action === 'scout') show('[data-radar=scout]')
        else if (body.action === 'web' || body.action === 'resumeScout') show('[data-radar=web], [data-radar=resumeScout]')
        else show(body.action !== 'read' ? '[data-radar=topic][aria-pressed=true], [data-radar=enable], [data-radar=reset]' : undefined)
      } catch {
        failed()
      } finally {
        busy = false
        root.removeAttribute('aria-busy')
      }
    }
    root.oninput = e => {
      if (!busy && confirm === 'scout' && e.target instanceof HTMLInputElement && e.target.id === 'radar-hour') changeHour(e.target)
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
      if (action === 'history' || action === 'older') {
        void past.preview(profile, action === 'older')
      } else if (action === 'historyBack') {
        past.clear()
        show('[data-radar=history]')
      } else if (action === 'follow') {
        const row = past.selection(control, profile)
        if (row) void load({ action, revision, row })
      } else if (action === 'topic') {
        selected = control.dataset.item || ''
        show('[data-radar=topic][aria-pressed=true]')
      } else if (action === 'useful' || action === 'less') {
        if (item && linked(item) && item.rated !== undefined) void load({
          action: 'vote', item: selected, revision, url: item.url, useful: action === 'useful',
        })
      } else if (action === 'scout' && profile.webAvailable && profile.scout !== undefined) {
        confirm = action
        show('[data-radar=cancel]')
      } else if (action === 'stopScout') {
        const request = schedule(root, profile, false)
        if (request) void load(request)
      } else if (action === 'resumeInterest' && item?.intentPaused) {
        void load({ action, item: selected, revision })
      } else if (action === 'resumeScout' && item && !item.scout && profile.webAvailable && profile.scout && canSearch(item)) {
        void load({ action, item: selected, revision })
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
        if (confirm === 'scout') {
          const request = schedule(root, profile, true)
          if (request) void load(request)
        } else if (confirm === 'web') {
          if (profile.webAvailable && item && canSearch(item) && !item.web)
            void load({ action: 'web', item: selected, enabled: true, revision })
        } else void load(confirm === 'reset' ? { action: 'reset', revision } : { action: 'dismiss', item: selected, revision })
      } else if (action === 'seen') void load({ action, item: selected, revision })
      else if (action === 'enable') void load({ action, revision })
    }
    void load({ action: 'read' })
  }

  let tick = 0
  window.setInterval(() => {
    if (++tick % 3 === 0 || owner?.radarInstant) void poll()
  }, 10000)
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
