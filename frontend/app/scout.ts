import { icon } from '../art.js'
import { h } from '../controls.js'
import { locale, tr } from '../i18n.js'
import type { Radar, RadarItem, RadarLink } from '../types.js'

export type ScoutAction = { action: 'scout'; enabled: boolean; hour: number; zone: string; revision: string }
export const button = (action: string, text: string, glyph: string, style = 'quiet') =>
  `<button type="button" class="${style}" data-radar="${action}">${icon(glyph, 16)}${h(text)}</button>`

const validHour = (hour: number) => Number.isInteger(hour) && hour >= 0 && hour <= 23
const epoch = (n: unknown) => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 && n <= 8640000000000000
function validZone(zone: string) {
  if (!zone || zone.length > 80 || !/^(?:UTC|GMT|[A-Za-z]+(?:\/[A-Za-z0-9_+-]+)+)$/.test(zone)) return false
  try { new Intl.DateTimeFormat('en', { timeZone: zone }); return true } catch { return false }
}

// An older server may only offer per-topic web search. Never infer consent
// or a digest's provenance from a URL, a topic or the current permission.
export function validScout(profile: Radar) {
  const { scout, hour, zone, nextRun } = profile
  if (scout === undefined) {
    if (hour !== undefined || zone !== undefined || nextRun !== undefined) return false
  } else if (typeof scout !== 'boolean' || (scout && !profile.enabled) ||
      hour === undefined || !validHour(hour) || !epoch(nextRun) || typeof zone !== 'string' ||
      (zone || scout) && !validZone(zone)) return false
  return profile.items.every(({ scout: active, web, bundle, alternatives, nextRun }) =>
    (active === undefined || typeof active === 'boolean' && (!active || scout && web)) &&
    (bundle === undefined || typeof bundle === 'boolean' && (!bundle || scout !== undefined)) &&
    (nextRun === undefined || epoch(nextRun)) &&
    (alternatives === undefined || Array.isArray(alternatives) && alternatives.length <= 2 &&
      alternatives.every(a => a && [a.title, a.url, a.excerpt, a.site].every(s => typeof s === 'string'))))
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

export function digest(profile: Radar, admin: boolean) {
  const { scout, webAvailable, nextRun, hour, zone } = profile
  if (scout === undefined || hour === undefined) return ''
  const when = scout ? (nextCheck(nextRun, zone) || h(tr('Every day')) + ' · ' + clock(hour)) + ' · ' + h(zone) :
    h(tr('Hex picks sites and brings back up to three matches per topic.'))
  return `<section class="radar-scout" data-enabled="${scout}">
    <div class="radar-schedule">
      ${icon('globe', 21)}
      <div><b>${h(tr('Daily web digest'))}</b>
      <small>${webAvailable ? when : h(tr('Web search is unavailable on this server.')) +
        (admin ? ' <code>./ratchet discovery</code>' : '')}</small></div>
    </div>
    <div class="radar-actions">
      ${webAvailable ? button('scout', scout ? tr('Edit') : tr('Set up'), scout ? 'clock' : 'right', 'secondary') : ''}
      ${scout ? button('stopScout', tr('Stop'), 'pause') : ''}
    </div></section>`
}

export function consent({ hour = 19, zone, scout }: Radar) {
  const local = localZone()
  return `<div class="radar-confirm">
    <h3>${h(tr('Daily web digest'))}</h3>
    <p>${h(tr('Hex checks public sites in Docker for current and future interests. You can stop searches for any topic.'))}</p>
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
  const hour = enabled ? root.querySelector<HTMLInputElement>('#radar-hour')?.valueAsNumber : profile.hour
  const zone = enabled && (!profile.zone || root.querySelector('#radar-local:checked')) ? localZone() : profile.zone
  if (hour !== undefined && validHour(hour) && zone && validZone(zone))
    return { action: 'scout', revision, hour, zone, enabled }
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
      ${result.excerpt ? `<p class="radar-excerpt" dir="auto">${h(result.excerpt)}</p>` : ''}
    </div>`
  }).join('')
}
