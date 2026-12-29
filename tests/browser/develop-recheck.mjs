import assert from 'node:assert/strict'
import { base } from './fixture.mjs'

// All of these missions completed model review. Only the host's final
// verified result can attest that either verification step passed.
export async function assertChecks(dialog, state, interrupted) {
  const status = await dialog.locator('#develop > [role=status]').innerText()
  assert.match(status, /Agent phases/)
  assert.doesNotMatch(status, /Phases completed/)
  assert.equal(await dialog.locator('.develop-checks [data-check]').count(), 3)
  const row = async key => {
    const item = dialog.locator('.develop-checks [data-check=' + key + ']')
    assert.ok(await item.isVisible(), 'expected a visible ' + key + ' row')
    return item.innerText()
  }
  const [review, proof, tests] = await Promise.all(['review', 'proof', 'tests'].map(row))
  assert.match(review, /Approved/)
  assert.doesNotMatch(review, /Passed|Working/)
  if (state === 'ready') {
    assert.match(proof, /Passed/)
    assert.match(tests, /Passed/)
  } else {
    assert.doesNotMatch(proof + '\n' + tests, /Passed/)
  }
  if (state === 'verifying') {
    assert.match(proof, /Working/)
    assert.match(tests, /Pending/)
    assert.doesNotMatch(tests, /Working/)
  } else {
    assert.doesNotMatch(proof + '\n' + tests, /Working/)
  }
  if (interrupted === 'proof') assert.match(proof, /Stopped/)
  if (interrupted === 'tests') assert.match(tests, /Stopped/)
}

// The original chat and the existing mission route stay in place. Capture
// every retry separately so a start, extra write or stale stop fails the caller.
export async function checkRecheck(page, { id, info, result, open, close, fits, dialog, draft, shortcut }) {
  const typed = await draft.inputValue()
  const size = page.viewportSize()
  const source = { ...result, stage: 'stopped', reason: 'proof', canRecheck: true }
  const run = '7'.repeat(32)
  const saved = { ...result, run, recheck: true }
  const running = { ...saved, stage: 'verifying', checkStage: 'proof' }
  const request = { op: 'developRecheck', id, run: source.run, confirmed: true }
  const retry = dialog.getByRole('button', { name: 'Retry verification', exact: true })
  const stop = dialog.getByRole('button', { name: 'Stop', exact: true })
  const offer = dialog.getByText('Reuse the reviewed change. No new Codex calls.', { exact: true })
  const reused = dialog.getByText('Rechecking a saved change. Usage is from the original mission.', { exact: true })
  const completedUsage = async () => {
    assert.equal(await reused.count(), 0)
    assert.ok(await dialog.getByText('Usage is from the original mission.', { exact: true }).isVisible())
  }
  const lost = dialog.getByText('Retry unconfirmed. Check status before trying again.', { exact: true })
  const writes = [], reads = []
  let answer
  const handler = async route => {
    const req = route.request().postDataJSON()
    const reply = data => route.fulfill({ json: { data } })
    if (req.op === 'developInfo') reads.push(req)
    if (req.op === 'developStatus') {
      reads.push(req)
      return reply(info.current)
    }
    if (req.op === 'developStop') {
      writes.push(req)
      info.current = { ...running, stage: 'stopped', reason: 'cancelled' }
      return reply(info.current)
    }
    if (req.op !== 'developRecheck') return route.fallback()
    writes.push(req)
    if (answer === 'refused') return route.fulfill({ json: { error: 'Source changed' } })
    if (answer === 'accepted') info.current = running
    if (answer === 'lost' || answer === 'accepted') return route.fulfill({ status: 503, json: {} })
    return reply(answer)
  }
  await page.route(base + '/api', handler)
  try {
    for (const invalid of [{ stage: 'ready' }, { reason: 'cancelled' }, { reason: 'interrupted' }, { reason: 'review' },
      { reason: ['proof'] }, { canRecheck: 1 }, { canRecheck: 'true' }, { canRecheck: undefined }]) {
      info.current = { ...source, ...invalid }
      await open()
      await dialog.getByRole('button', { name: 'New mission' }).waitFor()
      assert.equal(await retry.count(), 0)
      assert.equal(await offer.count(), 0)
      if (invalid.reason === 'review') {
        assert.match(await dialog.locator('[data-check=review]').innerText(), /Rejected/)
        assert.doesNotMatch(await dialog.locator('.develop-checks').innerText(), /Approved|Passed|Working/)
      }
      await close()
    }
    await page.setViewportSize({ width: 320, height: 550 })
    // Keep recovery in sight even when the scope or usage pushes the
    // ordinary actions below the fold. A sticky button can obscure another
    // control that Playwright would happily scroll into view before a click.
    const reachable = el => {
      const { left, width, top, bottom } = el.getBoundingClientRect()
      return [top + 2, bottom - 2].every(y => el.contains(document.elementFromPoint(left + width / 2, y)))
    }
    for (const width of [320, 1280]) {
      await page.setViewportSize({ width, height: 550 })
      info.current = { ...source, goal: 'Check the plan reader. '.repeat(60).trim() }
      await open()
      await retry.waitFor()
      await fits()
      const body = dialog.locator('#develop')
      assert.equal(await body.evaluate(el => el.scrollTop), 0)
      assert.ok(await retry.evaluate(reachable), 'retry must be reachable before scrolling')
      assert.ok(await offer.evaluate(reachable), 'show which change and calls a retry would use')
      const scope = body.locator('.develop-scope')
      const goal = scope.locator('.develop-goal')
      assert.equal(await goal.textContent(), info.current.goal)
      assert.ok(await goal.evaluate(reachable), 'identify the task before retrying')
      assert.ok(await goal.evaluate(el => el.scrollHeight > el.clientHeight))
      await scope.locator('summary').press('Enter')
      assert.ok(await goal.evaluate(el => el.scrollHeight === el.clientHeight))
      assert.ok(await retry.evaluate(reachable), 'reading the complete goal must leave retry in reach')
      await scope.locator('summary').press('Enter')
      await body.evaluate(el => { el.scrollTop = el.scrollHeight })
      assert.ok(await retry.evaluate(reachable))
      assert.ok(await dialog.getByRole('button', { name: 'New mission' }).evaluate(reachable))
      await close()
    }
    await page.setViewportSize({ width: 320, height: 550 })
    for (const reason of ['setup', 'tests', 'proof']) {
      info.current = { ...source, reason }
      await open()
      await offer.waitFor()
      await assertChecks(dialog, 'stopped')
      if (reason !== 'setup') assert.match(await dialog.locator('[data-check=' + reason + ']').innerText(), /Error/)
      await retry.evaluate(el => el.click())
      await fits()
      await close()
    }
    assert.deepEqual(writes, [])
    for (answer of ['refused', 'lost']) {
      await open()
      await retry.click()
      await (answer === 'lost' ? lost : dialog.getByText('Source changed')).waitFor()
      assert.doesNotMatch(await dialog.innerText(), /Passed|Working/)
      assert.deepEqual(writes.splice(0), [request])
      assert.equal(await retry.count(), 0)
      if (answer === 'lost') {
        await dialog.getByRole('button', { name: 'Check status' }).click()
        await retry.waitFor()
        assert.deepEqual(writes, [])
      }
      await close()
    }
    // Neither a retry of the old run ID nor an unrelated ready result
    // can replace the reviewed source, even if its approval is complete.
    for (const mismatch of [{ run: source.run }, { run: '7'.repeat(31) }, { recheck: undefined },
      { recheck: 'true' }, { goal: 'Wrong goal' }, { files: [info.files[1]] }, { base: '8'.repeat(40) }]) {
      answer = { ...saved, ...mismatch }
      await open()
      await retry.click()
      await dialog.getByText(/Retry unconfirmed|Mission details changed/).waitFor()
      assert.doesNotMatch(await dialog.innerText(), /Passed|Working/)
      assert.equal(await dialog.locator('.develop-pr,.develop-diff').count(), 0)
      assert.doesNotMatch(await dialog.innerText(), /Rattle checks passed|Wrong goal/)
      assert.deepEqual(writes.splice(0), [request])
      await close()
    }
    answer = 'accepted'
    await open()
    reads.length = 0
    await retry.press('Enter')
    await stop.waitFor()
    await reused.waitFor()
    await assertChecks(dialog, 'verifying')
    assert.deepEqual(reads[0], { op: 'developInfo', id })
    assert.deepEqual(writes.splice(0), [request])
    assert.equal(await retry.count(), 0)
    assert.equal(await dialog.locator('.develop-pr,.develop-diff').count(), 0)
    assert.match(await dialog.innerText(), /6 \/ 16/)
    await fits()
    await close()
    await page.setViewportSize(size)
    await shortcut.click()
    await stop.waitFor()
    await reused.waitFor()
    await stop.click()
    await dialog.getByText('Mission cancelled.').waitFor()
    await assertChecks(dialog, 'stopped')
    await completedUsage()
    assert.deepEqual(writes.splice(0), [{ op: 'developStop', id, run }])
    await close()
    answer = running
    info.current = source
    await open()
    await retry.click()
    await stop.waitFor()
    info.current = saved
    await dialog.getByText('Rattle checks passed').waitFor()
    await assertChecks(dialog, 'ready')
    assert.deepEqual(reads.at(-1), { op: 'developStatus', id, run })
    await completedUsage()
    assert.equal(await retry.count(), 0)
    assert.equal(await dialog.locator('pre').textContent(), saved.diff)
    assert.deepEqual(writes, [request])
    await close()
    assert.equal(await draft.inputValue(), typed)
    console.log('PASS  explicit verification retry reuses only the reviewed change and follows its new run')
  } finally {
    await page.unroute(base + '/api', handler)
    await page.setViewportSize(size)
  }
}
