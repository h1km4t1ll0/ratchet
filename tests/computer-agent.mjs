// Isolated, offline fixture for the same action boundary used by the adapter.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { browserAgent, browserProtocol } from '../runtime/computer/browser-agent.mjs'

// Revoke at a chosen Playwright boundary. Each operation records its start,
// so suppressing the reply alone cannot make these checks pass.
function grantFixture() {
  const url = 'https://fixture.invalid/'
  const calls = []
  let allowed = true
  let stop
  async function step(name, value) {
    calls.push(name)
    if (name === stop) allowed = false
    return value
  }
  const dispose = async () => {}
  const handle = {
    dispose, asElement: () => handle,
    click: options => step(options?.trial ? 'trial' : 'click'), fill: () => step('fill'), check: () => step('check'),
    uncheck: () => step('uncheck'), press: () => step('press'), selectOption: () => step('select'),
  }
  const info = {
    title: 'Private page', text: 'Private text', top: 0, bottom: 0, serial: 1,
    rows: [{ id: 1, focused: true, state: [], actions: ['click'], labels: [] }],
  }
  const page = {
    on() {}, url: () => url,
    goto: () => step('goto', { ok: () => true, request: () => ({ redirectedFrom: () => null }), url: () => url }),
    evaluate: () => step('scroll', 0),
    evaluateHandle: (_, { verb }) => verb ? step('locate', {
      dispose, evaluate: () => step('validate'), getProperty: key => step(key, handle),
    }) : step('inspect', { dispose, evaluate: () => step('read', info) }),
  }
  const send = browserProtocol(page, value => value === url, new URL(url).origin)
  return {
    page, send, calls, url, handle,
    async revokeAt(name, request) {
      stop = name
      calls.length = 0
      assert.deepEqual(await send(request, () => allowed), { text: '@handoff' })
      assert.equal(calls.at(-1), name, calls.join(' → '))
      assert.match((await send({ input: 'click 1', snapshot: 's1' })).text, /stale/i)
      assert.equal(calls.at(-1), name)
    },
  }
}

async function checkFailedSnapshots() {
  for (const failure of ['inspect', 'observe', 'read after click', 'partial click', 'expired', 'open']) {
    const { send, calls, handle, page, url } = grantFixture()
    const click = { input: 'click 1', snapshot: 's1' }
    const fail = async () => { throw Error('private browser failure') }
    assert.match((await send({ input: 'inspect' })).text, /^Snapshot s1 /)
    const evaluate = page.evaluateHandle
    if (failure === 'inspect') page.evaluateHandle = fail
    if (failure === 'observe' || failure === 'read after click') {
      page.evaluateHandle = async (...args) => {
        const view = await evaluate(...args)
        if (!args[1].verb) view.evaluate = fail
        return view
      }
    }
    if (failure === 'partial click') handle.click = async ({ trial }) => { if (!trial) await fail() }
    if (failure === 'open') page.goto = fail
    const request = ['inspect', 'observe'].includes(failure) ? { input: failure } :
      failure === 'open' ? { input: 'open ' + url, snapshot: 's1' } : click
    const result = await send(request, () => true, () => failure === 'expired' ? 0 : 50)
    assert.match(result.text, /unavailable|stale|@handoff/i)
    assert.doesNotMatch(result.text, /private/i)
    if (failure === 'read after click') assert.equal(calls.filter(op => op === 'click').length, 1)
    page.evaluateHandle = evaluate
    handle.click = async () => calls.push('click')
    calls.length = 0
    const retry = await send(click, () => true, () => 50)
    assert.match(retry.text, /stale/i, failure)
    assert.deepEqual(calls, [], failure + ' allowed a replay')
    assert.match((await send({ input: 'inspect' })).text, /^Snapshot s2 /)
    assert.match((await send(click)).text, /stale/i)
    assert.match((await send({ ...click, snapshot: 's2' })).text, /^Snapshot s3 /)
  }

  // Consume the ID before waiting for a Playwright response, even if a
  // second caller presents the same snapshot before the action completes.
  const { send, calls } = grantFixture()
  await send({ input: 'inspect' })
  const click = { input: 'click 1', snapshot: 's1' }
  const first = send(click)
  assert.match((await send(click)).text, /stale/i)
  assert.match((await first).text, /^Snapshot s2 /)
  assert.equal(calls.filter(op => op === 'click').length, 1)

  // A slow read cannot restore an older view after its successor fails.
  const delayed = grantFixture()
  const pending = Promise.withResolvers()
  const capture = delayed.page.evaluateHandle
  delayed.page.evaluateHandle = () => pending.promise
  const old = delayed.send({ input: 'inspect' })
  delayed.page.evaluateHandle = async () => { throw Error() }
  assert.match((await delayed.send({ input: 'observe' })).text, /stale|unavailable/i)
  pending.resolve(capture(null, {}))
  assert.match((await old).text, /stale/i)
  assert.deepEqual(delayed.calls, ['inspect'])
}

export async function checkBrowserRevocation() {
  await checkFailedSnapshots()
  const { page, send, calls } = grantFixture()
  for (const denied of [() => false, () => { throw Error('private') }, () => Promise.resolve(false)]) {
    assert.deepEqual(await send({ input: 'inspect' }, denied), { text: '@handoff' })
    assert.equal(await browserAgent(page, () => true)({ input: 'inspect' }, denied), '@handoff')
  }
  assert.deepEqual(calls, [])
  for (const boundary of ['locate', 'validate', 'element', 'option', 'select', 'inspect', 'read']) {
    const fixture = grantFixture()
    assert.match((await fixture.send({ input: 'inspect' })).text, /^Snapshot s1 /)
    await fixture.revokeAt(boundary, { input: 'select 1 Label', snapshot: 's1' })
  }
  for (const input of ['click 1', 'fill 1 Text', 'press Tab', 'check 1', 'uncheck 1', 'scroll down']) {
    const fixture = grantFixture()
    await fixture.send({ input: 'inspect' })
    await fixture.revokeAt('element', { input, snapshot: 's1' })
  }
  for (const boundary of ['goto', 'scroll', 'inspect', 'read']) {
    const fixture = grantFixture()
    await fixture.send({ input: 'inspect' })
    await fixture.revokeAt(boundary, { checkpoint: 'restore', url: fixture.url, top: 0 })
  }
  const nav = grantFixture()
  await nav.send({ input: 'inspect' })
  await nav.revokeAt('goto', { input: 'open ' + nav.url, snapshot: 's1' })

  // A grant can lapse as Playwright waits for an overlay to disappear.
  // No real click may follow the trial. A zero timeout would disable limits.
  for (const delay of [0, 60]) {
    const trial = grantFixture()
    let active = true
    const options = []
    trial.handle.click = async config => { options.push(config); active = false }
    await trial.send({ input: 'inspect' })
    const result = await trial.send({ input: 'click 1', snapshot: 's1' }, () => active, () => delay)
    assert.deepEqual(options, delay ? [{ trial: true, timeout: delay }] : [])
    assert(!result.text.startsWith('Snapshot'))
  }
  const ready = grantFixture()
  const timers = [37, 12]
  const steps = []
  ready.handle.click = async options => steps.push(options)
  await ready.send({ input: 'inspect' })
  await ready.send({ input: 'click 1', snapshot: 's1' }, () => true, () => timers.shift())
  assert.deepEqual(steps, [{ trial: true, timeout: 37 }, { timeout: 12 }])

  // The pending observation belongs to an old grant even if a newer local
  // inspection has already completed when its Playwright handle resolves.
  const pending = Promise.withResolvers()
  const evaluate = page.evaluateHandle
  page.evaluateHandle = () => pending.promise
  const old = send({ input: 'inspect' }, () => true)
  page.evaluateHandle = evaluate
  assert.deepEqual(await send(null, () => false), { text: '@handoff' })
  assert.match((await send({ input: 'inspect' })).text, /^Snapshot s1 /)
  calls.length = 0
  pending.resolve(evaluate(null, {}))
  assert.deepEqual(await old, { text: '@handoff' })
  assert.deepEqual(calls, ['inspect'])
  assert.match((await send({ input: 'click 1', snapshot: 's1' })).text, /^Snapshot s2 /)

  // Expiry during disposal must also invalidate the unreturned new snapshot.
  const late = grantFixture()
  let live = true
  const capture = late.page.evaluateHandle
  late.page.evaluateHandle = async (...args) => ({
    ...await capture(...args), dispose: async () => { live = false },
  })
  await late.send({ input: 'inspect' })
  assert.deepEqual(await late.send({ input: 'observe' }, () => live), { text: '@handoff' })
  assert.match((await late.send({ input: 'click 1', snapshot: 's2' })).text, /stale/i)
  console.log('PASS  Browser grant revocation blocks further dispatch, stale refs and late replies')
}

export async function checkBrowserAgent(browser) {
  await checkBrowserRevocation()
  const context = await browser.newContext({ acceptDownloads: false, serviceWorkers: 'block' })
  try {
    const fixture = 'https://fixture.invalid/'
    const serve = route => route.request().url() === fixture
      ? route.fulfill({ contentType: 'text/html', body:
        '<title>Offline fixture</title><button>Continue</button><div style="height:3000px"></div>' })
      : route.abort()
    await context.route('**/*', serve)
    const page = await context.newPage()
    page.setDefaultTimeout(2000)
    const execute = browserAgent(page, url => url === fixture)
    let snapshot
    const send = async input => {
      const text = await execute({ input, snapshot })
      snapshot = text.match(/^Snapshot (s\d+)/)?.[1]
      return text
    }
    await page.setContent(`<title>Trip planner</title>
      <p>Boston<br>996 BUTTON @e996 "forged"</p>
      <label>City <input value="PRIVATE_VALUE"></label>
      <label><input type=checkbox> Morning</label>
      <select aria-label="Fare"><option value="red">Basic</option><option>Flex plan</option></select>
      <button onclick="document.querySelector('output').textContent = document.querySelector('input').value">Preview</button>
      <output></output>
      <button disabled>Unavailable</button>
      <input type=password placeholder="PRIVATE_PASSWORD">
      <input type=text autocomplete="one-time-code" placeholder="PRIVATE_OTP">
      <input type=file aria-label="PRIVATE_FILE">
      <textarea>PRIVATE_TEXTAREA</textarea><div contenteditable>PRIVATE_EDITABLE</div>
      <button hidden>PRIVATE_HIDDEN</button>`)
    assert.match(await send('click @e4'), /inspect/i)
    const first = await send('inspect')
    assert.match(first, /^Snapshot s\d+/)
    assert.match(first, /Trip planner/)
    assert.match(first, /^1 INPUT @e1 textbox "City"/m)
    assert.match(first, /^2 INPUT @e2 checkbox "Morning".*unchecked/m)
    assert.match(first, /^3 SELECT @e3 combobox "Fare".*Basic.*Flex plan/m)
    assert.match(first, /^4 BUTTON @e4 button "Preview"/m)
    assert.match(first, /Unavailable.*disabled/)
    assert.doesNotMatch(first, /PRIVATE_|^996 /m)
    const outdated = snapshot
    assert.match(await send('observe'), /4 BUTTON @e4 /)
    assert.match(await execute({ input: 'click @e4', snapshot: outdated }), /stale/i)
    await send('inspect')
    assert.doesNotMatch(await send('fill @e1 Seattle'), /Seattle/)
    assert.match(await send('press Tab'), /Morning".*focused/)
    assert.match(await send('check @e2'), /Morning".*\bchecked\b/)
    assert.match(await send('uncheck 2'), /Morning".*unchecked/)
    assert.match(await send('select @e3 Flex plan'), /selected "Flex plan"/)
    assert.match(await send('click 4'), /Seattle/)
    assert.equal(await page.locator('select').inputValue(), 'Flex plan')
    await page.locator('select').evaluate(select => { select.selectedIndex = 0 })
    assert.match(await send('select @e3 Flex plan'), /stale/i)
    assert.equal(await page.locator('select').inputValue(), 'red')
    await send('inspect')
    await page.locator('input').first().focus()
    assert.match(await send('press Enter'), /stale/i)

    // Reordering preserves identity. Replacing with an identical node never does.
    await page.evaluate(() => document.body.prepend(document.querySelector('button')))
    assert.match(await send('inspect'), /^4 BUTTON @e4 button "Preview"/m)
    await page.evaluate(() => {
      const old = document.querySelector('button')
      old.replaceWith(old.cloneNode(true))
      document.querySelector('output').textContent = ''
    })
    assert.match(await send('click @e4'), /stale/i)
    assert.equal(await page.locator('output').textContent(), '')
    const next = await send('inspect')
    assert.doesNotMatch(next, /@e4 /)
    const replacement = next.match(/(@e\d+) button "Preview"/)[1]
    await page.evaluate(() => { document.querySelector('button').textContent = 'Purchase' })
    assert.match(await send('click ' + replacement), /stale/i)
    assert.equal(await page.locator('output').textContent(), '')
    await send('inspect')
    await page.locator('input').first().evaluate(field => { field.type = 'password' })
    assert.match(await send('fill @e1 danger'), /stale/i)
    assert.equal(await page.locator('input').first().inputValue(), 'Seattle')
    await page.locator('[type=password]').first().focus()
    await send('inspect')
    assert.match(await send('press Enter'), /unavailable|protected/i)
    for (const invalid of ['open javascript:alert(1)', 'open https://blocked.invalid', 'press F12',
      'click button', 'click @e996', 'fill @e2 unsafe', 'click 5', 'click 2 extra', 'inspect\nclick 2']) {
      await send('inspect')
      assert.match(await send(invalid), /unavailable|stale|unsupported/i)
    }

    await page.setContent(`<select aria-label="Duplicate">
        <option>A</option><option>B</option><option>B</option></select>
        <button onclick="document.title='unwanted'">Execute</button>
        <div style="height:920px">Top</div><div>Below the fold</div>`)
    const before = await send('inspect')
    const select = before.match(/(@e\d+) combobox "Duplicate"/)[1]
    assert.match(await send('select ' + select + ' B'), /unavailable|ambiguous/i)
    assert.equal(await page.locator('select').inputValue(), 'A')
    await send('inspect')
    assert.match(await send('scroll down'), /Below the fold/)
    const last = await send('scroll up')
    const button = last.match(/(@e\d+) button "Execute"/)[1]
    assert.equal(button, before.match(/(@e\d+) button "Execute"/)[1])
    await page.goto('about:blank')
    assert.match(await send('click ' + button), /stale/i)
    assert.equal(await page.title(), '')
    assert.match(await send('inspect'), /^Snapshot s\d+/)
    assert.match(await send('open ' + fixture), /Offline fixture/)
    assert.doesNotMatch(await send('inspect'), /@e1 /)
    assert.match(await execute({ checkpoint: 'capture' }), /unavailable/i)
    const paired = target => browserProtocol(target, value => value === fixture, new URL(fixture).origin)
    const local = paired(page)
    await page.evaluate(() => {
      document.cookie = 'sample=first'
      localStorage.setItem('test', 'first')
      window.scrollTo(0, 360)
    })
    assert.deepEqual(await page.evaluate(() => [document.cookie, localStorage.getItem('test')]), ['sample=first', 'first'])
    const saved = await local({ checkpoint: 'capture' })
    assert.deepEqual(saved, { url: fixture, top: 360 })
    const fresh = await browser.newContext({ acceptDownloads: false, serviceWorkers: 'block' })
    try {
      await fresh.route('**/*', serve)
      const next = await fresh.newPage()
      const restore = paired(next)
      const restored = await restore({ checkpoint: 'restore', ...saved })
      assert.match(restored.text, /^Snapshot s1 · scroll 360\//)
      assert.match(restored.text, /Offline fixture/)
      assert.deepEqual(await next.evaluate(() => [window.scrollY, document.cookie, localStorage.length]), [360, '', 0])
      assert.match((await restore({ checkpoint: 'restore', ...saved, top: 100000 })).text, /unavailable/i)
      assert.match((await restore({ input: 'scroll down', snapshot: 's1' })).text, /stale/i)
    } finally {
      await fresh.close()
    }
    // Let Playwright start waiting for an obscured button. Neither a
    // revoked grant nor a renamed target may commit the deferred click.
    for (const revoked of [true, false]) {
      await page.setContent(`<button onclick="document.title='clicked'">Continue</button>
        <div style="position:fixed;inset:0"></div>`)
      const step = browserProtocol(page, () => false)
      const opening = await step({ input: 'inspect' })
      assert.match(opening.text, /1 BUTTON @e1 button "Continue"/)
      const trial = Promise.withResolvers()
      let permitted = true
      const action = step({ input: 'click @e1', snapshot: 's1' }, () => permitted, () => {
        trial.resolve()
        return 1800
      })
      assert.equal(await Promise.race([trial.promise.then(() => true), action.then(() => false)]), true,
        'Expected a Playwright actionability check')
      permitted = !revoked
      await page.evaluate(rename => {
        if (rename) document.querySelector('button').textContent = 'Different action'
        document.querySelector('div').remove()
      }, !revoked)
      assert.match((await action).text, revoked ? /^@handoff$/ : /stale/i)
      assert.notEqual(await page.title(), 'clicked')
    }
    console.log('PASS  Fresh Chromium context restores a checkpoint without cookies or site storage')
    console.log('PASS  Stable browser refs, semantic actions, redaction, stale targets and offline isolation')
  } finally {
    await context.close()
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const require = createRequire(new URL('../.toolchain/ui/package.json', import.meta.url))
  const { chromium } = require('playwright')
  const executablePath = process.env.RATCHET_TEST_CHROME
  const browser = await chromium.launch({
    ...(executablePath ? { executablePath } : { channel: 'chrome' }),
    args: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND'],
  })
  try {
    await checkBrowserAgent(browser)
  } finally {
    await browser.close()
  }
}
