import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { viewerAssets } from './mission-view.mjs'
import { staticPath } from '../assets.mjs'
import { base, coverage, state } from './fixture.mjs'

const origin = 'http://127.0.0.1:51387'
const key = 'private-test_fragment-123'
const secret = 'fixture-private-text'
const usage = (callsUsed, meteredCalls, reportedTokens) => ({ callsUsed, meteredCalls, reportedTokens })
const mission = {
  branch: 'hex/draft-test', base: 'a'.repeat(40), stage: 'mission', mode: 'full',
  goal: secret, files: [secret + '.rt'], diff: secret, chat: [secret], started: Date.now() - 15000,
  task: { completed: 1, partner: 3, callsUsed: 4, callLimit: 16, workerCalls: [2, 1, 1, 0, 0],
    phaseUsage: [usage(2, 2, 3800), usage(1, 0, 0), usage(1, 1, 1324), usage(0, 0, 0)],
    meteredCalls: 3, reportedTokens: 5124, outline: Array(4).fill(secret) },
}
const finished = {
  ...mission, stage: 'ready', checkStage: 'tests',
  task: { completed: 4, reviewState: 'approved', callsUsed: 8, callLimit: 16, meteredCalls: 8,
    phaseUsage: [usage(2, 2, 8000), usage(1, 1, 0), usage(1, 1, 7400), usage(4, 4, 16833)],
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
      if (window.legacy) {
        delete event.data.phaseUsage
        delete event.data.focused
      }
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
    if (host === origin && viewerAssets.has(pathname)) return asset(route, viewerAssets.get(pathname))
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
    await panel.locator('ol').getByText('Source researcher').waitFor()
    await contains('5,124')
    await contains('4 / 16')
    const breakdown = panel.locator('.hex-usage')
    const summary = breakdown.locator('summary')
    const amounts = breakdown.locator('.hex-cost b')
    await summary.press('Enter')
    assert.deepEqual(await amounts.allTextContents(), ['3,800', '—', '1,324'])
    assert.match(await breakdown.innerText(), /0 \/ 1/)
    assert.equal(await breakdown.locator('progress').count(), 2)
    assert.deepEqual(await viewer.evaluate(() => window.sent[0]), {
      stage: 'mission', mode: 'full', completed: 1, partner: 3, staged: 0, review: '',
      calls: 4, metered: 3, tokens: 5124, workers: [2, 1, 1, 0, 0], check: '', usage: mission.task.phaseUsage,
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
    // The final phase includes review. A measured zero is different from missing usage.
    await summary.focus()
    current = { ...mission, task: { ...finished.task, completed: 3, reviewState: 'checking' } }
    await contains('16,833')
    assert.ok(await summary.evaluate(el => document.activeElement === el && el.parentNode.open))
    assert.deepEqual(await amounts.allTextContents(), ['8,000', '0', '7,400', '16,833'])
    assert.match(await breakdown.innerText(), /Implementer \+ Reviewer/)
    assert.equal(await breakdown.locator('progress').last().getAttribute('max'), '32233')
    await viewer.evaluate(() => window.injectPacket('offline'))
    await contains('Waiting for an update')
    assert.ok(await panel.locator('ol').isHidden())
    assert.ok(await summary.isHidden())
    await draft.focus()
    current = { ...finished, stage: 'verifying', checkStage: 'proof' }
    await contains('Checking the change')
    await contains('Rattle proof and verdict')
    await contains('32,233')
    assert.ok(await draft.evaluate(el => el === document.activeElement))
    assert.equal(await draft.inputValue(), 'Keep my draft')
    await chat.setViewportSize({ width: 320, height: 600 })
    assert.ok(await summary.isVisible())
    assert.ok(await breakdown.evaluate(el => el.open && el.scrollWidth <= el.clientWidth))
    current = { ...mission, task: { ...mission.task, workerCalls: [0, 3, 1, 0, 0],
      phaseUsage: [usage(0, 0, 0), usage(3, 2, 3800), usage(1, 1, 1324), usage(0, 0, 0)] } }
    await contains('5,124')
    assert.ok(await summary.isHidden())
    assert.equal(await viewer.evaluate(() => window.sent.at(-1).usage), null)
    current = { ...finished, mode: 'interface', checkStage: 'interface', task: { ...finished.task,
      phaseUsage: [{ ...finished.task.phaseUsage[0], note: secret }, ...finished.task.phaseUsage.slice(1)] } }
    await contains('Interface check only')
    assert.doesNotMatch(await panel.innerText(), /Rattle checks passed/)
    assert.ok(await summary.isHidden())
    assert.equal(await viewer.evaluate(() => window.sent.at(-1).usage), null)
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
    await full.locator('.hex-usage summary').click()
    await full.locator('.hex-cost').last().getByText('16,833').waitFor()
    // At phone height, opening the breakdown should leave the shortcuts above the composer.
    assert.ok(await full.locator('#feed .suggestions').evaluate(el => {
      const bounds = el.getBoundingClientRect()
      return bounds.top >= document.querySelector('#feed').getBoundingClientRect().top &&
        bounds.bottom <= document.querySelector('#compose').getBoundingClientRect().top + 1
    }))
    await full.getByRole('button', { name: 'Disconnect' }).click()
    await full.locator('#hexViewer').waitFor({ state: 'detached' })
    await close(full)

    await viewer.evaluate(() => { window.legacy = true })
    const legacy = await open()
    await legacy.getByRole('button', { name: 'Show progress' }).click()
    await legacy.getByText('Rattle checks passed').first().waitFor()
    assert.equal(await viewer.evaluate(() => Object.hasOwn(window.sent.at(-1), 'usage')), false)
    assert.ok(await legacy.locator('.hex-usage summary').isHidden())
    await legacy.getByRole('button', { name: 'Disconnect' }).click()
    await close(legacy)
    await viewer.evaluate(() => { window.legacy = false })
    await viewer.getByRole('button', { name: 'Show in Ratchet' }).waitFor()
    const malformed = await open()
    await malformed.getByRole('button', { name: 'Show progress' }).click()
    await malformed.getByText('Rattle checks passed').first().waitFor()
    await viewer.evaluate(() => {
      const packet = structuredClone(window.sent.at(-1))
      packet.usage.entries = 0
      window.injectPacket(packet)
    })
    await malformed.getByText('Viewer disconnected').waitFor()
    await close(malformed)
    await viewer.getByRole('button', { name: 'Show in Ratchet' }).waitFor()
    const invalid = await open()
    await invalid.getByRole('button', { name: 'Show progress' }).click()
    await invalid.getByText('Rattle checks passed').first().waitFor()
    await viewer.evaluate(secret => window.injectPacket({ ...window.sent.at(-1), goal: secret }), secret)
    await invalid.getByText('Viewer disconnected').waitFor()
    assert.doesNotMatch(await invalid.locator('#hexViewer').innerText(), /fixture-private|32,233|Rattle checks passed/)
    await close(invalid)
    await viewer.getByRole('button', { name: 'Show in Ratchet' }).waitFor()
    // A one-phase mission cannot be rendered as a four-phase plan.
    const focused = { ...mission, branch: 'hex/draft-focused', focused: true, stage: 'starting', task: undefined }
    current = focused
    await viewer.locator('#branch').filter({ hasText: 'hex/draft-focused' }).waitFor()
    await viewer.evaluate(() => { window.sent = []; window.legacy = true })
    const unsupported = await open()
    await unsupported.getByRole('button', { name: 'Show progress' }).click()
    await unsupported.getByText('Viewer disconnected').waitFor()
    assert.deepEqual(await viewer.evaluate(() => window.sent), ['disconnect'])
    await close(unsupported)
    await viewer.evaluate(() => { window.sent = []; window.legacy = false })
    const live = await open()
    const box = live.locator('#hexViewer')
    await box.getByRole('button', { name: 'Show progress' }).click()
    await box.getByText('Preparing the mission').waitFor()
    assert.equal(await box.locator('[aria-expanded] b').innerText(), '0 / 1')
    assert.equal(await box.locator('li').count(), 2)
    assert.equal(await box.locator('.hex-budget i').count(), 4)
    const sample = { phases: 1, callLimit: 4, completed: 0, callsUsed: 2, workerCalls: [0, 0, 0, 1, 1],
      reportedTokens: 4184, meteredCalls: 2, phaseUsage: [usage(2, 2, 4184)] }
    const step = task => ({ ...focused, stage: 'mission', task: { ...sample, ...task } })
    current = step({ reviewState: 'checking', callsUsed: 1, workerCalls: [0, 0, 0, 1, 0],
      meteredCalls: 1, phaseUsage: [usage(1, 1, 4184)] })
    await box.locator('li[data-state=saved]').getByText('Implementer').waitFor()
    assert.equal(await box.locator('li[data-state=working]').count(), 0)
    current = step({ reviewState: 'checking' })
    await box.getByText('Reviewing the change').waitFor()
    await box.locator('li[data-state=working]').getByText('Reviewer').waitFor()
    current = step({ reviewState: 'repairing' })
    await box.locator('li[data-state=working]').getByText('Implementer').waitFor()
    for (const [reviews, states] of [['stopped', 'unknown'], ['unknown', 'unknown'], ['saved', 'stopped']].entries()) {
      const task = { ...sample, reviewState: 'rejected', workerCalls: [0, 0, 0, 2, reviews], callsUsed: 2 + reviews,
        phaseUsage: [usage(2 + reviews, 2, 4184)] }
      current = { ...step(task), stage: 'stopped' }
      await box.locator('[role=status]').filter({ hasText: 'Stopped' }).waitFor()
      await box.locator('.hex-metrics b').first().filter({ hasText: (2 + reviews) + ' / 4' }).waitFor()
      assert.deepEqual(await box.locator('li').evaluateAll(rows => rows.map(row => row.dataset.state)), states)
    }
    current = { ...step({ completed: 1, reviewState: 'approved', callsUsed: 4, workerCalls: [0, 0, 0, 2, 2],
      phaseUsage: [usage(4, 2, 4184)] }), stage: 'ready' }
    await box.locator('[role=status]').filter({ hasText: 'Rattle checks passed' }).waitFor()
    assert.equal(await box.locator('li[data-state=saved]').count(), 2)
    assert.equal(await box.locator('[aria-expanded] b').innerText(), '1 / 1')
    await box.locator('.hex-usage summary').click()
    assert.match(await box.locator('.hex-cost').innerText(), /Implementer \+ Reviewer[\s\S]*4,184/)
    assert.doesNotMatch(await box.innerText(), /Planner|researcher|fixture-private/i)
    await live.setViewportSize({ width: 320, height: 680 })
    assert.ok(await box.evaluate(el => el.scrollWidth <= el.clientWidth))
    const sent = await viewer.evaluate(() => window.sent)
    assert.ok(!JSON.stringify(sent).includes(secret))
    assert.ok(sent.every(packet => packet.focused === true))
    await viewer.evaluate(() => {
      window.injectPacket('offline')
      const { focused, ...packet } = window.sent.at(-1)
      window.injectPacket({ ...packet, workers: null, usage: null, completed: 4 })
    })
    await box.getByText('Viewer disconnected').waitFor()
    await close(live)
    for (const change of [{ partner: 3 }, { focused: false }, { workers: [1, 0, 0, 1, 2] },
      { usage: [usage(4, 2, 4185)] }, { mode: 'interface' }, { review: 'checking' }]) {
      await viewer.getByRole('button', { name: 'Show in Ratchet' }).waitFor()
      const bad = await open()
      await bad.getByRole('button', { name: 'Show progress' }).click()
      await bad.getByText('Rattle checks passed').first().waitFor()
      await viewer.evaluate(edit => window.injectPacket({ ...window.sent.at(-1), ...edit }), change)
      await bad.getByText('Viewer disconnected').waitFor()
      await close(bad)
    }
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
