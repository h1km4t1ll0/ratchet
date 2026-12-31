import { icon } from '../art.js'
import { h } from '../controls.js'
import { tr } from '../i18n.js'
import type { Radar, RadarHistory, RadarSuggestion, User } from '../types.js'
import { button, retryNote } from './scout.js'
import type { Workspace } from './workspace.js'

// Event IDs and cursors can exceed the exact integer range of Number.
const sequence = (s: string) => typeof s === 'string' && /^[1-9][0-9]{0,18}$/.test(s)
const text = (value: string) => typeof value === 'string' && value.trim().length > 0
function valid(page: RadarHistory) {
  return page && (page.cursor === '' || sequence(page.cursor)) &&
    Array.isArray(page.items) && page.items.length <= 20 && page.items.every(item =>
      item && sequence(item.event) && typeof item.chat === 'string' && /^[a-zA-Z0-9_-]{0,64}$/.test(item.chat) &&
      [item.source, item.query, item.topic].every(text))
}

export function followed(profile: Radar, suggestion: RadarSuggestion) {
  return profile.items.find(item => item.status !== 'noticed' && item.query === suggestion.query.toLowerCase())
}

function card(row: RadarSuggestion, saved: boolean, chatTitle?: string) {
  return `<article data-event="${h(row.event)}" tabindex="-1">
    <div class="radar-line">
      <h4 dir="auto">${h(row.topic)}</h4>
      ${row.chat ? `<a class="deep-link radar-source" href="#/chats/${h(row.chat)}" title="${h(tr('Open source chat'))}">
        ${icon('chat', 14)}<bdi>${h(chatTitle || tr('Open source chat'))}</bdi>${icon('right', 14)}
      </a>` : ''}
    </div>
    <blockquote dir="auto">${h(row.source)}</blockquote>
    <div class="radar-line">
      <span class="radar-phrase">${icon('search', 15)}<bdi>${h(row.query)}</bdi></span>
      ${saved ? `<span class="radar-followed">${icon('check', 16)}${h(tr('Watching'))}</span>` :
        button('follow', tr('Follow'), 'plus', 'secondary')}
    </div>
  </article>`
}

function session() {
  return { cursor: '', cursors: new Set<string>(), rows: new Map<string, RadarSuggestion>(), loading: false }
}

// A preview lives only in this dialog. Back also abandons an in-flight
// scan so a later response cannot overwrite a new preview or reveal quotes.
export function reviewHistory(app: Workspace, owner: User, root: HTMLElement, active: () => boolean, fail: () => void) {
  let current: ReturnType<typeof session> | undefined
  function clear() { current = undefined }

  function show(profile: Radar, target?: string) {
    if (!active() || !current) return
    const { rows, cursor, loading } = current
    const titles = new Map(app.state.sessions.map(chat => [chat.id, chat.title]))
    root.innerHTML = `<section class="radar-history">
      <div class="radar-line radar-back">
        ${button('historyBack', tr('Back'), 'left')}<h3>${h(tr('Review past chats'))}</h3>
      </div>
      <p>${h(tr('Only follow your own interests. Older messages may be from someone else in this workspace.'))}</p>
      ${profile.scout ? `<p class="radar-sharing">${icon('globe', 16)}
        ${profile.instant ? h(tr('Web alerts are on. Hex searches for the phrase below when you follow a topic.')) + ' ' + h(retryNote()) :
          h(tr('Daily web digest is on. When you follow a topic, the browser uses the search phrase shown below.'))}
      </p>` : ''}
      ${Array.from(rows.values(), row => card(row, !!followed(profile, row), titles.get(row.chat))).join('')}
      ${loading ? `<p role="status">${h(tr('Loading…'))}</p>` :
        (!rows.size ? `<p class="radar-empty">${icon('search', 18)}${h(tr('No matches'))}</p>` : '') +
        (cursor ? button('older', tr('Show older'), 'down', 'secondary') : '')}
    </section>`
    if (loading) {
      for (const control of root.querySelectorAll<HTMLButtonElement>('[data-radar=follow]')) control.disabled = true
    }
    if (target) root.querySelector<HTMLElement>(target)?.focus({ preventScroll: true })
  }

  async function preview(profile: Radar, older: boolean) {
    if (!profile.enabled || !profile.historyAvailable || current?.loading || !active()) return
    if (!older) current = session()
    if (!current || (older && !current.cursor)) return
    const scan = current
    const expected = { tenant: owner.tenant, username: owner.username }
    const before = scan.rows.size
    scan.loading = true
    if (!older) root.scrollTop = 0
    show(profile, older ? undefined : '[data-radar=historyBack]')
    try {
      // Avoid a click for each empty batch. Bound the work on long histories.
      for (let n = 0; n < 5; n++) {
        const page = await app.api('radarHistory', { expected, revision: profile.revision, cursor: scan.cursor })
        if (!active() || current !== scan) return
        if (!valid(page) || scan.cursors.has(page.cursor)) throw Error()
        scan.cursor = page.cursor
        scan.cursors.add(page.cursor)
        for (const row of page.items) {
          if (!scan.rows.has(row.event)) scan.rows.set(row.event, row)
        }
        if (!scan.cursor || scan.rows.size > before) break
      }
      scan.loading = false
      show(profile, older ? undefined : '[data-radar=historyBack]')
      if (older) {
        const firstNew = root.querySelectorAll('article')[before]
        const target = firstNew || root.querySelector<HTMLElement>('[data-radar=older], [data-radar=historyBack]')
        target?.focus({ preventScroll: true })
        firstNew?.scrollIntoView({ block: 'nearest' })
      }
    } catch {
      if (active() && current === scan) fail()
    }
  }

  function selection(control: HTMLButtonElement, profile: Radar) {
    if (!current || current.loading || !profile.enabled || !profile.historyAvailable) return
    const row = current.rows.get(control.closest<HTMLElement>('article')?.dataset.event || '')
    if (row && !followed(profile, row)) return row
    return undefined
  }
  return { preview, clear, show, selection }
}
