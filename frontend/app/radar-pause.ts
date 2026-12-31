import { icon } from '../art.js'
import { date, h } from '../controls.js'
import { tr } from '../i18n.js'
import type { Radar, RadarItem } from '../types.js'
import { button, validPublished } from './scout.js'

export function validIntent(item: RadarItem) {
  const { intentPaused, intentReason, intentChat, intentSource, intentAt, status, scout, nextRun, web } = item
  const empty = intentReason === undefined && intentChat === undefined && intentSource === undefined && intentAt === undefined
  if (intentPaused !== true) return empty && (intentPaused === undefined || intentPaused === false)
  if (status === 'noticed' || scout !== false || nextRun !== 0 || typeof web !== 'boolean') return false
  // The hold survives a deleted source or withdrawn memory permission.
  if (empty) return true
  return typeof intentReason === 'string' && ['postponed', 'cancelled', 'purchased', 'budget', 'changed'].includes(intentReason) &&
    typeof intentChat === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(intentChat) &&
    intentChat !== 'mission' && !intentChat.startsWith('job-') &&
    typeof intentSource === 'string' && !!intentSource.trim() && [...intentSource].length <= 160 &&
    !/[\p{Cc}\u202A-\u202E\u2066-\u2069]/u.test(intentSource) && validPublished(intentAt)
}

export function pauseReason(item: RadarItem) {
  switch (item.intentReason) {
    case 'postponed': return tr('Purchase postponed')
    case 'cancelled': return tr('Search cancelled')
    case 'purchased': return tr('Already purchased')
    case 'budget': return tr('Budget changed')
    case 'changed': return tr('Goal changed')
    default: return tr('Paused')
  }
}

// Draw private evidence as text. Only the validated chat ID determines the link.
export function source(text: string, chat: string, created?: number) {
  return `<blockquote dir="auto">${h(text)}</blockquote>
    <div class="radar-origin">
      <a class="deep-link radar-source" href="#/chats/${h(chat)}">${h(tr('Open source chat'))}${icon('right', 14)}</a>
      ${created === undefined ? '' : `<time>${h(date(created))}</time>`}
    </div>`
}

function evidence(item: RadarItem) {
  return item.intentSource && item.intentChat ? source(item.intentSource, item.intentChat, item.intentAt) :
    `<small>${h(tr('Source no longer available'))}</small>`
}

export function hold(item: RadarItem) {
  return `<div class="radar-node radar-watch radar-hold">
    <div class="radar-lookup">
      <b>${icon('pause', 16)}${h(pauseReason(item))}</b>
      <strong dir="auto">${h(item.query)}</strong>
      ${evidence(item)}
      <small>${h(tr('Hex will wait for you to resume this topic.'))}</small>
    </div>
    ${button('reviewPause', tr('Review pause'), 'right', 'secondary')}
    ${item.web ? button('web', tr('Stop web searches'), 'pause') : ''}
  </div>`
}

export type Resume = 'resumeLocal' | 'resumeInterest'

const webAllowed = (item: RadarItem, profile: Radar) => item.web === true && profile.webAvailable === true

export function reviewPause(root: HTMLElement, profile: Radar, item: RadarItem) {
  const web = webAllowed(item, profile)
  const { revision } = profile
  const { id, query } = item
  root.innerHTML = `<section class="radar-confirm">
    <h3>${h(pauseReason(item))} · <bdi>${h(item.topic)}</bdi></h3>
    <div class="radar-permission radar-hold">
      <strong class="radar-query" dir="auto">${h(query)}</strong>
      ${evidence(item)}
    </div>
    <p>${h(tr('Check the original query before resuming. Hex has not changed it.'))}</p>
    <p>${h(tr('Resuming locally keeps web searches off for this topic.'))}</p>
    ${web ? `<p>${h(tr('Resuming web searches uses the original query. Your correction stays private.'))}</p>` : ''}
    <div class="radar-controls">
      ${button('cancel', tr('Keep paused'), 'pause', 'secondary')}
      ${button('resumeLocal', tr('Resume locally'), 'play', 'secondary')}
      ${web ? button('resumeInterest', tr('Resume web searches'), 'globe', 'secondary') : ''}
    </div>
  </section>`
  const cancel = root.querySelector<HTMLButtonElement>('[data-radar=cancel]')
  const local = root.querySelector('[data-radar=resumeLocal]')
  const online = root.querySelector('[data-radar=resumeInterest]')
  cancel?.focus()
  root.scrollTop = 0

  // Only an original button may approve the scope shown for this revision.
  return (control: Element, current: Radar, selected?: RadarItem): Resume | 'cancel' | undefined => {
    if (control === cancel) return 'cancel'
    if (current !== profile || revision !== current.revision || selected !== item || selected.id !== id ||
        !selected.intentPaused || selected.query !== query) return
    if (control === local) return 'resumeLocal'
    if (control === online && web && webAllowed(selected, current)) return 'resumeInterest'
    return undefined
  }
}

// A per-topic decision cannot authorize changes to any other topic.
export function resumed(before: Radar | undefined, after: Radar, id: string, action: Resume) {
  if (!before || before.items.length !== after.items.length || before.scout !== after.scout ||
      before.instant !== after.instant || before.hour !== after.hour || before.zone !== after.zone ||
      before.rankRatings !== after.rankRatings) return false
  const old = new Map(before.items.map(item => [item.id, item]))
  if (!old.get(id)?.intentPaused) return false
  const identity = ['query', 'topic', 'chat', 'created', 'source', 'firstChat', 'firstSource', 'firstCreated', 'learned'] as const
  const hold = ['intentPaused', 'intentReason', 'intentSource', 'intentChat', 'intentAt', 'web', 'scout'] as const
  return after.items.every(item => {
    const prior = old.get(item.id)
    if (!prior || identity.some(key => prior[key] !== item[key]) || prior.preference?.mode !== item.preference?.mode ||
        prior.preference?.term !== item.preference?.term) return false
    if (item.id !== id) return hold.every(key => prior[key] === item[key])
    if (item.intentPaused !== false || item.status === 'noticed') return false
    return action === 'resumeLocal' ? item.web === false && item.scout === false && item.nextRun === 0 :
      webAllowed(prior, before) && item.web === true
  })
}
