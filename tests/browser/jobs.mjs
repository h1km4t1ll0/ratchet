import assert from 'node:assert/strict'
import { base, draft, state, proof } from './fixture.mjs'

export async function checkManualRun(page, click) {
  // The fixture returns an empty history. A missing entry cannot tell the
  // browser whether this request succeeded, failed or never ran.
  const id = draft.token
  const unknown = 'Could not confirm the task result'
  const failed = 'Task failed with an error'
  const done = 'Report ready'
  for (const [width, data, message] of [
    [375, { id, ok: false }, failed],
    [375, true, unknown],
    [1280, { id, ok: true }, done],
    [1280, { id: 'other', ok: true }, unknown],
    [375, { id, ok: true }, done],
    [375, { id, ok: 'false' }, unknown],
  ]) {
    await page.setViewportSize({ width, height: 720 })
    const requests = []
    const handler = async route => {
      const req = route.request().postDataJSON()
      if (req.op !== 'runJob') return route.fallback()
      requests.push([req.id, req.receipt, req.guard])
      await route.fulfill({ json: { data } })
    }
    await page.route(base + '/api', handler)
    try {
      await click('.live-job [data-act=runJob]')
      await page.waitForFunction(label => document.querySelector('#toast').textContent === label, message)
      assert.equal(await page.textContent('#toast'), message)
      assert.deepEqual(requests, [[id, 'status', 'c'.repeat(32)]])
      await page.waitForSelector('.live-job [data-act=resumeJob]')
    } finally {
      await page.unroute(base + '/api', handler)
    }
  }
  // A stale or missing revision cannot turn into a legacy unguarded run.
  let sent = 0
  const intercept = async route => {
    const req = route.request().postDataJSON()
    if (req.op === 'runJob') {
      sent++
      return route.fulfill({ json: { data: { id, ok: true } } })
    }
    return route.fallback()
  }
  await page.route(base + '/api', intercept)
  try {
    for (const value of ['', 'z'.repeat(32), 'a'.repeat(31)]) {
      await page.locator('.live-job').evaluate((card, guard) => { card.dataset.runGuard = guard }, value)
      await click('.live-job [data-act=runJob]')
      await page.locator('.live-job[data-run-guard="' + 'c'.repeat(32) + '"]').waitFor()
      await page.waitForFunction(() => document.querySelector('#toast').textContent ===
        'Task changed or already ran. No new run started.')
    }
    assert.equal(sent, 0)
  } finally {
    await page.unroute(base + '/api', intercept)
  }
  console.log('PASS  manual job receipts, missing history and unconfirmed results on mobile and desktop')
}

// The form must send the version it opened and keep the user's unsaved
// edit visible on a server conflict. A second attempt must not rebase it.
export async function checkStaleEditor(page, click, form) {
  const title = page.locator(form + ' [name=title]')
  const initial = await title.inputValue()
  const script = await page.inputValue(form + ' [name=script]')
  const conflict = 'Task changed. Reopen it before saving.'
  const bodies = []
  const handler = async route => {
    const req = route.request().postDataJSON()
    if (req.op !== 'editJob') return route.fallback()
    bodies.push(req)
    await route.fulfill({ json: { error: conflict } })
  }
  await page.route(base + '/api', handler)
  try {
    for (const [i, name] of ['First change', 'Second change'].entries()) {
      await title.fill(name)
      const pending = page.waitForResponse(r => r.url() === base + '/api' && r.request().postDataJSON().op === 'editJob')
      await click(form + ' .primary')
      await pending
      await page.locator(form + ' .hex-error').getByText(conflict, { exact: true }).waitFor()
      assert.equal(await title.inputValue(), name)
      assert.equal(await page.inputValue(form + ' [name=script]'), script)
      assert.equal(bodies[i].base.title, initial)
      assert.equal(bodies[i].base.script, script)
      assert.equal(bodies[i].title, name)
      assert.equal(bodies[i].id, draft.token)
      assert.equal(bodies[i].base.id, draft.token)
      assert.deepEqual(bodies[i].base, bodies[0].base)
    }
  } finally {
    await page.unroute(base + '/api', handler)
  }
  await title.fill(initial)
}

// A paused task can have a report in transit. Follow it through the real
// poller without clicking Run again or reloading the application.
export async function checkRunRecovery(page) {
  const origin = page.url()
  const id = 'receipt-test'
  const trigger = { ...draft, id, executable: proof, next: 0, paused: true }
  const time = Date.now()
  const known = { id, title: 'Folder check', time, scheduledFor: time - 60000,
    ok: true, status: 'success', result: 'Folder unchanged', runId: '1'.repeat(32), executable: proof, recovered: true }
  const unknown = { ...known, time: time + 1, scheduledFor: 0, ok: false, status: 'unknown',
    result: 'Unconfirmed output must stay hidden', runId: '2'.repeat(32) }
  const stale = { ...known, runId: '3'.repeat(32), executable: 'b'.repeat(64), result: 'Previous version' }
  const chat = 'job-' + id
  let pending = true
  let runs = 0
  const handler = async route => {
    const req = route.request().postDataJSON()
    if (req.op === 'runJob') runs++
    if (req.op === 'state') return route.fulfill({ json: { data: {
      ...state, jobs: [trigger], sessions: [{ id: chat, title: 'Reports' }],
      pendingRuns: pending ? [id] : [], history: pending ? [known] : [known, unknown, stale],
    } } })
    if (req.op === 'messages' && req.id === chat) return route.fulfill({ json: { data: [
      { ...known, role: 'assistant', job: known.title, content: known.result },
      { ...unknown, role: 'error', job: unknown.title, content: unknown.result },
    ] } })
    return route.fallback()
  }
  await page.route(base + '/api', handler)
  try {
    await page.setViewportSize({ width: 320, height: 720 })
    await page.evaluate(() => { location.hash = '#/scripts' })
    const task = page.locator('[data-job="receipt-test"]')
    await task.getByText('Waiting for report').waitFor()
    assert.equal(await task.locator('[data-act=runJob]').count(), 0)
    assert.match(await task.innerText(), /Report recovered/)
    pending = false
    await task.getByText('Outcome unknown', { exact: false }).waitFor({ timeout: 35000 })
    assert.equal(await task.locator('[data-act=runJob]').count(), 1)
    assert.doesNotMatch(await task.textContent(), /Previous version|Unconfirmed output/)
    await task.locator(':scope > details > summary').press('Enter')
    await task.getByText('Manual run').press('Space')
    const evidence = task.locator('.run-evidence')
    await evidence.locator('code').first().waitFor()
    assert.deepEqual(await evidence.locator('code').allTextContents(), [unknown.runId, proof])
    assert.match(await task.innerText(), /Hex did not repeat the action/)
    assert.ok(await task.evaluate(el => el.scrollWidth <= el.clientWidth))
    await page.locator('.hex-history > summary').press('Enter')
    await page.getByText('Folder unchanged', { exact: true }).waitFor()
    await page.setViewportSize({ width: 1280, height: 720 })
    await task.locator('[data-act=open]').click()
    await page.locator('#feed .run-unknown').waitFor()
    assert.doesNotMatch(await page.innerText('#feed'), /Unconfirmed output|Task failed/)
    const receipts = page.locator('#feed .run-evidence')
    assert.equal(await receipts.count(), 2)
    assert.match(await receipts.first().innerText(), /Report recovered.*Scheduled run/)
    await receipts.last().locator('summary').press('Enter')
    assert.deepEqual(await receipts.last().locator('code').allTextContents(), [unknown.runId, proof])
    await page.setViewportSize({ width: 320, height: 720 })
    assert.ok(await receipts.last().evaluate(el => el.scrollWidth <= el.clientWidth))
    assert.equal(runs, 0)
  } finally {
    await page.unroute(base + '/api', handler)
    await page.goto(origin)
    await page.waitForSelector('.suggestions [data-act=writeScript]')
  }
  console.log('PASS  pending, recovered and unknown task outcomes, proof identity, keyboard and stale versions')
}
