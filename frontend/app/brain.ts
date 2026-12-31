import { icon } from '../art.js'
import { button, date, h } from '../controls.js'
import { required } from '../dom.js'
import { tr } from '../i18n.js'
import type { Radar, RadarItem, RadarPreference, SearchDecision } from '../types.js'
import { pauseReason, ruleAction, validRadar, validTitleWord } from './radar.js'
import type { Workspace } from './workspace.js'

function validDecision(row: SearchDecision) {
  return row && ['feed', 'web', 'cars', 'mixed', 'reference'].includes(row.route) &&
    Number.isSafeInteger(row.at) && row.at > 0 && row.at <= 8640000000000000 &&
    Number.isInteger(row.candidates) && row.candidates >= 0 && row.candidates <= 112 &&
    (row.hidden === undefined || Number.isInteger(row.hidden) && row.hidden > 0 &&
      row.hidden + row.matches <= row.candidates && row.matchedQuery == null) &&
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
        ${e.hidden ? `<p class="brain-hidden">${h(tr('Hidden by your rule'))} · <b>${e.hidden}</b></p>` : ''}
        <div class="brain-query">${icon('search', 15)}<bdi>${h(e.query)}</bdi>
          ${e.matchedQuery ? icon('right', 14) + '<bdi>' + h(e.matchedQuery) + '</bdi>' : ''}</div>
        ${e.title ? `<p dir="auto"><b>${h(e.title)}</b> · ${h(e.site)}</p>` : ''}
        ${e.reason ? `<p dir="auto">${h(e.reason)}</p>` : ''}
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
      ${rule(current)}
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
  const expected = { tenant: owner.tenant, username: owner.username }
  const allowed = () => app.page === 'brain' && location.hash === '#/brain' && app.user === owner &&
    owner.tenant === expected.tenant && owner.username === expected.username &&
    owner.authenticated && owner.role !== 'viewer' && owner.inboxAvailable && root.isConnected &&
    !document.hidden && !document.body.classList.contains('locked')
  const lifetime = new AbortController()
  let generation = 0, selected = '', tab = 'map', single = false
  let data: Radar | undefined
  let writing: Promise<void> | undefined
  function clear() {
    generation++
    data = undefined
    shell.removeAttribute('aria-busy')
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
  async function load(change?: { topic: RadarItem; preference: RadarPreference | null }) {
    if (!allowed() || shell.hasAttribute('aria-busy')) return
    const n = ++generation
    const active = () => n === generation && allowed()
    shell.setAttribute('aria-busy', 'true')
    for (const control of shell.querySelectorAll<HTMLButtonElement | HTMLInputElement>('button,input')) control.disabled = true
    if (!data) shell.innerHTML = `<p role="status">${h(tr('Loading…'))}</p>`
    try {
      // On return to a hidden tab, wait for the pending write before reading
      // again. Never use its response to repopulate the discarded map.
      if (writing) await writing
      if (!active()) return
      if (change && data) {
        const { topic, preference } = change
        const revision = data.revision
        const pending = app.api('radar', { action: 'preference', item: topic.id, preference, expected, revision })
        writing = pending.then(() => {}, () => {})
        const result = await pending
        if (!active() || !data) return
        if (!validRadar(result) || result.revision === revision) throw Error()
        const row = result.items.find(i => i.id === topic.id)
        if (!row || row.status === 'noticed' || row.query !== topic.query || row.web !== topic.web ||
            row.scout !== topic.scout || row.intentPaused !== topic.intentPaused ||
            row.preference?.mode !== preference?.mode || row.preference?.term !== preference?.term) throw Error()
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
    if (!event.isTrusted || !allowed() || !(event.target instanceof Element)) return
    const trigger = event.target.closest<HTMLButtonElement>('button')
    if (!trigger || trigger.disabled || !shell.contains(trigger) || trigger.closest('[inert]') ||
        shell.hasAttribute('aria-busy')) return
    const { brain, node, jump } = trigger.dataset
    if (brain === 'refresh') return void load()
    if (!data) return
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
  const observer = new MutationObserver(() => {
    if (!root.isConnected || !allowed()) clear()
    if (!root.isConnected || !owner.authenticated || document.body.classList.contains('locked')) {
      lifetime.abort()
      observer.disconnect()
    }
  })
  observer.observe(view, { childList: true })
  observer.observe(document.body, { attributes: true, attributeFilter: ['class'] })
  window.addEventListener('hashchange', () => { if (!allowed()) clear() }, { signal: lifetime.signal })
  window.addEventListener('pagehide', clear, { signal: lifetime.signal })
  window.addEventListener('pageshow', event => { if (event.persisted) void load() }, { signal: lifetime.signal })
  document.addEventListener('visibilitychange', () => document.hidden ? clear() : void load(), { signal: lifetime.signal })
  app.modal.addEventListener('close', () => { if (allowed()) void load() }, { signal: lifetime.signal })
  void load()
}
