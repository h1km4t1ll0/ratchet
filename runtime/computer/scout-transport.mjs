// Chromium never resolves a destination. The Node transport resolves each
// host once, pins one public IPv4 address and verifies TLS for the hostname.
// Only the main document is fetched. No redirects, scripts or subresources.
import { get } from 'node:https'
import { lookup } from 'node:dns/promises'
import { BlockList, isIPv4 } from 'node:net'

const fixed = new Set(['news.google.com', 'en.wikipedia.org', 'ru.wikipedia.org'])
const trusted = new Set([...fixed, 'www.bing.com', 'auto.drom.ru', 'cloudflare-dns.com'])
const blocked = new BlockList()
for (const [network, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.31.196.0', 24], ['192.52.193.0', 24], ['192.88.99.0', 24],
  ['192.168.0.0', 16], ['192.175.48.0', 24], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 3],
]) blocked.addSubnet(network, bits)

const synthetic = ip => /^198\.1[89]\./.test(ip)
export const publicIP = ip => isIPv4(ip) && !blocked.check(ip) && !synthetic(ip)

export function publicPage(text) {
  if (typeof text !== 'string' || text.length > 1024 || !text.startsWith('https://') ||
      /[\s\\?#@\p{Cc}\p{Cf}]/u.test(text)) return null
  let url, path
  try {
    url = new URL(text)
    path = decodeURIComponent(url.pathname)
  } catch { return null }
  const host = url.hostname
  if (host.length > 80 || trusted.has(host) || url.href !== text || url.port || !text.startsWith('https://' + host + '/') ||
      !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/.test(host) ||
      /\.(?:local|localdomain|internal|lan|home|invalid|localhost|test|example|onion|arpa|corp|intranet)$/.test(host) ||
      /%(?:0[0-9a-f]|1[0-9a-f]|7f|2f|5c)/i.test(url.pathname) ||
      /[\\?#@%<>"\p{Cc}\p{Cf}]/u.test(path) ||
      /(?:^|\/)(?:admin|logout|login|unsubscribe|delete|checkout|cart|wp-admin|signout|sign-in|signin|sign-out)(?:[^a-z0-9]|$)/i.test(path)) return null
  return url
}

function request(url, address, signal) {
  return new Promise((ok, fail) => {
    get(url, {
      signal, family: 4, agent: false, rejectUnauthorized: true,
      lookup: (_, options, done) => done(null, address, 4),
      headers: { 'User-Agent': 'RatchetRadar/1.0 (+https://github.com/h1km4t1ll0/ratchet)',
        'Accept-Encoding': 'identity', Accept: url.hostname === 'cloudflare-dns.com' ? 'application/dns-json' : '*/*' },
    }, ok).on('error', fail)
  })
}

async function body(response, type, limit) {
  const mime = response.headers['content-type'] || ''
  if (response.statusCode !== 200 || !type.test(mime)) {
    response.destroy()
    throw Error('Bad response')
  }
  const chunks = []
  let length = 0
  for await (const chunk of response) {
    length += chunk.length
    if (length > limit) throw Error('Document too large')
    chunks.push(chunk)
  }
  const encoding = /charset=["']?(?:windows-|cp)1251/i.test(mime) ? 'windows-1251' : 'utf-8'
  return new TextDecoder(encoding, { fatal: true }).decode(Buffer.concat(chunks))
}

// Some Docker hosts use a local DNS relay mapping all public names into
// 198.18/15. On that network verify a discovered site's public DNS record
// independently before using the relay. The check contains just the host.
async function address(host, signal) {
  const records = await lookup(host, { family: 4, all: true })
  if (!records.length || records.some(({address: ip}) => !isIPv4(ip) || blocked.check(ip)))
    throw Error('Unavailable origin')
  const pin = records[0].address
  if (synthetic(pin) && !trusted.has(host)) {
    const endpoint = new URL('https://cloudflare-dns.com/dns-query?type=A&name=' + host)
    const dns = await request(endpoint, await address(endpoint.hostname, signal), signal)
    const json = JSON.parse(await body(dns, /^application\/(?:dns-)?json(?:;|$)/i, 32768))
    const ips = json.Answer?.filter(r => r.type === 1)
    if (json.Status !== 0 || !ips?.length || ips.some(r => !publicIP(r.data))) throw Error('Unavailable origin')
  }
  return pin
}

async function documentBytes(target, html, signal) {
  const pin = await address(target.hostname, signal)
  const response = await request(target, pin, signal)
  const mime = html ? /^text\/html(?:;|$)/i : /^(application|text)\/xml(?:;|$)/i
  const text = await body(response, mime, html ? 1800000 : 524288)
  if (!html && /<!DOCTYPE|<!ENTITY|<\?xml-stylesheet/i.test(text)) throw Error('Invalid feed')
  return text
}

export async function visit(browser, url, read, signal) {
  const target = new URL(url)
  if (target.hostname !== 'auto.drom.ru' && target.hostname !== 'www.bing.com' && !publicPage(url))
    throw Error('Invalid public document')
  return load(browser, target, true, signal, read)
}

// A legacy topic's permission only covers the original fixed providers.
export async function navigate(browser, url, html, signal, read) {
  const target = new URL(url)
  if (!fixed.has(target.hostname)) throw Error('Unsupported source')
  return load(browser, target, html, signal, read)
}

async function load(browser, target, html, signal, read) {
  if (target.protocol !== 'https:' || target.port || target.username || target.password || target.hash)
    throw Error('Invalid origin')
  const url = target.href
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
        const body = await documentBytes(target, html, signal)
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
