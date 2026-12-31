import assert from 'node:assert/strict'
import { withChat } from '../composer.mjs'

// A real saved script with a valid proof can fail after a permission change.
// Its previous report must not determine the notification for this run.
export async function testManualRun(url, credentials, root, cfg) {
  const id = 'manual-list'
  const job = {
    id, title: 'Inventory', cron: '0 12 * * *', offset: '0',
    script: 'fn run() { hex::list("."); hex::post("Scan complete"); }',
  }
  await root('config', cfg)
  await root('createJob', job)
  try {
    await root('pauseJob', { id })
    const saved = async () => (await root('state')).jobs.find(j => j.id === id)
    const original = await saved()
    assert.equal(original.next, 0)
    assert.match(original.executable, /^[0-9a-f]{64}$/)
    assert.deepEqual(await root('runJob', { id, receipt: 'status' }), { id, ok: true })
    await withChat(url, credentials, async (page, click) => {
      if (!await page.isVisible('#rail .agent-nav[open]')) await click('#rail .agent-nav summary')
      await click('#rail [data-id=clock]')
      for (const [width, ok] of [[375, false], [1280, true]]) {
        await root('config', ok ? cfg : { ...cfg, tools: 'read' })
        await page.setViewportSize({ width, height: 720 })
        const guard = (await root('state')).runGuards[id]
        assert.match(guard, /^[0-9a-f]{32}$/)
        const response = page.waitForResponse(r => r.url().endsWith('/api') && r.request().postDataJSON().op === 'runJob')
        await click('[data-job="manual-list"] [data-act=runJob]')
        const payload = await response
        assert.equal(payload.request().postDataJSON().guard, guard)
        assert.deepEqual((await payload.json()).data, { id, ok })
        assert.notEqual((await root('state')).runGuards[id], guard)
        const status = ok ? 'Report ready' : 'Task failed with an error'
        await page.waitForFunction(text => document.querySelector('#toast').textContent === text, status)
        const last = (await root('state')).history.at(-1)
        assert.equal(last.id, id)
        assert.equal(last.ok, ok)
        if (ok) assert.match(last.result, /Scan complete$/)
        else {
          assert.match(last.result, /Tool list is disabled/)
          assert.doesNotMatch(last.result, /Scan complete/)
        }
        assert.deepEqual(await saved(), original)
        const row = (await root('messages', { id: 'job-' + id })).at(-1)
        assert.equal(row.role, ok ? 'assistant' : 'error')
        assert.equal(row.content, last.result)
      }
      // An edit in a second session must invalidate the visible action.
      const card = page.locator('[data-job="manual-list"]')
      const previous = await card.getAttribute('data-run-guard')
      assert.equal(previous, (await root('state')).runGuards[id])
      const count = (await root('state')).history.length
      await root('editJob', { ...job, title: 'Revised inventory', base: original })
      const current = (await root('state')).runGuards[id]
      assert.notEqual(current, previous)
      await card.locator('[data-act=runJob]').press('Enter')
      await page.getByText('Task changed or already ran. No new run started.', { exact: true }).waitFor()
      await card.getByText('Revised inventory', { exact: true }).waitFor()
      assert.equal(await card.getAttribute('data-run-guard'), current)
      assert.equal((await root('state')).history.length, count)
      assert.equal((await root('state')).runGuards[id], current)
    })
  } finally {
    await root('config', cfg)
    await root('unschedule', { id })
  }
  console.log('PASS  real manual task receipts and reports after revoking and restoring a permission')
}
