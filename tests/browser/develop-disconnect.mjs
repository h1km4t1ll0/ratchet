import assert from 'node:assert/strict'
import { base } from './fixture.mjs'

// Host reconnection changes the run available for controls. A saved result
// must still belong to exactly the mission the user was watching.
export async function checkDisconnect(page, { id, info, changes, draft, open, close, ready, dialog }) {
  const typed = await draft.inputValue()
  const old = '1'.repeat(32), fresh = '2'.repeat(32)
  const restored = { ...ready(fresh), restored: true, restoredFrom: old }
  const { files, goal, task } = restored
  const watching = { run: old, base: info.base, goal, files, task, stage: 'verifying', checkStage: 'proof' }
  const failed = { ...watching, run: fresh, stage: 'stopped', reason: 'proof', canRecheck: true,
    restored: true, restoredFrom: old }
  const lookup = { op: 'developInfo', id }
  const poll = { op: 'developStatus', id, run: old }
  const cancel = { op: 'developStop', id, run: old }
  const calls = []
  let answer, refusal
  const handler = async route => {
    const req = route.request().postDataJSON()
    if (!req.op.startsWith('develop')) return route.fallback()
    calls.push(req)
    if (req.op === 'developInfo' && answer)
      return route.fulfill({ json: { data: { ...info, base: answer.base, current: answer } } })
    if (req.op === 'developStatus' && refusal)
      return route.fulfill({ json: { error: 'Development request expired.' } })
    return route.fulfill({ status: 503, json: {} })
  }
  const button = name => dialog.getByRole('button', { name, exact: true })
  const check = button('Check status')
  const stop = button('Stop')
  const paused = 'Live updates paused. Check the connection to resume.'
  const unconfirmed = 'Stop unconfirmed. Check the mission status before trying again.'
  const expectPaused = async (label, expected) => {
    await dialog.getByText(label, { exact: true }).waitFor({ timeout: 2000 })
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
      { ...restored, restoredFrom: '3'.repeat(32) },
      { ...restored, run: old },
      { ...restored, goal: 'Replacement' },
      { ...restored, base: 'e'.repeat(40) },
      { ...restored, files: [info.files[1]] },
      { ...failed, goal: 'Replacement' },
    ]) {
      refusal = candidate !== restored
      await watch()
      await page.clock.fastForward(2500)
      await dialog.getByText(/Task updates unavailable/).waitFor()
      assert.equal(await check.count(), 0)
      assert.deepEqual(calls, [lookup, poll])
      await page.clock.fastForward(2500)
      await expectPaused(paused, [lookup, poll, poll])
      answer = candidate
      await check.click()
      if (candidate === restored) {
        await dialog.getByText(/Recovered from a previous connection/).waitFor()
        await dialog.getByText('Rattle checks passed', { exact: true }).first().waitFor()
        assert.equal(await dialog.locator('.develop-pr [role=region]').textContent(), restored.pr)
        assert.equal(await dialog.locator('.develop-diff pre').textContent(), restored.diff)
      } else {
        await dialog.getByText(/Mission details changed/).waitFor()
        assert.equal(await dialog.locator('.develop-pr,.develop-diff,.develop-recheck,.develop-actions').count(), 0)
        assert.doesNotMatch(await dialog.innerText(), /Rattle checks passed|Replacement|Retry verification/)
      }
      await page.clock.fastForward(60000)
      assert.deepEqual(calls, [lookup, poll, poll, lookup])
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
    assert.equal(await button('Start mission').count(), 0)
    await page.clock.fastForward(60000)
    assert.deepEqual(calls, [lookup, cancel, lookup])
    answer = failed
    await check.click()
    await button('Retry verification').waitFor()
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
