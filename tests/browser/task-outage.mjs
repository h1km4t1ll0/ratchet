import assert from 'node:assert/strict'
import { base, checkpoint, state } from './fixture.mjs'

export async function checkTaskOutage(page) {
  const id = 'task-outage', runId = 'a'.repeat(32), prompt = 'Compare samples'
  const running = { id, runId, prompt, status: 'running', phases: 3, completed: 1, updated: 10, error: '',
    reviewState: 'requested', reviewKey: 'b'.repeat(32), repairs: 0,
    outline: ['First sample', 'Second sample', 'Compare'], callLimit: 5, callsUsed: 2,
    meteredCalls: 2, reportedTokens: 48, phaseUsage: [2, 0, 0].map(callsUsed =>
      ({ callsUsed, meteredCalls: callsUsed, reportedTokens: callsUsed * 24 })) }
  const model = { ...state, busy: true, task: running, jobs: [],
    sessions: [{ id, title: 'Samples' }, { id: 'outside', title: 'Another chat' }] }
  const rows = [{ role: 'user', taskRun: runId, phase: 1, phases: 3, content: prompt, time: 1 },
    { role: 'assistant', content: 'First report', time: 2 }]
  const changes = []
  const failure = { status: 503, json: { data: null } }
  let fault, barrier, reads = 0
  const handler = async route => {
    const req = route.request().postDataJSON()
    const reply = data => route.fulfill({ json: { data } })
    if (req.op === 'state') return reply(model)
    if (req.op === 'messages') {
      reads++
      return reply(req.id === id ? rows : [])
    }
    if (req.op === 'taskStatus') {
      const response = fault
      if (barrier) {
        const held = barrier
        barrier = fault = undefined
        await held
      }
      return response ? route.fulfill(response) : reply(model.task)
    }
    if (!['taskStart', 'taskResume', 'taskStop', 'stop', 'chat'].includes(req.op)) return route.fallback()
    changes.push(req)
    if (req.op === 'taskStop') {
      model.busy = false
      model.task = { ...running, status: 'stopped', updated: 11 }
    }
    return reply(model.task)
  }
  const size = page.viewportSize()
  const card = page.locator('#feed .task-card')
  const stop = card.locator('[data-act=taskStop]')
  const details = card.locator('details.task-outline')
  const usage = card.locator('details.phase-usage')
  const shortcut = page.locator('#top .task-link')
  const offline = '.task-offline'
  const status = card.locator('[role=status]')
  const warning = status.locator(offline)
  const draft = page.locator('#compose textarea')
  const busy = page.locator('#top .online.busy')
  const selection = () => draft.evaluate(el => [el.value, el === document.activeElement,
    el.selectionStart, el.selectionEnd, el.selectionDirection])

  // Hold a real retry until a different view or command has superseded it.
  async function staleRetry(action) {
    const release = Promise.withResolvers()
    barrier = release.promise
    let request
    try {
      request = await page.waitForRequest(r => r.url() === base + '/api' && r.postDataJSON().op === 'taskStatus')
      await action()
      assert.ok(await page.locator(offline).isHidden())
    } finally {
      release.resolve()
    }
    const response = await request.response()
    assert.equal(response.status(), 503)
    await response.finished()
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    assert.ok(await page.locator(offline).isHidden(), 'Late failure restored a stale warning')
  }

  await page.route(base + '/api', handler)
  try {
    await checkpoint(page)
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto(base + '/#/chats/' + id)
    await page.reload()
    await details.locator('summary').click()
    await usage.locator('summary').click()
    await draft.fill('Question for later')
    await draft.evaluate(el => el.setSelectionRange(2, 6, 'backward'))
    const ru = await page.evaluate(() => document.documentElement.lang === 'ru')
    const text = ru ? 'Не удалось обновить статус задачи. Повторяем попытку…' : 'Task updates unavailable. Retrying…'
    const initialReads = reads
    const feed = page.locator('#feed')
    await feed.evaluate(el => { el.scrollTop = el.scrollHeight })
    async function unchanged() {
      assert.equal(await status.count(), 1)
      assert.equal(await card.getAttribute('data-status'), 'running')
      assert.equal(await card.getAttribute('data-run'), runId)
      assert.equal(await card.locator('.task-goal').textContent(), prompt)
      assert.equal(await card.locator('.task-review').getAttribute('data-review-state'), 'requested')
      assert.equal(await card.locator('[data-act=taskResume]').count(), 0)
      assert.ok(await stop.isVisible() && await stop.isEnabled())
      assert.equal(await busy.count(), 1)
      assert.deepEqual(await card.locator('progress').evaluate(el => [el.value, el.max]), [1, 3])
      assert.match(await card.locator('.task-usage').innerText(), /2 \/ 5.*48/s)
      assert.ok(await details.locator('ol').isVisible())
      assert.ok(await usage.locator('table').isVisible())
      assert.ok(await card.locator('.task-reports [data-act=taskReport]').isVisible())
      assert.deepEqual(await selection(), ['Question for later', true, 2, 6, 'backward'])
      assert.equal(reads, initialReads)
      const gap = await feed.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight)
      assert.ok(Math.abs(gap) <= 1, 'An outage moved a pinned conversation away from its latest report')
      assert.deepEqual(changes, [])
    }
    for (const response of [failure, { status: 503, json: { message: 'unavailable' } },
      { status: 200, json: { message: 'unavailable' } }]) {
      fault = response
      await warning.waitFor()
      assert.equal(await warning.innerText(), text)
      await unchanged()
      // The first valid response has exactly the same timestamp and counters.
      fault = undefined
      await warning.waitFor({ state: 'hidden' })
      await unchanged()
    }

    // A successful HTTP response can still belong to an older checkpoint.
    // These snapshots would otherwise replace Stop or expose Resume for the wrong work.
    const poll = () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    const noReview = { reviewState: undefined, reviewKey: undefined, repairs: undefined }
    for (const snapshot of [
      { completed: 0, outline: undefined },
      { updated: 9, callsUsed: 1, meteredCalls: 1, reportedTokens: 24, phaseUsage: undefined },
      { id: 'outside' },
      { prompt: 'Different assignment' },
      { phases: 4, outline: undefined, phaseUsage: undefined },
      noReview,
      { ...noReview, completed: 2, updated: 11, phaseUsage: undefined },
    ]) {
      fault = { status: 200, json: { data: { ...running, status: 'interrupted', ...snapshot } } }
      await poll()
      await warning.waitFor()
      assert.equal(await warning.innerText(), text)
      await unchanged()
      fault = undefined
      await poll()
      await warning.waitFor({ state: 'hidden' })
      await unchanged()
    }
    console.log('PASS  stale and contradictory checkpoints preserve Stop, review, reports and the draft')

    fault = failure
    await warning.waitFor()
    await draft.press('Enter')
    assert.equal(await draft.inputValue(), 'Question for later')
    await staleRetry(async () => {
      await page.locator('#rail [data-id=outside]').click()
      await shortcut.waitFor()
    })
    await page.setViewportSize({ width: 320, height: 640 })
    await draft.fill('Another draft')
    fault = failure
    const retry = shortcut.locator('.task-offline[role=status]')
    await retry.waitFor()
    assert.equal(await retry.innerText(), ru ? 'Повторяем…' : 'Retrying…')
    assert.ok((await shortcut.getAttribute('aria-label')).includes(text))
    assert.match(await shortcut.innerText(), /1\/3/)
    assert.ok(await page.locator('#top').evaluate(el => el.scrollWidth <= el.clientWidth))
    assert.deepEqual((await selection()).slice(0, 2), ['Another draft', true])
    fault = undefined
    await retry.waitFor({ state: 'hidden' })
    assert.equal((await shortcut.innerText()).trim(), '1/3')
    assert.ok(!(await shortcut.getAttribute('aria-label')).includes(text))
    await shortcut.click()
    await stop.waitFor()
    assert.equal(await draft.inputValue(), 'Question for later')

    fault = failure
    await warning.waitFor()
    await staleRetry(async () => {
      await stop.click()
      await card.locator('[data-act=taskResume]').waitFor()
    })
    assert.equal(await card.getAttribute('data-status'), 'stopped')
    assert.equal(await busy.count(), 0)
    assert.equal(await draft.inputValue(), 'Question for later')

    // Only a successful explicit null can remove a previously running card.
    model.task = { ...running, updated: 12 }
    model.busy = true
    await page.reload()
    await stop.waitFor()
    fault = failure
    await warning.waitFor()
    model.task = null
    model.busy = false
    fault = undefined
    await card.waitFor({ state: 'detached' })
    assert.equal(await busy.count(), 0)
    assert.ok(await page.locator(offline).isHidden())
    assert.deepEqual(changes, [{ op: 'taskStop', runId, completed: 1 }])
    console.log('PASS  failed task polls preserve drafts and progress until recovery, navigation or Stop')
  } finally {
    await page.unroute(base + '/api', handler)
    await page.setViewportSize(size)
  }
}
