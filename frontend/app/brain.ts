import { icon } from '../art.js'
import { button, date, h } from '../controls.js'
import { required } from '../dom.js'
import { tr } from '../i18n.js'
import type { Radar, RadarItem, SearchDecision } from '../types.js'
import { pauseReason, validRadar } from './radar.js'
import type { Workspace } from './workspace.js'

function validDecision(row: SearchDecision) {
  return row && ['feed', 'web', 'cars', 'mixed', 'reference'].includes(row.route) &&
    Number.isSafeInteger(row.at) && row.at > 0 && row.at <= 8640000000000000 &&
    Number.isInteger(row.candidates) && row.candidates >= 0 && row.candidates <= 112 &&
    Number.isInteger(row.matches) && row.matches >= 0 && row.matches <= 3 &&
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

function journal(items: RadarItem[]) {
  const events = items.flatMap(item => (item.activity || []).map(event => ({ item, event })))
    .sort((a, b) => b.event.at - a.event.at)
  if (!events.length) return `<p class="brain-empty">${h(tr('Search activity will appear here after the first check.'))}</p>`
  return `<div class="brain-log">${events.map(({ item, event: e }) =>
    `<details data-found="${e.matches > 0}"><summary>
      <span class="brain-signal">${icon(e.matches ? 'check' : 'search', 16)}</span>
      <div><small>${h(date(e.at))} · ${h(channel(e))}</small><strong dir="auto">${h(item.topic)}</strong>
        <span>${h(e.matches ? tr('New match') : tr('No matches'))}${e.matches ? ' · ' + e.matches : ''}</span>
      </div>${icon('down', 16)}</summary>
      <div class="brain-detail">
        <p>${h(tr('Candidates reviewed'))} · <b>${e.candidates}</b></p>
        <div class="brain-query">${icon('search', 15)}<bdi>${h(e.query)}</bdi>
          ${e.matchedQuery ? icon('right', 14) + '<bdi>' + h(e.matchedQuery) + '</bdi>' : ''}</div>
        ${e.title ? `<p dir="auto"><b>${h(e.title)}</b> · ${h(e.site)}</p>` : ''}
        ${e.reason ? `<p dir="auto">${h(e.reason)}</p>` : ''}
        <button data-jump="${item.id}">${icon('route', 15)}${h(tr('Memory map'))}${icon('right', 15)}</button>
      </div></details>`).join('')}</div>`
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
          ${current.topic.toLowerCase() !== current.query ? `<bdi>${h(current.query)}</bdi>` : ''}
        </div>
        <div class="brain-branches">
          <button data-brain="recent">${icon('history', 15)}<small>${h(tr('Last checked'))}</small>
            <b>${h(row || current.checked ? date(row?.at || current.checked) : '—')}</b></button>
          <div>${icon('thumbUp', 15)}<small>${h(tr('Your ratings'))} · ${current.rated || 0}</small>
            <b>${current.lastVote ? h(tr('Last rating')) + ' · ' + h(rating) : '—'}</b></div>
          ${current.intentSource && current.intentChat ? `<a class="deep-link brain-source brain-hold"
            href="#/chats/${h(current.intentChat)}"><span>${icon('pause', 15)}${h(tr('Paused'))} ·
              ${h(tr('Open source chat'))}${icon('right', 14)}</span><bdi>${h(current.intentSource)}</bdi></a>` : ''}
        </div>
      </div>
      <footer>${radar(current)}${button('page', 'chat', tr('From Hex'), 'inbox', '')}</footer>
    </section>
  </div>`
}

// No personal records in shared state, storage, URLs or automatic refreshes
// on other pages. Discard the graph on hide, navigation and session loss.
export function brainPage(app: Workspace) {
  const view = required('#view')
  view.innerHTML = '<div id="brain" class="scroll"><div class="brain-shell"></div></div>'
  const root = required('#brain', view)
  const shell = required('.brain-shell', root)
  const owner = app.user
  const allowed = () => app.page === 'brain' && location.hash === '#/brain' && app.user === owner &&
    owner.authenticated && owner.role !== 'viewer' && owner.inboxAvailable && root.isConnected &&
    !document.hidden && !document.body.classList.contains('locked')
  const lifetime = new AbortController()
  let generation = 0, selected = '', tab = 'map', single = false
  let data: Radar | undefined
  function clear() {
    generation++
    data = undefined
    shell.replaceChildren()
  }
  function show() {
    if (!data || !allowed()) return
    const items = data.items
    const current = items.find(i => i.id === selected) || items[0]
    selected = current?.id || ''
    const pick = (name: string, glyph: string, text: string) =>
      `<button data-brain="${name}" aria-pressed="${name === tab}">${icon(glyph, 16)}${h(text)}</button>`
    shell.innerHTML = `<header><span>${icon('shield', 15)}${h(tr('Private to you'))}</span>
      <button data-brain="refresh" class="icon" aria-label="${h(tr('Refresh'))}">${icon('refresh', 16)}</button></header>
      <div class="brain-modes">${pick('map', 'route', tr('Memory map'))}${pick('log', 'history', tr('Activity log'))}</div>
      ${!current ? `<section class="brain-empty"><span class="hex" data-pose="found" aria-hidden="true"></span>
          <p>${h(data.enabled ? tr('No suggestions yet.') : tr('Remember my interests'))}</p>
          ${radar()}${button('page', 'settings', tr('Set up'), 'inbox', '')}</section>` :
        tab === 'map' ? map(items, current) :
          (single ? `<button data-brain="log" class="brain-back">${icon('left', 15)}${h(tr('Activity log'))}</button>` : '') +
            journal(single ? [current] : items)}`
  }
  async function load() {
    const n = ++generation
    if (!allowed()) return
    if (!data) shell.innerHTML = `<p role="status">${h(tr('Loading…'))}</p>`
    try {
      const result = await app.api('radar', { action: 'brain', expected: { tenant: owner.tenant, username: owner.username } })
      if (n !== generation || !allowed()) return
      if (!validRadar(result) || !result.items.every(i => Array.isArray(i.activity) && i.activity.length <= 8 &&
          i.activity.every(validDecision))) throw Error()
      data = result
      show()
    } catch {
      if (n !== generation || !allowed()) return
      clear()
      shell.innerHTML = `<p role="alert">${h(tr('Could not refresh Radar. Try again.'))}</p>
        <button data-brain="refresh" class="secondary">${h(tr('Refresh'))}</button>`
    }
  }
  root.addEventListener('click', event => {
    if (!event.isTrusted || !allowed() || !(event.target instanceof Element)) return
    const trigger = event.target.closest<HTMLButtonElement>('button')
    if (!trigger) return
    const { brain, node, jump } = trigger.dataset
    if (brain === 'refresh') return void load()
    if (!data) return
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
  const observer = new MutationObserver(() => {
    if (!root.isConnected || !allowed()) clear()
    if (!root.isConnected || !owner.authenticated || document.body.classList.contains('locked')) {
      lifetime.abort()
      observer.disconnect()
    }
  })
  observer.observe(view, { childList: true })
  observer.observe(document.body, { attributes: true, attributeFilter: ['class'] })
  document.addEventListener('visibilitychange', () => document.hidden ? clear() : void load(), { signal: lifetime.signal })
  app.modal.addEventListener('close', () => { if (allowed()) void load() }, { signal: lifetime.signal })
  void load()
}
