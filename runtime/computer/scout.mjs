// Plan one review from a search phrase. Site-specific results belong to
// their vertical. An unsuccessful car search must not turn into car news.
import { visit, publicPage } from './scout-transport.mjs'
import { cars } from './drom.mjs'

const label = (value, limit) => {
  const clean = value?.replace(/\s+/gu, ' ').trim() || ''
  return /[\p{Cc}\p{Cf}\p{Cs}]/u.test(clean) ? '' : [...clean].slice(0, limit).join('')
}
const terms = text => text.toLowerCase().match(/[\p{L}\d]+/gu) || []

function matches(query, value) {
  const required = terms(query).filter(t => t.length > 1)
  const found = new Set(terms(value))
  return required.length > 0 && required.every(word => found.has(word))
}

// A search engine may supply a tracking link instead of the destination.
// Read its embedded target as data. Never follow the tracking link itself.
export function destination(href) {
  try {
    let candidate = new URL(href)
    if (candidate.origin === 'https://www.bing.com' && candidate.pathname === '/ck/a') {
      const wrapped = candidate.searchParams.get('u')
      if (!wrapped || !/^a1[\w-]{4,1536}$/.test(wrapped)) return null
      candidate = new URL(Buffer.from(wrapped.slice(2), 'base64url').toString('utf8'))
    }
    candidate.hash = ''
    for (const key of [...candidate.searchParams.keys()]) {
      if (/^(utm_\w+|gclid|fbclid)$/i.test(key)) candidate.searchParams.delete(key)
    }
    return publicPage(candidate.href)
  } catch { return null }
}

function extract() {
  const headline = document.querySelector('article h1,main h1,h1')?.textContent?.trim() || ''
  const description = document.querySelector('meta[name=description],meta[property="og:description"]')?.content || ''
  const root = document.querySelector('article,main,[role=main]') || document.body
  const lead = [...root.querySelectorAll('p')].find(p => p.textContent.trim().length > 65)
  const published = document.querySelector('meta[property="article:published_time"]')?.content ||
    document.querySelector('article time[datetime]')?.getAttribute('datetime') || ''
  return { headline, title: document.title, description, lead: lead?.textContent || '', published }
}

export function preview(query, url, row, now) {
  const page = publicPage(url)
  if (!page || !row) return null
  const headings = [label(row.headline, 200), label(row.title, 220)]
  const title = headings.find(text => matches(query, text))
  const excerpt = label(row.description, 320) || label(row.lead, 320)
  if (!title || excerpt.length < 36 ||
      /captcha|access denied|robot check|just a moment|sign in|введите код|доступ ограничен|403 forbidden/i.test(headings.join(' '))) return null
  const date = Math.floor(Date.parse(row.published) / 1000)
  if (date > now || (date > 0 && now - date > 365 * 86400)) return null
  return { title, excerpt, site: page.hostname,
    url: page.href, created_at_i: date > 0 ? date : 0 }
}

export async function research(query, read, signal) {
  signal.throwIfAborted()
  const url = 'https://www.bing.com/search?' + new URLSearchParams({ q: query })
  const results = await read(url, () => [...document.querySelectorAll('#b_results li.b_algo h2 a[href]')]
    .slice(0, 12).map(a => ({ href: a.href, text: a.textContent.slice(0, 350) })), signal)
  const sites = new Set()
  const candidates = []
  for (const row of results) {
    if (!matches(query, row.text)) continue
    const target = destination(row.href)
    if (!target || sites.has(target.hostname)) continue
    sites.add(target.hostname)
    candidates.push(target)
    if (candidates.length === 4) break
  }
  const hits = []
  for (let i = 0; i < candidates.length && hits.length < 3; i += 2) {
    signal.throwIfAborted()
    const attempts = await Promise.allSettled(candidates.slice(i, i + 2).map(async target => {
      const timeout = AbortSignal.any([signal, AbortSignal.timeout(6000)])
      const row = await read(target.href, extract, timeout)
      return preview(query, target.href, row, Math.floor(Date.now() / 1000))
    }))
    signal.throwIfAborted()
    for (const result of attempts) {
      if (result.status === 'fulfilled' && result.value) hits.push(result.value)
      if (hits.length === 3) return hits
    }
  }
  return hits
}

export async function plan(query, read, signal, fallback) {
  signal.throwIfAborted()
  const listings = await cars(query, read, signal)
  signal.throwIfAborted()
  if (listings !== null) return { route: 'cars', hits: listings }
  const pages = await research(query, read, signal).catch(() => [])
  signal.throwIfAborted()
  if (pages.length) return { route: 'web', hits: pages }
  // No usable pages. Reuse the two reviewed sources as a fallback.
  return { route: 'reference', hits: await fallback() }
}

export async function scout(browser, query, signal, fallback) {
  return plan(query, (url, read, timer) => visit(browser, url, read, timer), signal, fallback)
}
