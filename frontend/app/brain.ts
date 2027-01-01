import { icon } from '../art.js'
import { button, date, h } from '../controls.js'
import { required } from '../dom.js'
import { tr } from '../i18n.js'
import type { Radar, RadarItem, RadarPreference, RadarRanking, SearchDecision } from '../types.js'
import { pauseReason, ruleAction, validRadar, validTitleWord } from './radar.js'
import type { Workspace } from './workspace.js'
import type { InboxTrace } from './inbox.js'

function validRanking(r: RadarRanking) {
  const within = (value: number, min: number, max: number) => Number.isInteger(value) && value >= min && value <= max
  return r && typeof r === 'object' && !Array.isArray(r) && Object.keys(r).length === 6 &&
    within(r.semantic, 0, 6) && within(r.pairwise, -12, 12) && within(r.context, -6, 6) &&
    within(r.explore, 0, 4) && within(r.votes, 0, 30) && within(r.pairs, 0, Math.floor(r.votes ** 2 / 4)) &&
    (r.votes > 0 || r.context === 0) && (r.pairs > 0 || r.pairwise === 0) &&
    (r.explore === 0 || r.votes >= 2 && r.pairwise >= 0 && r.context >= 0)
}

function validDecision(row: SearchDecision) {
  return row && ['feed', 'web', 'cars', 'mixed', 'reference'].includes(row.route) &&
    Number.isSafeInteger(row.at) && row.at > 0 && row.at <= 8640000000000000 &&
    Number.isInteger(row.candidates) && row.candidates >= 0 && row.candidates <= 112 &&
    (row.hidden === undefined || Number.isInteger(row.hidden) && row.hidden > 0 &&
      row.hidden + row.matches <= row.candidates && row.matchedQuery == null) &&
    Number.isInteger(row.matches) && row.matches >= 0 && row.matches <= 3 &&
    (row.ranking === undefined || row.matches > 0 && row.matches <= row.candidates &&
      typeof row.title === 'string' && !!row.title.trim() && validRanking(row.ranking)) &&
    typeof row.query === 'string' && [row.matchedQuery, row.title, row.reason, row.site]
      .every(v => v === undefined || v === null || typeof v === 'string')
}
const radar = (item?: RadarItem) =>
  `<button type="button" class="secondary" data-act="radar" ${item ? 'data-topic="' + h(item.id) + '"' : ''}>
    ${icon('orbit', 16)}${h(tr('Hex Radar'))}${icon('right', 14)}</button>`

function source(chat: string, text: string, at: number) {
  return `<a class="deep-link brain-source" href="#/chats/${h(chat)}">
    <span>${icon('chat', 15)}<time>${h(date(at))}</time>${icon('right', 14)}</span>
    <bdi>${h(text)}</bdi></a>`
}

function channel(row: SearchDecision) {
  switch (row.route) {
    case 'feed': return 'Hacker News'
    case 'cars': return 'Drom'
    case 'web': return 'Bing'
    case 'reference': return 'Google News / Wikipedia'
    case 'mixed': return tr('Hacker News and web search')
  }
}

function ranking(r: RadarRanking) {
  const row = (key: keyof RadarRanking, label: string) => {
    const score = r[key]
    const signed = key !== 'votes' && key !== 'pairs'
    return `<div data-rank="${key}"><dt>${h(label)}</dt><dd>${signed && score > 0 ? '+' : ''}${score}</dd></div>`
  }
  return `<section class="brain-ranking">
    <strong>${h(tr('Additional ranking points'))}</strong>
    <dl>${row('semantic', tr('Topic match'))}${row('pairwise', tr('Likes vs. dislikes'))}
      ${row('context', tr('Similar results'))}${row('explore', tr('Trying something new'))}</dl>
    <dl>${row('votes', tr('Ratings used'))}${row('pairs', tr('Comparisons'))}</dl>
  </section>`
}

function ratings(profile: Radar) {
  if (!profile.enabled || typeof profile.rankRatings !== 'boolean') return ''
  return `<button type="button" class="brain-ratings" role="switch" aria-checked="${profile.rankRatings}"
      data-brain="rankRatings" aria-labelledby="brain-ratings-title" aria-describedby="brain-ratings-note">
    <span><strong id="brain-ratings-title">${h(tr('Use my ratings to rank results'))}</strong>
      <small id="brain-ratings-note">${h(tr('For all topics. Title rules still apply. Skipped suggestions count only if you enable them separately.'))}</small>
    </span><i aria-hidden="true"></i></button>`
}

function journal(items: RadarItem[], focus?: SearchDecision) {
  const events = items.flatMap(item => (item.activity || []).map(event => ({ item, event })))
    .sort((a, b) => b.event.at - a.event.at)
  if (!events.length) return `<p class="brain-empty">${h(tr('Search activity will appear here after the first check.'))}</p>`
  return `<div class="brain-log">${events.map(({ item, event: e }) =>
    `<details data-found="${e.matches > 0}" ${focus === e ? 'open' : ''}><summary>
      <span class="brain-signal">${icon(e.matches ? 'check' : 'search', 16)}</span>
      <div><small>${h(date(e.at))} · ${h(channel(e))}</small><strong dir="auto">${h(item.topic)}</strong>
        <span>${h(e.matches ? tr('New match') : tr('No matches'))}${e.matches ? ' · ' + e.matches : ''}</span>
      </div>${icon('down', 16)}</summary>
      <div class="brain-detail">
        <p>${h(tr('Candidates reviewed'))} · <b>${e.candidates}</b></p>
        ${e.hidden ? `<p class="brain-hidden">${h(tr('Hidden by your rule'))} · <b>${e.hidden}</b></p>` : ''}
        <div class="brain-query">${icon('search', 15)}<bdi>${h(e.query)}</bdi>
          ${e.matchedQuery ? icon('right', 14) + '<bdi>' + h(e.matchedQuery) + '</bdi>' : ''}</div>
        ${e.title ? `<p dir="auto"><b>${h(e.title)}</b> · ${h(e.site)}</p>` : ''}
        ${e.reason ? `<p dir="auto">${h(e.reason)}</p>` : ''}
        ${e.ranking ? ranking(e.ranking) : ''}
        <button data-jump="${item.id}">${icon('route', 15)}${h(tr('Memory map'))}${icon('right', 15)}</button>
      </div></details>`).join('')}</div>`
}

const modes = ['boost', 'lower', 'hide'] as const

function rule(item: RadarItem, editing = false) {
  if (item.status === 'noticed') return ''
  const saved = item.preference
  const controls = editing ? `
    <label for="brain-term">${h(tr('Title word'))}</label>
    <input id="brain-term" dir="auto" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false"
      aria-describedby="brain-hint" value="${h(saved?.term)}" required>
    <small id="brain-hint">${h(tr('Use one word with 2–32 letters or digits.'))}</small>
    <div class="brain-options" role="radiogroup" aria-labelledby="brain-rule-title">
      ${modes.map(mode => `<label><input type="radio" name="brain-mode" value="${mode}"
        ${mode === (saved?.mode || 'boost') ? 'checked' : ''}>${h(ruleAction(mode))}</label>`).join('')}
    </div>
    <div class="brain-actions">
      <button type="button" class="primary" data-rule="save">${h(tr('Save rule'))}</button>
      <button type="button" data-rule="cancel">${h(tr('Cancel'))}</button>
    </div>` : `
    <div class="brain-actions">
      <button type="button" class="secondary" data-rule="edit">
        ${icon('edit', 15)}${h(saved ? tr('Edit') : tr('Set up'))}</button>
      ${saved ? `<button type="button" data-rule="remove">${icon('trash', 15)}${h(tr('Remove rule'))}</button>` : ''}
    </div>`
  return `<section class="brain-rule" aria-labelledby="brain-rule-title">
    <strong id="brain-rule-title">${icon('shield', 16)}${h(tr('Private title rule'))}</strong>
    ${saved && !editing ? `<div class="brain-saved" role="status"><span>${icon('check', 14)}${h(tr('Saved'))}</span>
      ${h(ruleAction(saved.mode))} · <bdi>${h(saved.term)}</bdi></div>` : ''}
    <p>${h(tr('This rule applies only to future results for this topic. Your search and permissions stay the same.'))}</p>
    ${controls}</section>`
}

function pause(item: RadarItem) {
  if (!item.intentPaused) return ''
  const { intentSource, intentChat, intentAt } = item
  const evidence = intentSource && intentChat ? `
    <blockquote dir="auto">${h(intentSource)}</blockquote>
    <div class="brain-citation">
      <a class="deep-link brain-hold" href="#/chats/${h(intentChat)}">
        ${h(tr('Open source chat'))}${icon('right', 14)}</a>
      ${intentAt === undefined ? '' : `<time datetime="${new Date(intentAt).toISOString()}">${h(date(intentAt))}</time>`}
    </div>` : `<small>${h(tr('Source no longer available'))}</small>`
  return `<div class="brain-pause">
    ${evidence}
    <div class="brain-resume">
      <div><small>${h(tr('Check the original query before resuming. Hex has not changed it.'))}</small>
        <bdi>${h(item.query)}</bdi></div>
      <button type="button" class="secondary" aria-haspopup="dialog" data-act="radar" data-review-pause
        data-topic="${h(item.id)}">${h(tr('Review pause'))}${icon('right', 15)}</button>
    </div>
  </div>`
}

function map(items: RadarItem[], current: RadarItem) {
  const row = current.activity?.[0]
  const rating = current.lastVote === 1 ? tr('Useful') : tr('Not for me')
  return `<div class="brain-map">
    <nav aria-label="${h(tr('Interests'))}">${items.map(item =>
      `<button data-node="${item.id}" aria-pressed="${item.id === current.id}">
        ${icon(item.intentPaused ? 'pause' : item.learned ? 'route' : item.status === 'noticed' ? 'chat' : 'orbit', 17)}
        <bdi>${h(item.topic)}</bdi>${icon('right', 14)}</button>`).join('')}</nav>
    <section class="brain-focus">
      <div class="brain-graph" data-pair="${!!current.firstChat}">
        <div class="brain-sources">
          ${current.firstChat && current.firstSource ? source(current.firstChat, current.firstSource, current.firstCreated!) : ''}
          ${source(current.chat, current.source, current.created)}
        </div>
        <svg class="brain-wires" viewBox="0 0 400 48" preserveAspectRatio="none" aria-hidden="true">
          <path d="${current.firstChat ? 'M100 0 C100 36 200 12 200 48 M300 0 C300 36 200 12 200 48' : 'M200 0 V48'}" />
        </svg>
        <div class="brain-core">
          <span>${icon(current.intentPaused ? 'pause' : 'orbit', 19)} ${h(current.intentPaused ? pauseReason(current) :
            current.learned ? tr('Linked across two chats') :
            current.status === 'noticed' ? tr('One mention') : tr('Watching'))}</span>
          <strong dir="auto">${h(current.topic)}</strong>
          ${!current.intentPaused && current.topic.toLowerCase() !== current.query ? `<bdi>${h(current.query)}</bdi>` : ''}
        </div>
        ${pause(current)}
        <div class="brain-branches">
          <button data-brain="recent">${icon('history', 15)}<small>${h(tr('Last checked'))}</small>
            <b>${h(row || current.checked ? date(row?.at || current.checked) : '—')}</b></button>
          <div>${icon('thumbUp', 15)}<small>${h(tr('Your ratings'))} · ${current.rated || 0}</small>
            <b>${current.lastVote ? h(tr('Last rating')) + ' · ' + h(rating) : '—'}</b></div>
        </div>
      </div>
      ${rule(current)}
      <footer>${radar(current)}${button('page', 'chat', tr('From Hex'), 'inbox', '')}</footer>
    </section>
  </div>`
}

type Change = { enabled: boolean } | { topic: RadarItem; preference: RadarPreference | null }

// A Brain edit may change one control only. Check the full set of topics
// before reconnecting a saved decision to its original search and sources.
function acknowledged(before: Radar, after: Radar, change: Change) {
  if (!validRadar(after) || !after.enabled || after.revision === before.revision ||
      after.rankRatings !== ('enabled' in change ? change.enabled : before.rankRatings) ||
      after.items.length !== before.items.length ||
      after.historyAvailable !== before.historyAvailable || after.scout !== before.scout ||
      after.instant !== before.instant || after.hour !== before.hour || after.zone !== before.zone) return false
  const topics = new Map(before.items.map(item => [item.id, item]))
  // Check times, schedules and the discovery health probe can change independently.
  const unchanged = [
    'status', 'query', 'matchedQuery', 'web', 'scout', 'intentPaused', 'intentReason', 'intentChat', 'intentSource', 'intentAt',
    'topic', 'source', 'chat', 'created', 'firstSource', 'firstChat', 'firstCreated', 'learned', 'rated', 'lastVote',
    'title', 'url', 'reason', 'site', 'excerpt', 'publishedAt', 'bundle',
  ] as const
  return after.items.every(row => {
    const old = topics.get(row.id)
    if (!old || unchanged.some(key => row[key] !== old[key])) return false
    const preference = 'topic' in change && change.topic.id === row.id ? change.preference : old.preference
    return row.preference?.mode === preference?.mode && row.preference?.term === preference?.term
  })
}

// No personal records in shared state, storage, URLs or automatic refreshes
// on other pages. Discard the graph on hide, navigation and session loss.
export function brainPage(app: Workspace, trace?: InboxTrace) {
  const view = required('#view')
  view.innerHTML = '<div id="brain" class="scroll"><div class="brain-shell"></div></div>'
  const root = required('#brain', view)
  const shell = required('.brain-shell', root)
  const owner = app.user
  const expected = { tenant: owner.tenant, username: owner.username }
  const allowed = () => app.page === 'brain' && location.hash === '#/brain' && app.user === owner &&
    owner.tenant === expected.tenant && owner.username === expected.username &&
    owner.authenticated && owner.role !== 'viewer' && owner.inboxAvailable && root.isConnected &&
    !document.hidden && !document.body.classList.contains('locked')
  const lifetime = new AbortController()
  // Hiding the page clears the delivery fields. Keep an unresolved search
  // separate from the map until a match or an explicit switch to the log.
  let generation = 0, selected = '', tab = trace ? 'trace' : 'map', single = false
  let data: Radar | undefined
  let writing: Promise<void> | undefined
  function clear() {
    generation++
    trace = undefined
    data = undefined
    shell.removeAttribute('aria-busy')
    shell.replaceChildren()
  }
  function unavailable(message: string) {
    shell.innerHTML = `<section class="brain-empty">
      <p role="status">${h(message)}</p>
      ${button('page', 'chat', tr('From Hex'), 'inbox', '')}
      <button data-brain="log">${h(tr('Activity log'))}</button></section>`
    required('button', shell).focus()
  }
  const expired = () => unavailable(tr('This search is no longer in the activity log.'))
  // The SQL delivery and its decision share the watch ID and check time.
  // The log keeps only eight checks. Never open a newer or ambiguous match.
  function reveal(target: InboxTrace, profile: Radar) {
    const item = profile.items.find(row => row.id === target.item)
    const events = item?.activity || []
    const matches = events.filter(row => row.at === target.created)
    const hit = matches[0]
    if (!item || matches.length !== 1 || !hit.matches || hit.title !== target.title || hit.site !== target.site)
      return expired()
    selected = item.id
    tab = 'log'
    single = true
    show(hit)
    const label = required('.brain-log details[open] summary', shell)
    label.focus({ preventScroll: true })
    label.scrollIntoView({ block: 'start' })
  }
  function show(focus?: SearchDecision) {
    if (!data || !allowed()) return
    if (tab === 'trace') return expired()
    const items = data.items
    // Closing Radar refreshes the map. A vanished topic cannot select a sibling.
    const requested = items.find(i => i.id === selected)
    if (selected && !requested && (tab === 'map' || single)) return unavailable(tr('Item not found'))
    const current = requested ?? items[0]
    selected = current?.id || ''
    const pick = (name: string, glyph: string, text: string) =>
      `<button data-brain="${name}" aria-pressed="${name === tab}">${icon(glyph, 16)}${h(text)}</button>`
    shell.innerHTML = `<header><span>${icon('shield', 15)}${h(tr('Private to you'))}</span>
      <button data-brain="refresh" class="icon" aria-label="${h(tr('Refresh'))}">${icon('refresh', 16)}</button></header>
      <div class="brain-modes">${pick('map', 'route', tr('Memory map'))}${pick('log', 'history', tr('Activity log'))}</div>
      ${ratings(data)}
      ${!current ? `<section class="brain-empty"><span class="hex" data-pose="found" aria-hidden="true"></span>
          <p>${h(data.enabled ? tr('No suggestions yet.') : tr('Remember my interests'))}</p>
          ${radar()}${button('page', 'settings', tr('Set up'), 'inbox', '')}</section>` :
        tab === 'map' ? map(items, current) :
          (single ? `<button data-brain="log" class="brain-back">${icon('left', 15)}${h(tr('Activity log'))}</button>` : '') +
            journal(single ? [current] : items, focus)}`
  }
  async function load(change?: Change) {
    if (!allowed() || shell.hasAttribute('aria-busy')) return
    const n = ++generation
    const active = () => n === generation && allowed()
    shell.setAttribute('aria-busy', 'true')
    const controls = shell.querySelectorAll<HTMLButtonElement | HTMLInputElement>('button:enabled,input:enabled')
    for (const control of controls) control.disabled = true
    if (!data) shell.innerHTML = `<p role="status">${h(tr('Loading…'))}</p>`
    try {
      // On return to a hidden tab, wait for the pending write before reading
      // again. Never use its response to repopulate the discarded map.
      if (writing) await writing
      if (!active()) return
      if (change && data) {
        const revision = data.revision
        const request = 'enabled' in change ? { action: 'rankRatings', enabled: change.enabled } :
          { action: 'preference', item: change.topic.id, preference: change.preference }
        const pending = app.api('radar', { ...request, expected, revision })
        writing = pending.then(() => {}, () => {})
        const result = await pending
        if (!active() || !data) return
        if (!acknowledged(data, result, change)) throw Error()
        if ('enabled' in change) {
          // Leave open log entries and an unfinished title rule in place.
          data = { ...data, revision: result.revision, rankRatings: change.enabled }
          const toggle = required('[data-brain=rankRatings]', shell)
          toggle.setAttribute('aria-checked', String(change.enabled))
          for (const control of controls) control.disabled = false
          toggle.focus({ preventScroll: true })
          return
        }
        // The mutation returns Radar without private activity. Keep only the
        // validated history of topics still present in the new revision.
        const history = new Map(data.items.map(item => [item.id, item.activity]))
        data = { ...result, items: result.items.map(item => ({ ...item, activity: history.get(item.id) || [] })) }
      } else {
        const result = await app.api('radar', { action: 'brain', expected })
        if (!active()) return
        if (!validRadar(result) || !result.items.every(i => Array.isArray(i.activity) && i.activity.length <= 8 &&
            i.activity.every(validDecision))) throw Error()
        data = result
        if (trace) {
          const target = trace
          trace = undefined
          return reveal(target, data)
        }
      }
      const x = shell.querySelector('nav')?.scrollLeft || 0
      show()
      if (change) {
        required('nav', shell).scrollLeft = x
        required('[data-rule=edit]', shell).focus()
      }
    } catch {
      if (!active()) return
      clear()
      shell.innerHTML = `<p role="alert">${h(tr('Could not refresh Radar. Try again.'))}</p>
        <button data-brain="refresh" class="secondary">${h(tr('Refresh'))}</button>`
    } finally {
      if (change) writing = undefined
      if (n === generation) {
        if (allowed()) shell.removeAttribute('aria-busy')
        else clear()
      }
    }
  }
  function edit(action: string) {
    const topic = data?.items.find(i => i.id === selected)
    if (!topic || topic.status === 'noticed' || tab !== 'map') return
    const editor = required('.brain-rule', shell)
    if (action === 'edit' || action === 'cancel') {
      editor.outerHTML = rule(topic, action === 'edit')
      required(action === 'edit' ? '#brain-term' : '[data-rule=edit]', shell).focus()
    } else if (action === 'remove' && topic.preference) {
      void load({ topic, preference: null })
    } else if (action === 'save') {
      const field = required<HTMLInputElement>('#brain-term', editor)
      const term = field.value.trim().normalize('NFC')
      if (!validTitleWord(term)) {
        field.setAttribute('aria-invalid', 'true')
        field.focus()
        return
      }
      const checked = editor.querySelector<HTMLInputElement>('input[name=brain-mode]:checked')
      const mode = modes.find(m => m === checked?.value)
      if (mode) void load({ topic, preference: { mode, term } })
    }
  }
  root.addEventListener('input', event => {
    if (event.target instanceof HTMLInputElement && event.target.id === 'brain-term')
      event.target.removeAttribute('aria-invalid')
  })
  root.addEventListener('click', event => {
    if (!event.isTrusted || !(event.target instanceof Element)) return
    const trigger = event.target.closest<HTMLButtonElement>('button')
    if (!trigger) return
    const ready = allowed() && !trigger.disabled && shell.contains(trigger) && !trigger.closest('[inert]') &&
      !shell.hasAttribute('aria-busy')
    // The document-level Radar handler must receive only the selected pause.
    if (trigger.closest('.brain-pause') || trigger.hasAttribute('data-review-pause')) {
      if (!ready || tab !== 'map' || trigger !== shell.querySelector('.brain-pause [data-review-pause]') ||
          trigger.dataset.topic !== selected || !data?.items.some(i => i.id === selected && i.intentPaused))
        event.stopPropagation()
      return
    }
    if (!ready) return
    const { brain, node, jump } = trigger.dataset
    if (brain === 'refresh') return void load()
    if (!data) return
    if (brain === 'rankRatings') {
      if (event.detail <= 1 && !app.modal.open && data.enabled && typeof data.rankRatings === 'boolean' &&
          trigger === shell.querySelector('.brain-ratings') && trigger.getAttribute('aria-checked') === String(data.rankRatings))
        void load({ enabled: !data.rankRatings })
      return
    }
    if (trigger.dataset.rule && event.detail <= 1 && trigger.closest('.brain-rule') && !app.modal.open)
      return edit(trigger.dataset.rule)
    if (node || jump) {
      selected = (node || jump)!
      tab = 'map'
    } else if (brain === 'map' || brain === 'log' || brain === 'recent') {
      single = brain === 'recent'
      tab = single ? 'log' : brain
    } else return
    const x = shell.querySelector('nav')?.scrollLeft || 0
    show()
    if (node) {
      shell.querySelector('nav')!.scrollLeft = x
      shell.querySelector<HTMLButtonElement>('[aria-pressed=true][data-node]')?.focus({ preventScroll: true })
    } else {
      root.scrollTop = 0
      shell.querySelector<HTMLButtonElement>('[data-brain][aria-pressed=true]')?.focus({ preventScroll: true })
    }
  })
  // A direct route mounts during session startup. Wait for its first unlock,
  // then treat any subsequent lock as session loss.
  let awaitingUnlock = document.body.classList.contains('locked')
  const observer = new MutationObserver(() => {
    const locked = document.body.classList.contains('locked')
    if (!root.isConnected || !allowed()) clear()
    if (!root.isConnected || !owner.authenticated || (locked && !awaitingUnlock)) {
      lifetime.abort()
      observer.disconnect()
    } else if (awaitingUnlock && !locked) {
      awaitingUnlock = false
      void load()
    }
  })
  observer.observe(view, { childList: true })
  observer.observe(document.body, { attributes: true, attributeFilter: ['class'] })
  window.addEventListener('hashchange', () => { if (!allowed()) clear() }, { signal: lifetime.signal })
  window.addEventListener('pagehide', clear, { signal: lifetime.signal })
  window.addEventListener('pageshow', event => { if (event.persisted) void load() }, { signal: lifetime.signal })
  document.addEventListener('visibilitychange', () => document.hidden ? clear() : void load(), { signal: lifetime.signal })
  app.modal.addEventListener('close', () => { if (allowed()) void load() }, { signal: lifetime.signal })
  if (!awaitingUnlock) void load()
}
