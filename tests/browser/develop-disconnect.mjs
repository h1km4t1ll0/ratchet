import assert from 'node:assert/strict'
import { base } from './fixture.mjs'
import { assertChecks } from './develop-recheck.mjs'

// Host reconnection changes the run available for controls. A saved result
// must still belong to exactly the mission the user was watching.
export async function checkDisconnect(page, { id, info, changes, draft, open, close, ready, dialog }) {
  const typed = await draft.inputValue()
  const old = '1'.repeat(32), fresh = '2'.repeat(32)
  const restored = { ...ready(fresh), restored: true, restoredFrom: old }
  const { files, goal, task } = restored
  const watching = { run: old, base: info.base, goal, files, task, stage: 'verifying', checkStage: 'proof', proofStep: 'verdict' }
  const failed = { ...watching, run: fresh, stage: 'stopped', reason: 'proof', canRecheck: true,
    restored: true, restoredFrom: old }
  const interrupted = { ...failed, reason: 'interrupted', verificationInterrupted: true }
  const saved = 'The bridge disconnected during verification. The reviewed change is saved.'
  const lookup = { op: 'developInfo', id }
  const poll = { op: 'developStatus', id, run: old }
  const cancel = { op: 'developStop', id, run: old }
  const retryRequest = { op: 'developRecheck', id, run: fresh, confirmed: true }
  const calls = []
  let answer, refusal, stopped
  const handler = async route => {
    const req = route.request().postDataJSON()
    if (!req.op.startsWith('develop')) return route.fallback()
    calls.push(req)
    if (req.op === 'developInfo' && answer === 'busy')
      return route.fulfill({ json: { data: { ...info, busy: true, current: null } } })
    if (req.op === 'developInfo' && answer)
      return route.fulfill({ json: { data: { ...info, base: answer.base, current: answer } } })
    if (req.op === 'developStatus' && refusal)
      return route.fulfill({ json: { error: 'Development request expired.' } })
    if (req.op === 'developRecheck')
      return route.fulfill({ json: { data: { ...watching, run: '4'.repeat(32), recheck: true } } })
    if (req.op === 'developStop' && stopped) return route.fulfill({ json: { data: stopped } })
    return route.fulfill({ status: 503, json: {} })
  }
  const button = name => dialog.getByRole('button', { name, exact: true })
  const check = button('Check status')
  const stop = button('Stop')
  const retry = button('Retry verification')
  const expectSaved = async () => {
    await dialog.getByText(saved, { exact: true }).waitFor({ timeout: 2000 })
    await assertChecks(dialog, 'stopped', answer.checkStage)
    assert.ok(await retry.isEnabled())
    assert.equal(await dialog.locator('.develop-pr,.develop-diff').count(), 0)
    assert.doesNotMatch(await dialog.innerText(), /checks\.log|Rattle checks passed|The mission was interrupted/)
  }
  const paused = 'Live updates paused. Check the connection to resume.'
  const unconfirmed = 'Stop unconfirmed. Check the mission status before trying again.'
  const expectPaused = async (label, expected) => {
    await dialog.getByText(label, { exact: true }).waitFor({ timeout: 2000 })
    await assertChecks(dialog, 'paused')
    assert.ok(await dialog.locator('.develop-proof-step').isHidden())
    assert.ok(await check.isVisible() && await check.isEnabled())
    await page.clock.fastForward(60000)
    assert.deepEqual(calls, expected, 'a paused panel must not poll, discover another host or repeat a write')
    assert.equal(await button('Start mission').count(), 0)
    assert.equal(await draft.inputValue(), typed)
  }
  const watch = async () => {
    calls.length = 0
    answer = watching
    await open()
    await stop.waitFor()
    await assertChecks(dialog, 'verifying')
    assert.equal(await dialog.locator('.develop-proof-step').innerText(), '3 / 3 · Checking the executable')
    assert.deepEqual(calls, [lookup])
  }

  // This is the last panel scenario. Advance browser timers while responses
  // still run through the same intercepted API and production event handlers.
  const now = Date.now()
  await page.clock.install({ time: now - 60000 })
  await page.clock.pauseAt(now)
  await page.route(base + '/api', handler)
  try {
    for (const candidate of [
      restored,
      interrupted,
      { ...restored, restoredFrom: '3'.repeat(32) },
      { ...restored, run: old },
      { ...restored, goal: 'Replacement' },
      { ...restored, base: 'e'.repeat(40) },
      { ...restored, files: [info.files[1]] },
      // Matching source and run identity cannot change the approved route.
      { ...restored, focused: true, task: { ...task, phases: 1, completed: 1, callLimit: 4, callsUsed: 2,
        workerCalls: [0, 0, 0, 1, 1] } },
      { ...failed, goal: 'Replacement' },
    ]) {
      refusal = candidate !== restored
      await watch()
      await page.clock.fastForward(2500)
      await dialog.getByText(/Task updates unavailable/).waitFor()
      assert.ok(await dialog.locator('.develop-proof-step').isHidden())
      assert.doesNotMatch(await dialog.locator('.develop-checks').innerText(), /Passed/)
      assert.equal(await check.count(), 0)
      assert.deepEqual(calls, [lookup, poll])
      await page.clock.fastForward(2500)
      await expectPaused(paused, [lookup, poll, poll])
      answer = candidate
      await check.click()
      if (candidate === restored) {
        await dialog.getByText(/Recovered from a previous connection/).waitFor()
        await dialog.getByText('Rattle checks passed', { exact: true }).first().waitFor()
        await assertChecks(dialog, 'ready')
        assert.equal(await dialog.locator('.develop-pr [role=region]').textContent(), restored.pr)
        assert.equal(await dialog.locator('.develop-diff pre').textContent(), restored.diff)
      } else if (candidate === interrupted) {
        await expectSaved()
      } else {
        await dialog.getByText(/Mission details changed/).waitFor()
        assert.equal(await dialog.locator('.develop-pr,.develop-diff,.develop-recheck,.develop-actions').count(), 0)
        assert.doesNotMatch(await dialog.innerText(), /Rattle checks passed|Replacement|Retry verification/)
      }
      await page.clock.fastForward(60000)
      assert.deepEqual(calls, [lookup, poll, poll, lookup])
      if (candidate === interrupted) {
        await retry.click()
        await stop.waitFor()
        await assertChecks(dialog, 'verifying')
        assert.deepEqual(calls, [lookup, poll, poll, lookup, retryRequest])
        assert.equal(await dialog.getByText(saved).count(), 0)
      }
      await close()
    }

    // A direct lookup after a restart must validate the same recovery
    // marker. Neither a generic interruption nor a cancellation suffices.
    for (const checkStage of ['setup', 'tests']) {
      calls.length = 0
      answer = { ...interrupted, checkStage, recheck: true }
      await open()
      await expectSaved()
      assert.doesNotMatch(await dialog.innerText(), /Rechecking a saved change/)
      assert.ok(await dialog.getByText('Usage is from the original mission.', { exact: true }).isVisible())
      await close()
      assert.deepEqual(calls, [lookup])
    }
    for (const conflict of [
      { checkStage: undefined }, { checkStage: 'unknown' }, { checkStage: 'prepare' },
      { verificationInterrupted: undefined }, { verificationInterrupted: 'true' },
      { restored: undefined, restoredFrom: undefined }, { canRecheck: false },
      { reason: 'cancelled' }, { reason: 'proof' }, { log: 'draft-other' },
      { diff: restored.diff }, { pr: restored.pr }, { branch: restored.branch }, { revision: restored.revision },
      { task: { ...task, reviewState: 'checking' } },
    ]) {
      calls.length = 0
      answer = { ...interrupted, ...conflict }
      await open()
      await dialog.getByText(/Mission details changed/).waitFor()
      assert.equal(await dialog.locator('.develop-pr,.develop-diff,.develop-recheck').count(), 0)
      assert.equal(await dialog.getByText(saved).count(), 0)
      await close()
      assert.deepEqual(calls, [lookup])
    }
    calls.length = 0
    answer = { ...watching, stage: 'stopped', reason: 'interrupted' }
    await open()
    await dialog.getByText('The mission was interrupted.', { exact: true }).waitFor()
    await assertChecks(dialog, 'stopped')
    assert.equal(await retry.count(), 0)
    await close()
    assert.deepEqual(calls, [lookup])

    await watch()
    stopped = { ...watching, stage: 'stopped', reason: 'cancelled' }
    await stop.click()
    await dialog.getByText('Mission cancelled.', { exact: true }).waitFor()
    await assertChecks(dialog, 'stopped')
    assert.equal(await retry.count(), 0)
    assert.equal(await dialog.getByText(saved).count(), 0)
    await close()
    assert.deepEqual(calls, [lookup, cancel])
    stopped = undefined
    console.log('PASS  only confirmed verification interruptions can retry a saved change on the new connection')

    // A replacement bridge can be busy without knowing which mission is
    // running. Do not lose the old scope or send Stop a second time.
    for (const candidate of [restored, { ...restored, restoredFrom: '5'.repeat(32) }]) {
      await watch()
      await stop.click()
      await expectPaused(unconfirmed, [lookup, cancel])
      const progress = dialog.locator('#develop > [role=status]')
      const counters = await progress.innerText()
      await dialog.locator('.develop-scope summary').click()
      answer = 'busy'
      await check.click()
      await check.and(page.locator(':enabled')).waitFor()
      await expectPaused(unconfirmed, [lookup, cancel, lookup])
      assert.equal(await progress.innerText(), counters)
      assert.equal(await dialog.locator('.develop-scope[open] .develop-goal').textContent(), goal)
      assert.equal(await dialog.locator('.develop-pr,.develop-diff,.develop-recheck').count(), 0)
      assert.equal(await stop.count(), 0)
      answer = candidate
      await check.click()
      if (candidate === restored) {
        await dialog.getByText(/Recovered from a previous connection/).waitFor()
        await assertChecks(dialog, 'ready')
        assert.equal(await dialog.locator('.develop-pr [role=region]').textContent(), restored.pr)
      } else {
        await dialog.getByText(/Mission details changed/).waitFor()
        assert.equal(await dialog.locator('.develop-pr,.develop-diff,.develop-actions').count(), 0)
      }
      assert.deepEqual(calls, [lookup, cancel, lookup, lookup])
      await close()
    }

    // A transient outage may end while the original worker is still running.
    // Keep the old Stop unavailable until the explicit lookup confirms that ID.
    await watch()
    await stop.click()
    await expectPaused(unconfirmed, [lookup, cancel])
    await check.click()
    await stop.waitFor()
    await page.clock.fastForward(2500)
    await dialog.getByText(/Task updates unavailable/).waitFor()
    assert.deepEqual(calls, [lookup, cancel, lookup, poll])
    await close()

    await watch()
    await stop.click()
    await expectPaused(unconfirmed, [lookup, cancel])
    answer = null
    const [offline] = await Promise.all([
      page.waitForResponse(res => res.url() === base + '/api' && res.request().postDataJSON().op === 'developInfo'),
      check.click(),
    ])
    await offline.finished()
    await check.and(page.locator(':enabled')).waitFor()
    await assertChecks(dialog, 'paused')
    assert.equal(await button('Start mission').count(), 0)
    await page.clock.fastForward(60000)
    assert.deepEqual(calls, [lookup, cancel, lookup])
    answer = failed
    await check.click()
    await button('Retry verification').waitFor()
    await assertChecks(dialog, 'stopped')
    assert.equal(await dialog.locator('.develop-pr,.develop-diff').count(), 0)
    assert.deepEqual(calls, [lookup, cancel, lookup, lookup], 'a lost stop must not be replayed')
    assert.equal(await draft.inputValue(), typed)
    assert.deepEqual(changes, [])
    await close()
    console.log('PASS  disconnected panels pause reads, revalidate the watched change and never replay a lost stop')
  } finally {
    await page.unroute(base + '/api', handler)
    await page.clock.resume()
  }
}
