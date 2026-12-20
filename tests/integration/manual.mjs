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
      await click('#rail [data-id=clock]')
      for (const [width, ok] of [[375, false], [1280, true]]) {
        await root('config', ok ? cfg : { ...cfg, tools: 'read' })
        await page.setViewportSize({ width, height: 720 })
        const response = page.waitForResponse(r => r.url().endsWith('/api') && r.request().postDataJSON().op === 'runJob')
        await click('[data-job="manual-list"] [data-act=runJob]')
        assert.deepEqual((await (await response).json()).data, { id, ok })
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
    })
  } finally {
    await root('config', cfg)
    await root('unschedule', { id })
  }
  console.log('PASS  real manual task receipts and reports after revoking and restoring a permission')
}
