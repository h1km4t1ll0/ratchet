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

// Do not spend a contact on a home page, a language chooser or a topic index.
// Check the decoded path after publicPage has ruled out encoded separators.
function direct(page) {
  const path = decodeURIComponent(page.pathname).replace(/^\/[a-z]{2}(?:-[a-z]{2})?(?=\/|$)/i, '')
  return !/^\/?(?:index(?:\.[a-z]+)?|home|shop|catalog|products|news|blog)?\/?$/i.test(path) &&
    !/^\/(?:search|tags?|category|categories|topics?|archive|author|rubric|catalog|collections?)(?:\/[^/]+)?\/?$/i.test(path)
}

const promotion = text => /^(?:sponsored(?: content)?|advertisement|advertorial|paid post|реклама|на правах рекламы)(?:[\s:·\-–—]|$)/iu.test(text)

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
  const main = document.querySelector('main,[role=main]') || document.body
  const articles = main.querySelectorAll('article')
  const article = main.querySelector('article h1')?.closest('article') || (articles.length === 1 ? articles[0] : null)
  const heading = (article || main).querySelector('h1') || document.querySelector('h1')
  const root = article || main
  const paragraphs = []
  for (const p of root.querySelectorAll('p')) {
    if (p.closest('nav,aside,footer,header,form,[hidden],[aria-hidden=true]')) continue
    const text = p.innerText?.trim()
    if (text?.length >= 36) paragraphs.push(text.slice(0, 900))
    if (paragraphs.length === 6) break
  }
  const description = document.querySelector('meta[name=description],meta[property="og:description"]')?.content || ''
  const published = document.querySelector('meta[property="article:published_time"]')?.content ||
    document.querySelector('meta[itemprop=datePublished]')?.content ||
    root.querySelector('time[itemprop=datePublished],time[pubdate]')?.getAttribute('datetime') ||
    article?.querySelector('time[datetime]')?.getAttribute('datetime') || ''
  return {
    headline: heading?.innerText || '', title: document.title, description, paragraphs, published,
    directory: !article && articles.length > 1,
    sponsored: !!heading?.closest('[data-sponsored=true],.sponsored,.advertorial'),
  }
}

function summary(query, row) {
  const candidates = [row.description, row.lead, ...(row.paragraphs || [])]
    .map(text => label(text, 320))
    .filter(text => text.length >= 36 && !promotion(text) &&
      !/accept (?:all )?cookies|we use cookies|subscribe to our newsletter|enable javascript|используем (?:файлы )?cookie|подпишитесь на рассылку/iu.test(text))
  return candidates.find(text => matches(query, text)) || candidates[0]
}

export function preview(query, url, row, now) {
  const page = publicPage(url)
  if (!page || !direct(page) || !row || row.directory || row.sponsored) return null
  const headings = [label(row.headline, 200), label(row.title, 220)]
  const title = headings.find(text => matches(query, text))
  const excerpt = summary(query, row)
  if (!title || !excerpt || headings.some(promotion) ||
      /captcha|access denied|robot check|just a moment|sign in|введите код|доступ ограничен|403 forbidden/i.test(headings.join(' '))) return null
  const date = Math.floor(Date.parse(row.published) / 1000)
  if (row.published && (!(date > 0) || date > now || now - date > 365 * 86400)) return null
  return { title, excerpt, site: page.hostname,
    url: page.href, created_at_i: date > 0 ? date : 0 }
}

export async function research(query, read, signal) {
  signal.throwIfAborted()
  const url = 'https://www.bing.com/search?' + new URLSearchParams({ q: query })
  const results = await read(url, () => [...document.querySelectorAll('#b_results li.b_algo h2 a[href]')]
    .slice(0, 12).map(a => ({ href: a.href, text: a.textContent.slice(0, 350) })), signal)
  const sites = new Map()
  for (const row of results.slice(0, 12)) {
    if (!matches(query, row.text) || promotion(row.text.trim())) continue
    const target = destination(row.href)
    if (!target || !direct(target)) continue
    const site = target.hostname.replace(/^www\./, '')
    const slug = decodeURIComponent(target.pathname).split('/').filter(Boolean).at(-1) || ''
    const weight = Number(matches(query, slug)) + Number(terms(row.text).length > terms(query).length)
    if (sites.has(site) && sites.get(site).weight >= weight) continue
    // Replacing a result should also move it to its actual search position.
    sites.delete(site)
    sites.set(site, { target, weight })
  }
  const candidates = [...sites.values()].sort((a, b) => b.weight - a.weight).slice(0, 4)
  const hits = []
  for (let i = 0; i < candidates.length; i += 2) {
    signal.throwIfAborted()
    const attempts = await Promise.allSettled(candidates.slice(i, i + 2).map(async ({ target }) => {
      const timeout = AbortSignal.any([signal, AbortSignal.timeout(6000)])
      const row = await read(target.href, extract, timeout)
      return preview(query, target.href, row, Math.floor(Date.now() / 1000))
    }))
    signal.throwIfAborted()
    for (const result of attempts) {
      if (result.status === 'fulfilled' && result.value) hits.push(result.value)
    }
  }
  // A fourth, newer page or a syndicated copy can change the shortlist.
  // Keep the first source on date ties. Final personalization stays local.
  const seen = new Set()
  return hits.sort((a, b) => b.created_at_i - a.created_at_i).filter(hit => {
    const key = terms(hit.title + ' ' + hit.excerpt).join(' ')
    if (seen.has(key)) return false
    seen.add(key)
    return true
  }).slice(0, 3)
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
