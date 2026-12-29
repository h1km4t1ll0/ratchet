import assert from 'node:assert/strict'
import { base, checkpoint, state } from './fixture.mjs'

export async function checkDevelop(page) {
  const size = page.viewportSize()
  const language = await page.evaluate(() => localStorage.getItem('ratchet.language'))
  const id = 'develop-test', other = 'develop-other'
  const file = 'src/tasks/restart.rt', second = 'src/tasks/' + 'counter'.repeat(8) + '.rt'
  const goal = 'Check restart handling <b data-fake>once</b>'
  const typed = 'Preserve my message\n</textarea><img data-fake>'
  const pin = 'a'.repeat(40), revision = 'b'.repeat(40)
  const diff = 'diff --git a/' + file + ' b/' + file + '\n--- a/' + file + '\n+++ b/' + file +
    '\n@@ -1 +1 @@\n-err\n+<button data-fake>Hide me</button>\n'
  const info = { base: pin, token: 'c'.repeat(32), files: [file, second], busy: false, current: null }
  const model = { ...state, jobs: [], skills: [], busy: false, task: null, sessions: [],
    config: { ...state.config, provider: 'codex', model: 'Codex' } }
  const user = { username: 'admin', role: 'operator', tenant: 'default', authenticated: true }
  const changes = [], reads = []
  let start, status, hold, disconnected = false
  const handler = async route => {
    const req = route.request().postDataJSON()
    const reply = data => route.fulfill({ json: { data } })
    if (req.op === 'me') return reply(user)
    if (req.op === 'state') return reply(model)
    if (req.op === 'messages') return reply([])
    if (req.op === 'taskStatus' || req.op === 'approval') return reply(null)
    if (req.op === 'autoLocal') return reply(false)
    if (req.op === 'developInfo') {
      reads.push(req)
      if (disconnected) return route.fulfill({ json: {
        error: 'Development bridge offline. Start ./ratchet codex --develop with approved files on the host.',
      } })
      return reply(req.id === id ? info : { ...info, current: null })
    }
    if (req.op === 'developStatus') {
      reads.push(req)
      const sample = status ?? info.current
      if (hold) {
        const held = hold
        hold = undefined
        await held
      }
      if (sample === 'offline') return route.fulfill({ status: 503, json: {} })
      return reply(sample)
    }
    changes.push(req)
    if (req.op === 'developStart') {
      if (start === 'refused') return route.fulfill({ json: { error: 'Source changed' } })
      if (start !== 'lost') info.current = { run: req.token, base: pin, goal, files: [file], stage: 'starting' }
      if (start === 'lost' || start === 'accepted') return route.fulfill({ status: 503, json: {} })
      return reply(info.current)
    }
    if (req.op === 'developStop') {
      info.current = { ...info.current, stage: 'stopping' }
      return reply(info.current)
    }
    return route.fulfill({ json: { error: 'Unexpected write' } })
  }
  const draft = page.locator('#compose textarea')
  const menu = page.locator('[data-act=quickCommands]')
  const action = page.locator('#quick [data-act=develop]')
  const dialog = page.locator('#modal[open]')
  const text = dialog.locator('textarea')
  const check = dialog.getByRole('checkbox', { name: file })
  const command = './ratchet codex --develop src/tasks/restart.rt'
  const button = name => dialog.getByRole('button', { name, exact: true })
  const submit = button('Start mission')
  const open = async () => {
    await menu.click()
    await action.click()
    await dialog.getByText('Develop with Hex', { exact: true }).waitFor()
  }
  const close = async () => {
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
  }
  const fits = async () => assert.ok(await dialog.evaluate(el => {
    const box = el.getBoundingClientRect()
    return box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight &&
      el.scrollWidth <= el.clientWidth && el.querySelector('#develop').scrollWidth <= el.clientWidth
  }))
  const reload = async () => {
    await checkpoint(page)
    await page.reload()
    await draft.waitFor()
  }
  function delayStatus() {
    let release
    hold = new Promise(resolve => { release = resolve })
    return release
  }
  const ready = run => ({ run, base: pin, goal, files: [file], stage: 'ready', checkStage: 'tests',
    revision, branch: 'hex/' + run, diff, task: { completed: 4, callLimit: 16, callsUsed: 6, reviewState: 'approved' } })
  const choose = async () => {
    await text.fill(goal)
    await check.check()
    assert.ok(await submit.isEnabled())
  }
  const startRequest = () => ({ op: 'developStart', id, token: info.token, base: pin, files: [file], input: goal, confirmed: true })
  await page.route(base + '/api', handler)
  try {
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.evaluate(() => localStorage.setItem('ratchet.language', 'en'))
    await page.goto(base + '/#/chats/' + id)
    await reload()
    await menu.click()
    assert.equal(await action.count(), 0)
    user.role = 'admin'
    await reload()
    await page.locator('.mode-btn').click()
    await page.locator('#quick [data-id=read]').click()
    await menu.click()
    assert.equal(await action.count(), 0)
    await page.keyboard.press('Escape')
    assert.deepEqual(reads, [])
    await page.locator('.mode-btn').click()
    await page.locator('#quick [data-id=ask]').click()
    await draft.fill(typed)
    disconnected = true
    await open()
    await dialog.getByText(command).waitFor()
    assert.equal(await submit.count(), 0)
    await close()
    disconnected = false
    info.busy = true
    await open()
    await dialog.getByText('Another mission is running.').waitFor()
    assert.equal(await submit.count(), 0)
    await close()
    info.busy = false
    await open()
    assert.equal(await text.inputValue(), typed)
    assert.equal(await dialog.locator('input:checked,[data-fake]').count(), 0)
    assert.ok(await submit.isDisabled())
    assert.ok((await dialog.innerText()).includes(pin))
    assert.match(await dialog.innerText(), /Codex.*files.*16 model calls.*private draft/s)
    await text.fill('  ')
    await check.check()
    assert.ok(await submit.isDisabled())
    await choose()
    await fits()
    await close()
    assert.equal(await draft.inputValue(), typed)
    assert.deepEqual(changes, [])
    assert.ok(reads.every(req => req.id === id && req.op === 'developInfo' && Object.keys(req).length === 2))
    for (start of ['refused', 'lost']) {
      await open()
      await choose()
      await submit.click()
      await dialog.getByText(start === 'refused' ? 'Source changed' : /Start unconfirmed/).waitFor()
      assert.deepEqual(changes.splice(0), [startRequest()])
      await close()
      assert.equal(await draft.inputValue(), typed)
    }
    start = 'accepted'
    await open()
    await choose()
    await submit.evaluate(el => { el.click(); el.click() })
    const stop = button('Stop')
    await stop.waitFor()
    assert.deepEqual(changes.splice(0), [startRequest()])
    assert.deepEqual(reads.at(-1), { op: 'developInfo', id }, 'recover a lost response by reading, never replay a start')
    status = 'offline'
    await dialog.getByText(/Task updates unavailable/).waitFor()
    assert.ok(await stop.isEnabled())
    status = ready(info.token)
    const late = delayStatus()
    const waitStatus = () => page.waitForRequest(r => r.url() === base + '/api' && r.postDataJSON().op === 'developStatus')
    const pending = await waitStatus()
    await stop.click()
    await dialog.getByText('Stopping…').first().waitFor()
    assert.deepEqual(changes.splice(0), [{ op: 'developStop', id, run: info.token }])
    status = info.current = { ...info.current, stage: 'stopped' }
    late()
    await (await pending.response()).finished()
    await dialog.getByText(/No verified draft/).waitFor()
    assert.equal(await dialog.locator('pre').count(), 0)
    info.token = 'd'.repeat(32)
    await button('New mission').click()
    assert.equal(await text.inputValue(), typed)
    assert.ok(await submit.isDisabled())
    await page.setViewportSize({ width: 320, height: 550 })
    await fits()
    await choose()
    status = undefined
    start = 'normal'
    await submit.click()
    await stop.waitFor()
    assert.deepEqual(changes.splice(0), [startRequest()])
    const result = ready(info.token)
    info.current = { ...result, stage: 'mission',
      task: { completed: 1, partner: 3, callsUsed: 3, callLimit: 16, meteredCalls: 2, reportedTokens: 12345 } }
    await dialog.getByText(/3 \/ 16/).first().waitFor()
    assert.match(await dialog.innerText(), /Reported tokens · 12,345 \(2 \/ 3 Attempts\)/)
    assert.equal(await dialog.locator('pre,[data-fake]').count(), 0)
    await fits()
    await close()
    await open()
    await stop.waitFor()
    assert.ok((await dialog.innerText()).includes(goal))
    info.current = { ...result, stage: 'verifying', checkStage: 'proof' }
    await dialog.getByText('Rattle proof and verdict').first().waitFor()
    assert.ok(!(await dialog.innerText()).includes(revision))
    for (const invalid of [{ run: 'f'.repeat(32) }, { base: revision }, { files: [second] }, { revision: pin },
      { task: { completed: 3, reviewState: 'requested' } }]) {
      status = { ...result, ...invalid }
      await dialog.getByText(/Mission details changed/).waitFor()
      assert.equal(await dialog.locator('pre,[data-fake]').count(), 0)
      await close()
      await open()
      await stop.waitFor()
    }
    status = info.current = result
    await dialog.getByText('Rattle checks passed').first().waitFor()
    assert.ok((await dialog.innerText()).includes(revision))
    assert.ok((await dialog.innerText()).includes(result.branch))
    await dialog.getByText('View diff').click()
    assert.equal(await dialog.locator('pre').textContent(), diff)
    assert.equal(await dialog.locator('[data-fake]').count(), 0)
    await fits()
    await page.setViewportSize({ width: 1280, height: 800 })
    await fits()
    await close()
    await open()
    await dialog.getByText('Rattle checks passed').first().waitFor()
    await close()
    // A newer repository commit must not hide the old pinned draft or
    // prevent the admin from starting on the current revision.
    info.base = 'e'.repeat(40)
    await open()
    await dialog.getByText('Rattle checks passed').first().waitFor()
    assert.ok((await dialog.innerText()).includes(pin))
    await button('New mission').click()
    await text.waitFor()
    assert.ok((await dialog.innerText()).includes(info.base))
    assert.ok(await submit.isDisabled())
    await close()
    info.base = pin
    info.current = { ...result, stage: 'verifying' }
    const old = delayStatus()
    await open()
    const previous = await waitStatus()
    await page.goto(base + '/#/chats/' + other)
    await dialog.waitFor({ state: 'hidden' })
    await page.locator('#view:not([inert]) #compose textarea').fill('Different question')
    await open()
    await text.waitFor()
    old()
    await (await previous.response()).finished()
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    assert.equal(await text.inputValue(), 'Different question')
    assert.equal(await dialog.locator('pre').count(), 0)
    await close()
    await page.goto(base + '/#/chats/' + id)
    await page.waitForFunction(value => document.querySelector('#compose textarea')?.value === value, typed)
    assert.deepEqual(changes, [])
    model.config.provider = 'offline'
    info.current = null
    await reload()
    await open()
    await dialog.getByText(command).waitFor()
    assert.equal(await submit.count(), 0)
    await close()
    info.current = { ...result, stage: 'mission', task: { completed: 1, callsUsed: 2, meteredCalls: 3, reportedTokens: 10 } }
    status = undefined
    await open()
    await stop.waitFor()
    assert.doesNotMatch(await dialog.innerText(), /Reported tokens/)
    await stop.click()
    await dialog.getByText('Stopping…').first().waitFor()
    assert.deepEqual(changes, [{ op: 'developStop', id, run: info.token }])
    await close()
    console.log('PASS  scoped Hex missions require explicit consent, preserve chat, recover starts and reject stale results')
  } finally {
    await page.unroute(base + '/api', handler)
    await page.setViewportSize(size)
    await page.evaluate(lang => lang === null ? localStorage.removeItem('ratchet.language')
      : localStorage.setItem('ratchet.language', lang), language)
  }
}
