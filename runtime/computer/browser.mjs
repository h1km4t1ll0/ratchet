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
// A local surface for the first approved inspect, fill and click. Opening a
// site still requires an explicit command, even when an origin is paired.
await page.setContent(`<!doctype html><html lang="en"><title>Ratchet · Chromium</title>
<style>
  * { box-sizing: border-box }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; color: #242323;
    background: radial-gradient(circle, #dfdcd6 1px, transparent 1px) 0 0/24px 24px, #f8f6f2;
    font: 18px/1.5 system-ui, sans-serif }
  main { width: min(94vw, 584px); background: white; border: 1px solid #e1dfd9; border-radius: 24px;
    padding: 38px; box-shadow: 0 12px 38px #251d100a }
  header { display: flex; align-items: center; gap: 12px; font-size: 19px; font-weight: 650 }
  small { margin-left: auto; font-size: 14px; color: #64605a; font-weight: 500 }
  h1 { font-size: 36px; margin: 32px 0 4px; letter-spacing: -1.2px; line-height: 1.2 }
  section { color: #655f59 }
  label { display: block; font-size: 15px; font-weight: 600; margin: 28px 0 6px }
  div { display: flex; gap: 10px }
  input, button { border-radius: 12px; font: inherit; padding: 10px 16px }
  input { min-width: 0; flex: 1; border: 1px solid #d5d1cc }
  button { background: #ff955d; border: 0; font-weight: 600 }
  p { color: #674127; overflow-wrap: anywhere; max-height: 6em; overflow: auto; margin: 18px 0 0 }
  p:empty { display: none }
</style>
<main><header><svg width="32" height="32" viewBox="0 0 32 32" aria-hidden="true">
  <path fill="#fa7b39" fill-rule="evenodd" d="M13 1h6l1 4 3 1 4-1 3 5-3 3v5l3 3-3 5-4-1-3 2-1 4h-6l-1-4-3-2-4 1-3-5 3-3v-5l-3-3 3-5 4 1 3-1zM16 9l-6 3.5v7L16 23l6-3.5v-7z"/>
</svg>Ratchet<small>Chromium · ${origin ? 'One site allowed' : 'Offline'}</small></header>
<h1>Browser ready</h1>
<section>Try a browser action in chat. Ask Hex to type a note here and click Show. Use sample text only.</section>
<label for="note">Note</label><div><input id="note" autocomplete="off">
<button onclick="document.querySelector('p').textContent=document.querySelector('input').value">Show</button></div>
<p aria-live="polite"></p></main></html>`)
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

// Only the opt-in local viewer reads stderr. The broker owns stdout.
function watchPage() {
  const prefix = 'RATCHET_FRAME '
  const maxBytes = 3 * Math.floor((524288 - prefix.length - 1) / 4)
  const fields = page.locator(
    'input,textarea,select,[contenteditable],[role=textbox],[autocomplete],iframe,frame,embed,object',
  )
  let active = true
  let timer
  let quality = 55
  function stop() {
    active = false
    clearTimeout(timer)
  }
  function next(error) {
    // Wait for the previous write to finish, even if the viewer is slow.
    if (active && !error) timer = setTimeout(capture, 1000).unref()
  }
  async function capture() {
    const bytes = await page.screenshot({
      type: 'jpeg', quality, timeout: 2000, caret: 'initial',
      mask: [fields], maskColor: '#343638',
    }).catch(() => null)
    if (!active) return
    // Navigation, oversized pages and closed viewers must not break tool actions.
    if (!bytes) return next()
    if (bytes.length > maxBytes) {
      // Retry on the next tick with the same masks and a smaller JPEG.
      quality = Math.max(12, quality - 22)
      return next()
    }
    if (bytes.length < maxBytes / 2) quality = Math.min(55, quality + 5)
    process.stderr.write(prefix + bytes.toString('base64') + '\n', next)
  }
  process.stderr.once('error', stop)
  void capture()
  return stop
}

console.log('ready')
const stopWatching = process.argv[4] === '--watch' ? watchPage() : undefined
for await (const line of createInterface({ input: process.stdin })) {
  try {
    console.log(JSON.stringify({ text: await action(JSON.parse(line).input) }))
  } catch {
    console.log(
      JSON.stringify({ text: 'Action unavailable. Check the allowed origin and element IDs.' }),
    )
  }
}
stopWatching?.()
await browser.close()
