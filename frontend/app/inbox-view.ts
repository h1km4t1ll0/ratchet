import { icon } from '../art.js'
import { date, h } from '../controls.js'
import { tr } from '../i18n.js'
import type { Inbox, InboxMessage, RadarItem, RadarLink } from '../types.js'
import { alternatives, listing, matched, publication, validMatch, validPublished } from './scout.js'

const uuid = (s: string) => typeof s === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(s)
const time = (n: number) => Number.isSafeInteger(n) && n >= 0 && n <= 8640000000000000
const link = (row: RadarLink) => row && validPublished(row.publishedAt) && [row.title, row.url, row.site, row.excerpt].every(s => typeof s === 'string')
const chat = (s: string) => typeof s === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(s)

export function validInbox(data: Inbox) {
  return data && uuid(data.revision) && typeof data.passive === 'boolean' &&
    Array.isArray(data.messages) && data.messages.length <= 50 &&
    data.messages.every(m => m && uuid(m.id) && uuid(m.item) && time(m.created) && link(m) && chat(m.chat) && validMatch(m.matchedQuery) &&
      (m.learned === undefined || m.learned === false || m.learned === true && !!m.firstSource && m.firstChat !== m.chat) &&
      [m.topic, m.source, m.query, m.reason].every(s => typeof s === 'string') &&
      (m.firstSource === undefined && m.firstChat === undefined ||
        typeof m.firstSource === 'string' && m.firstChat !== undefined && chat(m.firstChat)) &&
      (m.context === undefined || Array.isArray(m.context) && m.context.length <= 3 && m.context.every(s => typeof s === 'string')) &&
      [m.seen, m.opened, m.bundle, m.ignored].every(b => typeof b === 'boolean') && [-1, 0, 1].includes(m.vote) &&
      Array.isArray(m.alternatives) && m.alternatives.length <= 2 && m.alternatives.every(link) &&
      Array.isArray(m.replies) && m.replies.length <= 10 && m.replies.every(r =>
        r && time(r.created) && typeof r.input === 'string' && typeof r.answer === 'string')) &&
    new Set(data.messages.map(m => m.id)).size === data.messages.length
}

const btn = (key: string, title: string, glyph: string, extra = '') =>
  `<button type="button" data-inbox="${key}" ${extra}>${icon(glyph, 16)}${h(title)}</button>`

export function shell(mail: string, agenda: boolean) {
  return `<section id="inbox">
    <div class="inbox-bar">
      <span>${icon('shield', 16)}${h(tr('Private to you'))}</span>
      <button type="button" data-act="radar" aria-label="${h(tr('Hex Radar'))}">${icon('orbit', 17)}<span>${h(tr('Hex Radar'))}</span></button>
      ${mail}
      ${btn('preferences', '', 'settings', `aria-label="${h(tr('Settings'))}" aria-expanded="false"`)}
    </div>
    <div class="inbox-options" hidden></div>
    ${agenda ? '<div class="agenda-tools"></div>' : ''}
    <div class="scroll">${agenda ? '<section id="agenda-interests" hidden></section><section class="agenda-feed"></section>' : ''}<div class="inbox-thread"><p role="status">${h(tr('Loading…'))}</p></div></div>
    <div class="inbox-compose"></div>
  </section>`
}

export function preferences(enabled: boolean) {
  return `<button type="button" role="switch" aria-checked="${enabled}" data-inbox="passive">
    <span>${h(tr('Learn from skipped suggestions'))}
    <small>${h(tr('If you view a suggestion and leave it unopened for 24 hours, Hex may show fewer like it.'))}</small></span>
    <i></i>
  </button>`
}

export function empty() {
  return `<div class="inbox-empty">
    <span class="hex" aria-hidden="true" data-pose="found"></span>
    <h2>${h(tr('From Hex'))}</h2>
    <p>${h(tr('I’ll send my finds here. Choose what to follow in Radar.'))}</p>
    <button class="secondary" type="button" data-act="radar">${icon('orbit')}${h(tr('Hex Radar'))}</button>
  </div>`
}

function evidence(text: string, id: string) {
  return `<blockquote dir="auto">${h(text)}</blockquote>
    <a class="deep-link" href="#/chats/${h(id)}">${h(tr('Open source chat'))}${icon('right', 14)}</a>`
}
function byline(created: number, user = false) {
  return `<div class="inbox-byline">${user ? '' : '<span class="hex" aria-hidden="true" data-pose="found"></span>'}
    <b>${h(user ? tr('You') : tr('Hex'))}</b><time>${h(date(created))}</time></div>`
}

export function delivery(m: InboxMessage) {
  // Reuse Radar’s exact destination checks. Nothing in an excerpt or a
  // follow-up is interpreted as rich text, a command or a navigation target.
  const item: RadarItem = { ...m, status: 'found', checked: m.created }
  const site = publication(item)
  return `<article data-delivery="${m.id}" data-seen="${m.seen}" data-opened="${m.opened}">
    ${byline(m.created)}
    <div class="inbox-hit" ${!m.seen && site ? `data-exposure="${m.id}"` : ''}>
      <p>${h(tr('Here’s what I found for you.'))} <strong dir="auto">${h(m.topic)}</strong></p>
      ${site ? `<div class="inbox-results">${listing(item, alternatives(item))}</div>` : `<p>${h(tr('No matches'))}</p>`}
    </div>
    <div class="inbox-actions">
      ${site ? btn('up', tr('Useful'), 'thumbUp', `aria-pressed="${m.vote === 1}" ${m.vote ? 'disabled' : ''}`) +
        btn('down', tr('Not for me'), 'thumbDown', `aria-pressed="${m.vote === -1}" ${m.vote ? 'disabled' : ''}`) : ''}
      ${m.replies.length < 10 && site ? btn('reply', tr('Reply'), 'chat') : ''}
    </div>
    <details>
      <summary>${h(tr('Why this matched'))}${m.learned ? ' · ' + h(tr('Linked across two chats')) : ''}</summary>
      ${m.reason ? `<p dir="auto">${h(m.reason)}</p>` : ''}
      <p>${icon('search', 15)} <bdi>${h(m.query)}</bdi></p>${matched(item)}
      ${m.context?.length ? `<p>${h(tr('Interests'))} · ${m.context.map(t => `<bdi>${h(t)}</bdi>`).join(' · ')}</p>` : ''}
      ${m.firstSource && m.firstChat ? evidence(m.firstSource, m.firstChat) : ''}
      ${evidence(m.source, m.chat)}
      <button type="button" class="interest-source" data-inbox="trace">${icon('route', 15)}${h(tr('View search in Hex Brain'))}${icon('right', 14)}</button>
      ${m.learned ? `<button type="button" class="interest-source" data-act="radar" data-topic="${m.item}">${icon('orbit', 15)}${h(tr('Hex Radar'))}${icon('right', 14)}</button>` : ''}
    </details>
    ${m.replies.map(r => `<div class="inbox-mine">${byline(r.created, true)}<p dir="auto">${h(r.input)}</p></div>
      <div class="inbox-answer">${byline(r.created)}<p dir="auto">${h(r.answer)}</p></div>`).join('')}
  </article>`
}

export function composer(m: InboxMessage, codex: boolean) {
  return `<div class="inbox-box" data-reply="${m.id}">
    <div class="inbox-target">${icon('chat', 15)}<span>${h(tr('Reply'))} · <bdi>${h(m.topic)}</bdi></span>
      ${btn('cancel', '', 'close', `aria-label="${h(tr('Cancel'))}"`)}
    </div>
    <textarea rows="2" dir="auto" maxlength="500" aria-label="${h(tr('Reply'))}"
      placeholder="${h(tr('Ask why, give feedback or change your budget'))}"></textarea>
    <div class="inbox-send">
      ${codex ? `<label><input type="checkbox" data-codex>${h(tr('Ask Codex'))}</label>` : ''}
      ${btn('send', tr('Send'), 'arrow', 'class="primary"')}
    </div>
    ${codex ? `<small class="inbox-disclosure">${h(tr('For one answer, Codex receives your reply, this suggestion, up to four previous exchanges here and private Radar topics across chats. No mail or tools.'))}</small>` : ''}
  </div>`
}
