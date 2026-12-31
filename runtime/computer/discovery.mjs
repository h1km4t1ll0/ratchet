// An internal browser for reviewed Radar queries. Chromium opens a document,
// then reads its DOM. The only network transport is the bounded HTTPS handler
// below. Chromium itself cannot resolve names or follow links found on a page.
import { createServer } from 'node:http'
import { get } from 'node:https'
import { lookup } from 'node:dns'
import { BlockList } from 'node:net'
import { pathToFileURL } from 'node:url'

const news = 'news.google.com'
const sources = new Set([news, 'en.wikipedia.org', 'ru.wikipedia.org'])
const invalidText = /[\p{Cc}\p{Cf}\p{Cs}]/u
const xml = /^(application|text)\/xml(?:;|$)/i

export function topic(body) {
  const q = body?.query
  if (typeof q !== 'string' || Object.keys(body).length !== 1 || q.trim() !== q ||
      [...q].length < 2 || [...q].length > 100 || !/\p{L}/u.test(q) ||
      !/^[\p{L}\p{M}\p{N} +#'’.-]+$/u.test(q) || invalidText.test(q)) return null
  return q
}

function label(value, limit) {
  const text = value?.replace(/\s+/gu, ' ').trim() || ''
  return invalidText.test(text) ? '' : [...text].slice(0, limit).join('')
}

export function stories(rows, now) {
  const results = []
  for (const row of rows) {
    const title = label(row.title, 280)
    const created = Math.floor(Date.parse(row.date) / 1000)
    // Keep stale headlines from crowding recent candidates out of the
    // bounded result set. Rattle checks this window again at delivery.
    if (!title || !(created > 0 && created <= now) || now - created >= 7 * 86400) continue
    const id = row.id
    if (typeof id !== 'string' || !/^[\w-]{1,950}$/.test(id) || invalidText.test(id)) continue
    const url = 'https://' + news + '/rss/articles/' + id
    // Strip the transport's tracking parameters. Reject everything else.
    if (row.link !== url && row.link !== url + '?oc=5') continue
    results.push({ title, url, excerpt: label(row.publisher, 80), site: news, created_at_i: created })
  }
  return results
}

export function articles(site, rows) {
  if (!sources.has(site) || site === news) return []
  const hits = []
  for (const row of rows) {
    const title = label(row.title, 280)
    const id = row.id
    // A navigation page often repeats the query verbatim and outranks
    // the actual articles. Fall back to the title for unmarked pages.
    if (row.disambiguation || /\((?:disambiguation|значения)\)$/iu.test(title)) continue
    if (!title || !/^[1-9]\d{0,14}$/.test(id) || invalidText.test(id)) continue
    hits.push({ title, url: 'https://' + site + '/?curid=' + id,
      excerpt: label(row.extract, 320), site, created_at_i: 0 })
  }
  return hits
}

// Use one checked IPv4 address per connection. As in scripts/computer,
// the host DNS relay may return synthetic 198.18/15 addresses. TLS must
// authenticate the fixed provider name before sending any request bytes.
const blocked = new BlockList()
for (const [network, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.51.100.0', 24], ['203.0.113.0', 24],
  ['224.0.0.0', 3],
]) blocked.addSubnet(network, bits)

function resolve(host, _, done) {
  lookup(host, { family: 4, all: true }, (error, records) => {
    if (error || !records.length || records.some(row => blocked.check(row.address))) {
      done(new Error('Unavailable origin'))
    } else done(null, records[0].address, 4)
  })
}

async function documentBytes(url, html, signal) {
  const target = new URL(url)
  if (target.protocol !== 'https:' || target.port || target.username || target.password ||
      !sources.has(target.hostname)) throw Error('Unsupported source')
  const response = await new Promise((ok, fail) => {
    get(target, {
      signal, family: 4, lookup: resolve, agent: false, rejectUnauthorized: true,
      headers: { 'User-Agent': 'RatchetRadar/1.0 (+https://github.com/h1km4t1ll0/ratchet)', 'Accept-Encoding': 'identity' },
    }, ok).on('error', fail)
  })
  const mime = response.headers['content-type'] || ''
  if (response.statusCode !== 200 || !(html ? /^text\/html(?:;|$)/i : xml).test(mime)) {
    response.destroy()
    throw Error('Bad response')
  }
  const chunks = []
  let length = 0
  for await (const chunk of response) {
    length += chunk.length
    if (length > (html ? 1500000 : 524288)) throw Error('Document too large')
    chunks.push(chunk)
  }
  const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))
  if (!html && /<!DOCTYPE|<!ENTITY|<\?xml-stylesheet/i.test(text)) throw Error('Invalid feed')
  return text
}

async function navigate(browser, url, html, signal, read) {
  signal.throwIfAborted()
  const ctx = await browser.newContext({
    javaScriptEnabled: false, serviceWorkers: 'block', acceptDownloads: false, permissions: [],
  })
  try {
    const page = await ctx.newPage()
    let requested = false
    await ctx.routeWebSocket('**/*', socket => socket.close())
    await ctx.route('**/*', async route => {
      try {
        const request = route.request()
        if (requested || request.url() !== url || request.method() !== 'GET' ||
            !request.isNavigationRequest() || request.frame() !== page.mainFrame()) {
          await route.abort()
          return
        }
        requested = true
        const body = await documentBytes(url, html, signal)
        await route.fulfill({
          body, status: 200, contentType: (html ? 'text/html' : 'application/xml') + '; charset=utf-8',
          headers: { 'content-security-policy': "default-src 'none'; form-action 'none'; base-uri 'none'" },
        })
      } catch {
        await route.abort().catch(() => {})
      }
    })
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 8500 })
    if (!requested || page.url() !== url) throw Error('Unexpected origin')
    return await page.evaluate(read)
  } finally { await ctx.close() }
}

async function headlines(browser, query, russian, signal) {
  const market = russian ? { hl: 'ru', gl: 'RU', ceid: 'RU:ru' } : { hl: 'en-US', gl: 'US', ceid: 'US:en' }
  const url = 'https://' + news + '/rss/search?' + new URLSearchParams({ q: query, ...market })
  const rows = await navigate(browser, url, false, signal, () => {
    if (!document.querySelector('rss > channel')) throw Error('Expected a feed')
    return [...document.querySelectorAll('rss > channel > item')].slice(0, 100).map(item => {
      const field = name => item.querySelector(name)?.textContent || ''
      return { title: field('title'), link: field('link'), id: field('guid'),
        date: field('pubDate'), publisher: field('source') }
    })
  })
  // Prioritize titles containing words from the query before the engine
  // ranks this small candidate set against the account's private feedback.
  const terms = query.toLowerCase().split(' ').filter(term => term.length > 1)
  const overlap = row => terms.filter(term => row.title.toLowerCase().includes(term)).length
  return stories(rows, Date.now() / 1000)
    .sort((a, b) => overlap(b) - overlap(a) || b.created_at_i - a.created_at_i)
}

async function reference(browser, query, russian, signal) {
  const site = (russian ? 'ru' : 'en') + '.wikipedia.org'
  const url = 'https://' + site + '/w/api.php?' + new URLSearchParams({
    action: 'query', generator: 'search', gsrsearch: query, gsrlimit: '5',
    prop: 'extracts|pageprops', ppprop: 'disambiguation',
    exintro: '1', explaintext: '1', exlimit: '5', exchars: '300', format: 'xml',
  })
  const rows = await navigate(browser, url, false, signal, () => {
    if (!document.querySelector('api') || document.querySelector('api error')) throw Error('Expected reference results')
    return [...document.querySelectorAll('api pages page[ns="0"]')].map(page => ({
      title: page.getAttribute('title'), id: page.getAttribute('pageid'),
      disambiguation: !!page.querySelector('pageprops[disambiguation]'),
      extract: page.querySelector('extract')?.textContent, order: Number(page.getAttribute('index')),
    })).sort((a, b) => a.order - b.order)
  })
  const hits = articles(site, rows)
  const first = hits[0]
  if (!first || first.title.includes(':') || first.title === '.' || first.title === '..') return hits
  // Build our own article path. Never follow a link supplied by a result.
  const article = 'https://' + site + '/wiki/' + encodeURIComponent(first.title.replaceAll(' ', '_'))
  try {
    const lead = await navigate(browser, article, true, signal, () => {
      const root = document.querySelector('main .mw-parser-output')
      if (!root) return ''
      for (const extra of root.querySelectorAll('sup,table,style,script,aside,nav')) extra.remove()
      return [...root.querySelectorAll('p')].find(p => p.textContent.trim().length > 45)?.textContent || ''
    })
    first.excerpt = label(lead, 320) || first.excerpt
  } catch {
    // The first result already carries its introduction from MediaWiki.
  }
  return hits
}

async function discover(browser, query, signal) {
  const russian = /\p{Script=Cyrillic}/u.test(query)
  const results = await Promise.allSettled([
    headlines(browser, query, russian, signal),
    reference(browser, query, russian, signal),
  ])
  if (results.every(r => r.status === 'rejected')) throw Error('Sources unavailable')
  const seen = new Set()
  const hits = []
  for (const result of results.reverse()) {
    if (result.status !== 'fulfilled') continue
    for (const hit of result.value) {
      if (seen.has(hit.url)) continue
      seen.add(hit.url)
      hits.push(hit)
      if (hits.length === 12) return hits
    }
  }
  return hits
}

// Strictly internal. No caller-supplied URLs, headers, selectors or markup.
// Even failures must keep the topic and retrieved text out of container logs.
export function service(search) {
  let active = false
  const server = createServer({ maxHeaderSize: 4096, headersTimeout: 5000, requestTimeout: 5000 }, async (req, res) => {
    function reply(status, body = '{}') {
      res.writeHead(status, {
        'Content-Type': 'application/json', 'Cache-Control': 'no-store',
        'Content-Length': Buffer.byteLength(body), Connection: 'close',
      })
      res.end(body)
    }
    if (req.method === 'GET' && req.url === '/health') return reply(200)
    if (req.method !== 'POST' || req.url !== '/search') return reply(404)
    if (req.headers['content-type'] !== 'application/json' || req.headers.origin ||
        req.headers.cookie || req.headers.authorization || req.headers['transfer-encoding'] ||
        !(Number(req.headers['content-length']) <= 1024)) return reply(400)
    if (active) return reply(503)
    let query
    try {
      const pieces = []
      for await (const chunk of req) pieces.push(chunk)
      query = topic(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(pieces))))
    } catch { return reply(400) }
    if (!query) return reply(400)
    if (active) return reply(503)
    active = true
    try {
      const stopped = new AbortController()
      res.once('close', () => stopped.abort())
      const hits = await search(query, AbortSignal.any([stopped.signal, AbortSignal.timeout(13000)]))
      reply(200, JSON.stringify({ hits }))
    } catch { reply(503) }
    finally { active = false }
  })
  server.maxConnections = 12
  server.setTimeout(18000)
  return server
}

async function start() {
  const { default: chromium } = await import('@sparticuz/chromium')
  const { chromium: engine } = await import('playwright-core')
  const browser = await engine.launch({
    executablePath: await chromium.executablePath(),
    args: [
      '--disable-gpu', '--disable-dev-shm-usage', '--disable-background-networking',
      '--disable-quic', '--disable-sync', '--no-proxy-server', '--disable-extensions',
      '--force-webrtc-ip-handling-policy=disable_non_proxied_udp', '--host-resolver-rules=MAP * ~NOTFOUND',
    ],
  })
  browser.on('disconnected', () => process.exit(1))
  service((query, signal) => discover(browser, query, signal)).listen(8093, '0.0.0.0')
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  start().catch(() => {
    console.error('Radar Chromium failed to start.')
    process.exit(1)
  })
}
