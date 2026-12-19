// One temporary browser context. The model never supplies JavaScript or selectors.
import chromium from '@sparticuz/chromium'
import { chromium as engine } from 'playwright-core'
import { createInterface } from 'node:readline'

const origin = process.argv[2] || ''
const pin = process.argv[3] || ''
const host = origin ? new URL(origin).hostname : ''
const allowed = (url) => {
  try {
    const u = new URL(url)
    return origin && u.origin === origin && u.protocol === 'https:' && !u.username && !u.password
  } catch {
    return false
  }
}
const browser = await engine.launch({
  executablePath: await chromium.executablePath(),
  args: [
    '--disable-gpu',
    '--disable-dev-shm-usage',
    '--disable-background-networking',
    '--disable-quic',
    '--disable-sync',
    '--no-proxy-server',
    '--disable-extensions',
    '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
    '--host-resolver-rules=' + (host ? 'MAP ' + host + ' ' + pin + ', ' : '') + 'MAP * ~NOTFOUND',
  ],
})
const ctx = await browser.newContext({ acceptDownloads: false, serviceWorkers: 'block', permissions: [] })
const page = await ctx.newPage()
ctx.on('page', (p) => {
  if (p !== page) p.close().catch(() => {})
})
page.on('dialog', (d) => d.dismiss())
page.setDefaultTimeout(5000)
await ctx.route('**/*', (r) => (allowed(r.request().url()) ? r.continue() : r.abort()))
await ctx.routeWebSocket('**/*', (s) => s.close())
await page.setContent(
  "<h1>Ratchet · Chromium</h1><p>Test page</p><label>Note <input></label><button onclick=\"document.querySelector('p').textContent=document.querySelector('input').value\">Show</button>",
)
let refs = []
async function inspect() {
  for (const item of refs) await item.dispose().catch(() => {})
  refs = []
  const rows = []
  for (const el of (
    await page.$$(
      'a[href],button,input:not([type=password]):not([type=hidden]):not([type=file]),textarea,[role=button],[role=link]',
    )
  ).slice(0, 100)) {
    if (!(await el.isVisible())) continue
    const name = await el.evaluate((e) =>
      [
        e.tagName,
        e.getAttribute('aria-label') ||
          e.innerText ||
          e.labels?.[0]?.innerText ||
          e.placeholder ||
          e.title ||
          e.type,
      ]
        .join(' ')
        .trim()
        .slice(0, 90),
    )
    refs.push(el)
    rows.push(refs.length + ' ' + name.replace(/\s+/g, ' '))
  }
  return (
    (await page.title()).slice(0, 100) +
    '\n' +
    (await page.innerText('body')).slice(0, 2000) +
    '\n' +
    rows.join('\n').slice(0, 3700)
  )
}
async function action(input) {
  if (input === 'inspect') return inspect()
  const [, verb, id, text] = input.match(/^(open|click|fill|press|scroll) (\S+)(?: (.+))?$/) || []
  if (verb === 'open' && allowed(id)) {
    await page.goto(id, { waitUntil: 'domcontentloaded', timeout: 12000 })
  } else if (verb === 'press' && ['Enter', 'Tab', 'Escape'].includes(id)) {
    await page.keyboard.press(id)
  } else if (verb === 'scroll' && ['up', 'down'].includes(id)) {
    await page.mouse.wheel(0, id === 'down' ? 600 : -600)
  } else if (/^[1-9]\d*$/.test(id) && refs[id - 1]) {
    const el = refs[id - 1]
    if (await el.evaluate((e) => e.matches('input[type=password],input[type=file],[autocomplete*=password]')))
      throw Error()
    if (verb === 'click') await el.click()
    else if (verb === 'fill' && text) await el.fill(text)
    else throw Error()
  } else throw Error()
  return inspect()
}
console.log('ready')
for await (const line of createInterface({ input: process.stdin })) {
  try {
    console.log(JSON.stringify({ text: await action(JSON.parse(line).input) }))
  } catch {
    console.log(
      JSON.stringify({ text: 'Action unavailable. Check the allowed origin and element IDs.' }),
    )
  }
}
await browser.close()
