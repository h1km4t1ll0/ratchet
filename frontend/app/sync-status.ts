import type { SyncSource } from '../types.js'
import { date, h } from '../controls.js'
import { tr } from '../i18n.js'
import { icon } from '../art.js'

const instant = (ms: number) => Number.isSafeInteger(ms) && ms > 0 && ms <= 8640000000000000

// Reports come from the account server. Legacy sources have no report.
// Accept only the three public fields, even when displaying an error.
export function validReport(link: SyncSource) {
  const receipt = link.health
  if (receipt === undefined || receipt === null) return true
  if (!link.enabled || typeof receipt !== 'object' || Object.keys(receipt).length !== 3 ||
      !instant(receipt.seen)) return false
  if (receipt.status === 'blocked') return receipt.next === 0
  if (receipt.status !== 'retry' && (receipt.status !== 'ok' || !link.checked)) return false
  return instant(receipt.next) && receipt.next > receipt.seen
}

// A successful import is a historical fact. A late report could mean a
// suspended laptop, an outage or a stopped worker. Give it five minutes.
export function needsAttention(link: SyncSource, now = Date.now()) {
  const { health } = link
  return link.enabled && !!health && (health.status === 'blocked' || now > health.next + 300000)
}

function summary(link: SyncSource, now: number) {
  const { health } = link
  if (!link.enabled) return ['stopped', 'pause', tr('Stopped')]
  if (!health) return ['waiting', 'clock', tr('Sync allowed'), tr('No sync report yet.')]
  if (health.status === 'blocked') return ['blocked', 'shield', tr('Reconnect to resume'),
    tr('Review this source in the terminal and authorize it again.')]
  if (needsAttention(link, now)) return ['late', 'clock', tr('Sync report overdue'),
    tr('Check the sync process on the computer running Ratchet.')]
  if (health.status === 'retry') return ['retry', 'refresh', tr('Retry scheduled')]
  return ['ok', 'check', tr('Last sync succeeded')]
}

export function report(link: SyncSource, now = Date.now()) {
  const [state, glyph, label, advice] = summary(link, now)
  const { health } = link
  const when = !health || !link.enabled ? '' : health.next && state !== 'late' ?
    tr('Next check') + ' · ' + date(health.next) : tr('Last report') + ' · ' + date(health.seen)
  return `<div class="sync-report" data-state="${state}">
    <span>${icon(glyph, 15)}${h(label)}</span>${when ? `<small>${h(when)}</small>` : ''}
    ${advice ? `<small>${h(advice)}</small>` : ''}</div>`
}
