import { icon } from '../art.js'
import { h } from '../controls.js'
import { locale, tr } from '../i18n.js'
import type { Radar, RadarItem, RadarLink } from '../types.js'

export type ScoutAction = { action: 'scout'; enabled: boolean; instant?: boolean; hour: number; zone: string; revision: string }
export const button = (action: string, text: string, glyph: string, style = 'quiet') =>
  `<button type="button" class="${style}" data-radar="${action}">${icon(glyph, 16)}${h(text)}</button>`

const validHour = (hour: number) => Number.isInteger(hour) && hour >= 0 && hour <= 23
const epoch = (n: unknown) => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 && n <= 8640000000000000
export const validPublished = (t?: number) => t === undefined || epoch(t) && t > 0
export const validMatch = (q?: string) => q === undefined || typeof q === 'string' && q.length <= 210 && !!q.trim()
function validZone(zone: string) {
  if (!zone || zone.length > 80 || !/^(?:UTC|GMT|[A-Za-z]+(?:\/[A-Za-z0-9_+-]+)+)$/.test(zone)) return false
  try { new Intl.DateTimeFormat('en', { timeZone: zone }); return true } catch { return false }
}

// An older server may only offer per-topic web search. Never infer consent
// or a digest's provenance from a URL, a topic or the current permission.
export function validScout(profile: Radar) {
  const { scout, hour, zone, nextRun, instant } = profile
  if (instant !== undefined && (typeof instant !== 'boolean' || scout === undefined || instant && !scout)) return false
  if (scout === undefined) {
    if (hour !== undefined || zone !== undefined || nextRun !== undefined) return false
  } else if (typeof scout !== 'boolean' || (scout && !profile.enabled) ||
      hour === undefined || !validHour(hour) || !epoch(nextRun) || typeof zone !== 'string' ||
      (zone || scout) && !validZone(zone)) return false
  return profile.items.every(({ scout: active, web, bundle, alternatives, nextRun, matchedQuery, publishedAt }) =>
    validPublished(publishedAt) && validMatch(matchedQuery) &&
    (active === undefined || typeof active === 'boolean' && (!active || scout && web)) &&
    (bundle === undefined || typeof bundle === 'boolean' && (!bundle || scout !== undefined)) &&
    (nextRun === undefined || epoch(nextRun)) &&
    (alternatives === undefined || Array.isArray(alternatives) && alternatives.length <= 2 &&
      alternatives.every(a => a && validPublished(a.publishedAt) && [a.title, a.url, a.excerpt, a.site].every(s => typeof s === 'string'))))
}

const clock = (hour: number) => String(hour).padStart(2, '0') + ':00'
function localZone() {
  const name = Intl.DateTimeFormat().resolvedOptions().timeZone
  return validZone(name) ? name : 'UTC'
}
export function nextCheck(epoch: number | undefined, zone: string | undefined) {
  if (!epoch || !zone) return ''
  const date = new Date(epoch)
  const time = date.toLocaleString(locale, {
    timeZone: zone, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  })
  return `${h(tr('Next run'))} · <time datetime="${date.toISOString()}">${h(time)}</time>`
}

export function modeTitle({ scout, instant }: Radar) {
  if (instant === undefined || scout && !instant) return tr('Daily web digest')
  return instant ? tr('As soon as found') : tr('Web alerts')
}

export function modeDetail({ scout, instant, hour = 19, zone, nextRun }: Radar) {
  if (!scout) return h(tr('Hex picks sites and brings back up to three matches per topic.'))
  const next = nextCheck(nextRun, zone)
  if (instant) return h(tr('Every 30 minutes')) + (next ? ' · ' + next + ' · ' + h(zone || '') : '')
  return (next || h(tr('Every day')) + ' · ' + clock(hour)) + ' · ' + h(zone || '')
}

export function digest(profile: Radar, admin: boolean) {
  const { scout, webAvailable, hour } = profile
  if (scout === undefined || hour === undefined) return ''
  return `<section class="radar-scout" data-enabled="${scout}">
    <div class="radar-schedule">
      ${icon('globe', 21)}
      <div><b>${h(modeTitle(profile))}</b>
      <small>${webAvailable ? modeDetail(profile) : h(tr('Web search is unavailable on this server.')) +
        (admin ? ' <code>./ratchet discovery</code>' : '')}</small></div>
    </div>
    <div class="radar-actions">
      ${webAvailable ? button('scout', scout ? tr('Edit') : tr('Set up'), scout ? 'clock' : 'right', 'secondary') : ''}
      ${scout ? button('stopScout', tr('Stop'), 'pause') : ''}
    </div></section>`
}

export const retryNote = () => tr('If nothing qualifies, Hex may retry once with a shorter query or add “news” in English or Russian.')

function modes(instant: boolean) {
  return `<div class="radar-modes" role="radiogroup" aria-labelledby="radar-mode-title">
    <label><input type="radio" name="radar-mode" value="instant" aria-describedby="radar-speed" ${instant ? 'checked' : ''}>
      ${h(tr('As soon as found'))}</label>
    <label><input type="radio" name="radar-mode" value="daily" ${instant ? '' : 'checked'}>
      ${h(tr('Daily web digest'))}</label>
  </div>
  <div class="radar-fast">
    <p id="radar-speed">${h(tr('Hex checks each topic now, then every 30 minutes. Matches go straight to “From Hex”. Read or rate a match to resume checks.'))}</p>
    <p>${h(tr('Articles must be from the last 7 days. Hex checks Drom listings live.'))} ${h(retryNote())}</p>
  </div>`
}

export function consent({ hour = 19, zone, scout, instant }: Radar) {
  const local = localZone()
  return `<div class="radar-confirm">
    <h3 id="radar-mode-title">${h(instant === undefined ? tr('Daily web digest') : tr('Web alerts'))}</h3>
    <p>${h(tr('Hex checks public sites in Docker for current and future interests. You can stop searches for any topic.'))}</p>
    ${instant === undefined ? '' : modes(!scout || instant)}
    <div class="radar-time">
      <label for="radar-hour">${h(tr('Every day'))} <output for="radar-hour">${clock(hour)}</output></label>
      <input id="radar-hour" type="range" min="0" max="23" step="1" value="${hour}" aria-valuetext="${clock(hour)}">
      <small>${icon('clock', 15)}${h(zone || local)}</small>
      ${zone && zone !== local ? `<label class="radar-local"><input type="checkbox" id="radar-local">${h(tr('Use local time'))} · ${h(local)}</label>` : ''}
    </div>
    <p class="radar-privacy">${icon('shield', 17)}${h(tr('Bing, Drom, Google News or Wikipedia may receive search terms, including your city and budget. Hex keeps your chat history private.'))}</p>
    <div class="radar-controls">${button('cancel', tr('Cancel'), 'close', 'secondary')}
      ${button('confirm', scout ? tr('Save') : tr('Allow web searches'), 'check', 'primary')}</div>
  </div>`
}

export function changeHour(input: HTMLInputElement) {
  const value = clock(input.valueAsNumber)
  input.setAttribute('aria-valuetext', value)
  const output = input.closest('.radar-time')?.querySelector('output')
  if (output) output.value = value
}

export function schedule(root: Element, profile: Radar, enabled: boolean): ScoutAction | undefined {
  const { revision, scout, webAvailable } = profile
  if (scout === undefined || (enabled ? !webAvailable : !scout)) return
  const mode = root.querySelector<HTMLInputElement>('[name=radar-mode]:checked')?.value
  if (enabled && profile.instant !== undefined && mode !== 'daily' && mode !== 'instant') return
  const instant = enabled && mode === 'instant'
  // The hidden slider must not change a saved daily schedule.
  const hour = enabled && !instant ? root.querySelector<HTMLInputElement>('#radar-hour')?.valueAsNumber : profile.hour
  const zone = enabled && (!profile.zone || !instant && root.querySelector('#radar-local:checked')) ? localZone() : profile.zone
  if (hour !== undefined && validHour(hour) && zone && validZone(zone))
    return { action: 'scout', revision, hour, zone, enabled, ...(profile.instant === undefined ? {} : { instant }) }
  return undefined
}

type Link = Pick<RadarItem, 'title' | 'url' | 'site' | 'excerpt'>
function webHost(site: string, url: string) {
  if (!site || site.length > 80 || !url.startsWith('https://' + site + '/') ||
      !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/.test(site) ||
      /\.(?:local|localdomain|internal|lan|home|invalid|localhost|test|example|onion|arpa|corp|intranet)$/.test(site) ||
      /[\s\\?#@\p{Cc}\p{Cf}]/u.test(url) || /%(?:0[0-9a-f]|1[0-9a-f]|7f|2f|5c)/i.test(url) ||
      /\/(?:admin|logout|login|unsubscribe|delete|checkout|cart|wp-admin)(?:\/|$)/i.test(url)) return ''
  try {
    const target = new URL(url)
    return target.href === url && target.hostname === site ? site : ''
  } catch { return '' }
}

// The legacy providers retain their exact URL grammar, even inside a digest.
function publisher({ url, site }: Link, bundle: boolean) {
  if (url.length > 1024 || bundle && !site) return ''
  if (!site || site === 'news.ycombinator.com')
    return /^https:\/\/news\.ycombinator\.com\/item\?id=[1-9]\d{0,18}$/.exec(url)?.[0] === url ? 'Hacker News' : ''
  if (site === 'news.google.com')
    return /^https:\/\/news\.google\.com\/rss\/articles\/[A-Za-z0-9_-]+$/.exec(url)?.[0] === url ? 'Google News' : ''
  if (site === 'en.wikipedia.org' || site === 'ru.wikipedia.org') {
    const wiki = /^https:\/\/((?:en|ru)\.wikipedia\.org)\/\?curid=[1-9]\d*$/.exec(url)
    return wiki && wiki[0] === url && wiki[1] === site ? 'Wikipedia' : ''
  }
  if (!bundle) return ''
  if (site === 'auto.drom.ru')
    return /^https:\/\/auto\.drom\.ru\/[a-z0-9_-]{1,60}\/[a-z0-9_-]{1,50}\/[a-z0-9_-]{1,60}\/[1-9]\d{4,14}\.html$/.exec(url)?.[0] === url ? site : ''
  return webHost(site, url)
}

export const publication = (item: RadarItem) => item.status === 'found' ? publisher(item, item.bundle === true) : ''
export function alternatives(item: RadarItem) {
  const seen = new Set([item.url])
  return item.bundle ? (item.alternatives ?? []).filter(a => {
    if (!a.title.trim() || seen.has(a.url) || !publisher(a, true)) return false
    seen.add(a.url)
    return true
  }) : []
}

export function matched(item: RadarItem) {
  return item.matchedQuery && item.matchedQuery !== item.query ?
    `<p>${h(tr('Search that matched'))} · <bdi>${h(item.matchedQuery)}</bdi></p>` : ''
}

function published(t?: number) {
  if (!t) return ''
  const date = new Date(t)
  return `<time datetime="${date.toISOString()}">${h(tr('Published'))} · ${h(date.toLocaleDateString(locale, { dateStyle: 'medium' }))}</time>`
}

export function listing(item: RadarItem, extra: RadarLink[]) {
  const results = [item, ...extra]
  return results.map((result, i) => {
    const site = publisher(result, item.bundle === true)
    const price = site === 'auto.drom.ru' && / · (\d[ \d]{0,14} ₽)$/.exec(result.title)
    const title = price ? result.title.slice(0, price.index) : result.title
    return `<div class="radar-pick">
      ${i && results[i - 1].site === result.site ? '' : `<b>${icon(i === 0 ? 'bolt' : 'globe', 16)}
        ${i === 0 && !item.seen ? h(tr('New match')) + ' · ' : ''}${h(site)}</b>`}
      <a class="radar-result" href="${h(result.url)}" rel="noopener noreferrer" target="_blank">
        <span dir="auto">${h(title)}</span>${price ? `<strong>${h(price[1])}</strong>` : ''}${icon('expand', 15)}
      </a>
      ${published(result.publishedAt)}
      ${result.excerpt ? `<p class="radar-excerpt" dir="auto">${h(result.excerpt)}</p>` : ''}
    </div>`
  }).join('')
}
