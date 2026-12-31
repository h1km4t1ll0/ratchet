// One guarded page in an ephemeral context or an explicitly unlocked, dedicated profile.
import chromium from '@sparticuz/chromium'
import { chromium as engine } from 'playwright-core'
import { createInterface } from 'node:readline'
import { browserNetwork } from './browser-network.mjs'
import { browserProtocol } from './browser-agent.mjs'

const origin = process.argv[2] || ''
const pin = process.argv[3] || ''
const { allowed, args: networkArgs } = browserNetwork(origin, pin)
const launch = {
  args: [
    '--disable-gpu',
    '--disable-dev-shm-usage',
    '--disable-background-networking',
    '--disable-quic',
    '--disable-sync',
    '--disable-extensions',
    '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
    ...networkArgs,
  ],
}

const flags = process.argv.slice(4)
const persistent = flags.includes('--profile')

async function openSession(lines) {
  const options = { ...launch, executablePath: await chromium.executablePath() }
  if (persistent) {
    // Bootstrap is a single private message before the broker is paired. It
    // cannot be sent as a page action or replayed after the ready handshake.
    if (!origin || flags.includes('--checkpoint')) throw Error()
    const { startProfile } = await import('./browser-profile.mjs')
    const first = await lines.next()
    if (first.done || first.value.length > 23 * 1024 * 1024) throw Error()
    return startProfile(engine, options, origin, JSON.parse(first.value))
  }
  const browser = await engine.launch(options)
  const context = await browser.newContext({ acceptDownloads: false, serviceWorkers: 'block', permissions: [] })
  return { context, close: () => browser.close() }
}

async function prepare(ctx) {
  await ctx.route('**/*', (r) => (allowed(r.request().url()) ? r.continue() : r.abort()))
  await ctx.routeWebSocket('**/*', (s) => s.close())
  const initial = ctx.pages()
  const page = await ctx.newPage()
  for (const extra of initial) await extra.close()
  ctx.on('page', (p) => {
    if (p !== page) p.close().catch(() => {})
  })
  page.on('dialog', (d) => d.dismiss())
  page.setDefaultTimeout(5000)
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
  return page
}

// Only the opt-in local viewer reads stderr. The broker owns stdout.
function watchPage(page) {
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

// Only the foreground controller can write to this private pipe. Consume
// revocations even while a Playwright operation is awaiting a response.
// Regular requests remain serialized and retain the grant at enqueue time.
async function profileRequests(lines, dispatch) {
  const denied = { text: '@handoff' }
  const used = new Set()
  let active = null
  let generation = 0
  let pending = Promise.resolve()
  let queued = 0
  let save = false
  function change(next) {
    generation++
    active = next
    // Drop old element handles synchronously, including any local view.
    void dispatch(null, () => false)
  }
  function release({ grant, started, until }) {
    const now = Date.now()
    if (active || typeof grant !== 'string' || !/^[0-9a-f]{24}$/.test(grant) ||
        !Number.isSafeInteger(started) || !Number.isSafeInteger(until)) throw Error()
    // A one-way grant can arrive after sleep or ahead of the adapter clock.
    // Consume its ID and wait for the matching revoke without losing the
    // unsaved session. A later clock change must never enable that grant.
    const invalid = used.has(grant) || started > now || now >= until ||
      ![1, 2, 3, 4, 5].includes((until - started) / 60000)
    used.add(grant)
    if (invalid) return change({ grant, invalid: true })
    change({ grant, started, until, cutoff: performance.now() + (until - now), last: started, wall: now })
  }
  function live(share, wall) {
    // Record rollback even if the request itself looks future-dated.
    if (wall < share.wall || wall >= share.until || performance.now() >= share.cutoff) share.invalid = true
    share.wall = wall
    return !share.invalid
  }
  function approved(request) {
    const original = active
    const epoch = generation
    const current = () => generation === epoch
    if (!request || typeof request !== 'object') return original ? null : current
    if (!original) return 'grant' in request || 'expires' in request ? null : current
    if (original.invalid) return null
    const { grant, expires, input, snapshot } = request
    if (Object.keys(request).length !== 4 || grant !== original.grant || typeof input !== 'string' ||
        typeof snapshot !== 'string' || !Number.isSafeInteger(expires)) return null
    const issued = expires - 3000
    const now = Date.now()
    if (!live(original, now) || issued <= original.last || issued > now || now >= expires) return null
    original.last = issued
    const deadline = Math.min(original.cutoff, performance.now() + (expires - now))
    const permitted = () => {
      if (!current()) return false
      const wall = Date.now()
      return live(original, wall) && wall < expires && performance.now() < deadline
    }
    permitted.remaining = () => {
      const wall = Date.now()
      if (!current() || !live(original, wall)) return 0
      return Math.min(deadline - performance.now(), Math.min(original.until, expires) - wall)
    }
    return permitted
  }
  try {
    for await (const line of lines) {
      let request, malformed = false
      try { request = JSON.parse(line) } catch { malformed = true }
      if (request?.profile === 'grant') {
        if (Object.keys(request).length !== 4) throw Error()
        release(request)
        continue
      }
      if (request?.profile === 'revoke') {
        if (!active || Object.keys(request).length !== 2 || request.grant !== active.grant) throw Error()
        change(null)
        continue
      }
      if (request?.profile === 'save-exit' && Object.keys(request).length === 1 && !active) {
        save = true
        break
      }
      const owner = active
      const guard = approved(request)
      if (++queued > 32) throw Error()
      pending = pending.then(async () => {
        let reply = denied
        if (guard?.()) {
          const result = malformed ? { text: 'Invalid browser action.' } : await dispatch(request, guard, guard.remaining)
          if (guard()) reply = result
        }
        // Expiry in the queue or after dispatch bypasses the protocol's
        // internal guard. Retire only the view owned by this same grant.
        if (reply === denied && guard && owner && owner === active) void dispatch(null, () => false)
        console.log(JSON.stringify(reply))
        queued--
      })
    }
  } finally {
    if (active) change(null)
    await pending
  }
  return save
}

async function run() {
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity })
  const lines = input[Symbol.asyncIterator]()
  const session = await openSession(lines)
  let stopWatching
  let save = false
  try {
    const page = await prepare(session.context)
    const dispatch = browserProtocol(page, allowed, flags.includes('--checkpoint') ? origin : '')
    console.log('ready')
    if (flags.includes('--watch')) stopWatching = watchPage(page)
    if (persistent) save = await profileRequests(lines, dispatch)
    else for await (const line of lines) {
      let request
      try {
        request = JSON.parse(line)
      } catch {
        console.log(JSON.stringify({ text: 'Invalid browser action.' }))
        continue
      }
      console.log(JSON.stringify(await dispatch(request)))
    }
  } finally {
    stopWatching?.()
    input.close()
    const sealed = await session.close(save)
    if (save && sealed) console.log(JSON.stringify({ sealed }))
  }
}

// Never echo bootstrap material, browser diagnostics, filesystem paths or page
// content on a failed open/close. The host checks both ready and the exit code.
run().catch(() => process.exit(1))
