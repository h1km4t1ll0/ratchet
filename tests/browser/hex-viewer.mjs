import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { staticPath } from '../assets.mjs'
import { base, coverage, state } from './fixture.mjs'

const origin = 'http://127.0.0.1:51387'
const key = 'private-test_fragment-123'
const secret = 'fixture-private-text'
const files = {
  '/': 'runtime/develop/watch.html', '/watch.js': 'runtime/develop/watch.js',
  '/share.js': 'runtime/develop/share.js', '/watch.css': 'runtime/develop/watch.css',
  '/mark.svg': 'web/mark.svg', '/hex.webp': 'web/hex.webp',
}
const mission = {
  branch: 'hex/draft-test', base: 'a'.repeat(40), stage: 'mission', mode: 'full',
  goal: secret, files: [secret + '.rt'], diff: secret, chat: [secret], started: Date.now() - 15000,
  task: { completed: 1, partner: 3, callsUsed: 4, callLimit: 16, workerCalls: [2, 1, 1, 0, 0],
    meteredCalls: 3, reportedTokens: 5124, outline: Array(4).fill(secret) },
}
const finished = {
  ...mission, stage: 'ready', checkStage: 'tests',
  task: { completed: 4, reviewState: 'approved', callsUsed: 8, callLimit: 16, meteredCalls: 8,
    reportedTokens: 32233, workerCalls: [2, 1, 1, 2, 2] },
}

export async function checkHexViewer(browser) {
  const context = await browser.newContext({ viewport: { width: 1300, height: 840 }, locale: 'en-US' })
  context.setDefaultTimeout(5500)
  const errors = [], requests = []
  let current = mission, role = 'admin', auth = true
  const viewer = await context.newPage()
  // Delay module execution until coverage is attached to the newly opened tab.
  let loaded
  context.on('page', page => {
    loaded = page.coverage.startJSCoverage()
    page.on('pageerror', e => errors.push(e.message))
  })
  viewer.on('pageerror', e => errors.push(e.message))
  // Inspect the actual channel, including fields the recipient might discard.
  await viewer.addInitScript(() => {
    window.sent = []
    window.addEventListener('message', event => {
      if (event.data?.type !== 'ratchet-hex-accept/1') return
      const port = event.ports[0]
      const send = port.postMessage.bind(port)
      window.injectPacket = send
      port.postMessage = data => { window.sent.push(data); send(data) }
    })
  })
  const asset = (route, path) => route.fulfill({ path: fileURLToPath(new URL('../../' + path, import.meta.url)) })
  await context.route('**/*', route => {
    const req = route.request()
    const { origin: host, pathname } = new URL(req.url())
    if (host === origin && pathname === '/progress' && req.headers().authorization === 'Bearer ' + key)
      return route.fulfill({ json: { ...current, updated: Date.now() } })
    if (host === origin && Object.hasOwn(files, pathname)) return asset(route, files[pathname])
    if (host === base) {
      requests.push([req.url(), req.postData(), req.headers().referer])
      if (pathname === '/api') {
        const { op } = req.postDataJSON()
        const responses = {
          me: { username: 'admin', tenant: 'default', role, authenticated: auth },
          state, messages: [], approval: null, login: true,
        }
        if (Object.hasOwn(responses, op)) return route.fulfill({ json: { data: responses[op] } })
        errors.push('Unexpected request ' + op)
        return route.abort()
      }
      if (pathname === '/app.js') return loaded.then(() => asset(route, 'web/app.js'))
      if (staticPath(pathname)) return asset(route, 'web' + staticPath(pathname))
    }
    errors.push('Unexpected route ' + pathname)
    return route.abort()
  })
  const share = viewer.locator('#shareStatus')
  async function open() {
    const [chat] = await Promise.all([context.waitForEvent('page'), share.click()])
    await chat.waitForSelector(auth ? '#compose textarea' : '#login')
    assert.ok(!chat.url().includes(key))
    return chat
  }
  async function close(chat) {
    coverage.push(...await chat.coverage.stopJSCoverage())
    await chat.close()
  }
  try {
    await viewer.goto(origin + '/#' + key)
    await viewer.locator('#mission').waitFor()
    const chat = await open()
    const panel = chat.locator('#hexViewer')
    const contains = text => panel.getByText(text, { exact: false }).first().waitFor()
    await contains('127.0.0.1:51387')
    assert.doesNotMatch(await panel.innerText(), /Planner|5,124/)
    assert.deepEqual(await viewer.evaluate(() => window.sent), [])
    const draft = chat.locator('#compose textarea')
    await draft.fill('Keep my draft')
    await panel.getByRole('button', { name: 'Show progress' }).click()
    await contains('Source researcher')
    await contains('5,124')
    await contains('4 / 16')
    assert.deepEqual(await viewer.evaluate(() => window.sent[0]), {
      stage: 'mission', mode: 'full', completed: 1, partner: 3, staged: 0, review: '',
      calls: 4, metered: 3, tokens: 5124, workers: [2, 1, 1, 0, 0], check: '',
    })
    assert.equal(await panel.locator('[data-state=working]').count(), 2)
    assert.equal(await panel.locator('[data-state=saved]').count(), 1)
    assert.equal(await panel.locator('[data-state=queued]').count(), 2)
    assert.equal(await panel.locator('li').count(), 5)
    assert.ok(!(await chat.locator('body').textContent()).includes(secret))
    const fold = panel.locator('button[aria-expanded]')
    await fold.click()
    assert.ok(await panel.locator('ol').isHidden())
    await fold.press('Enter')
    assert.ok(await panel.locator('ol').isVisible())
    await viewer.evaluate(() => window.injectPacket('offline'))
    await contains('Waiting for an update')
    assert.ok(await panel.locator('ol').isHidden())
    await draft.focus()
    current = { ...finished, stage: 'verifying', checkStage: 'proof' }
    await contains('Checking the change')
    await contains('Rattle proof and verdict')
    await contains('32,233')
    assert.ok(await draft.evaluate(el => el === document.activeElement))
    assert.equal(await draft.inputValue(), 'Keep my draft')
    await chat.setViewportSize({ width: 320, height: 600 })
    current = { ...finished, mode: 'interface', checkStage: 'interface' }
    await contains('Interface check only')
    assert.doesNotMatch(await panel.innerText(), /Rattle checks passed/)
    assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth))
    assert.ok(await draft.evaluate(el => el.getBoundingClientRect().bottom <= innerHeight))
    await chat.setViewportSize({ width: 1280, height: 800 })
    await chat.evaluate(() => { location.hash = '#/knowledge' })
    await chat.locator('#compose').waitFor({ state: 'detached' })
    await panel.waitFor({ state: 'hidden' })
    await chat.goBack()
    await panel.waitFor()
    current = { ...finished, started: finished.started + 1 }
    await contains('Viewer disconnected')
    assert.doesNotMatch(await panel.innerText(), /32,233|Rattle checks passed/)
    await panel.getByRole('button', { name: 'Close' }).click()
    await panel.waitFor({ state: 'detached' })
    await close(chat)

    const again = await open()
    await again.locator('#hexViewer').getByRole('button', { name: 'Cancel' }).click()
    await again.locator('#hexViewer').waitFor({ state: 'detached' })
    await close(again)
    const withdrawn = await open()
    await withdrawn.locator('#hexViewer').waitFor()
    await share.click()
    await withdrawn.locator('#hexViewer').waitFor({ state: 'detached' })
    await close(withdrawn)
    auth = false
    const full = await open()
    await full.setViewportSize({ width: 390, height: 800 })
    assert.equal(await full.locator('#hexViewer').count(), 0)
    auth = true
    await full.fill('#login [name=username]', 'admin')
    await full.fill('#login [name=password]', 'fixture-password')
    await full.locator('#login .primary').click()
    await full.getByRole('button', { name: 'Show progress' }).click()
    await full.getByText('Rattle checks passed').first().waitFor()
    assert.ok(await full.locator('#hexDetails').isHidden())
    await full.locator('#hexViewer button[aria-expanded]').click()
    await full.getByRole('button', { name: 'Disconnect' }).click()
    await full.locator('#hexViewer').waitFor({ state: 'detached' })
    await close(full)

    const invalid = await open()
    await invalid.getByRole('button', { name: 'Show progress' }).click()
    await invalid.getByText('Rattle checks passed').first().waitFor()
    await viewer.evaluate(secret => window.injectPacket({ ...window.sent.at(-1), goal: secret }), secret)
    await invalid.getByText('Viewer disconnected').waitFor()
    assert.doesNotMatch(await invalid.locator('#hexViewer').innerText(), /fixture-private|32,233|Rattle checks passed/)
    await close(invalid)
    await viewer.getByRole('button', { name: 'Show in Ratchet' }).waitFor()
    role = 'operator'
    const operator = await open()
    await operator.waitForFunction(() => window.opener === null)
    assert.equal(await operator.locator('#hexViewer').count(), 0)
    await close(operator)
    assert.ok(!JSON.stringify(requests).includes(key))
    assert.ok(!JSON.stringify(requests).includes(secret))
    assert.deepEqual(errors, [])
    console.log('PASS  Hex viewer pairs one mission with one admin tab and preserves the chat draft')
  } finally {
    await context.close()
  }
}
