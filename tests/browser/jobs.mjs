import assert from 'node:assert/strict'
import { base, draft } from './fixture.mjs'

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
      requests.push([req.id, req.receipt])
      await route.fulfill({ json: { data } })
    }
    await page.route(base + '/api', handler)
    try {
      await click('.live-job [data-act=runJob]')
      await page.waitForFunction(label => document.querySelector('#toast').textContent === label, message)
      assert.equal(await page.textContent('#toast'), message)
      assert.deepEqual(requests, [[id, 'status']])
      await page.waitForSelector('.live-job [data-act=resumeJob]')
    } finally {
      await page.unroute(base + '/api', handler)
    }
  }
  console.log('PASS  manual job receipts, missing history and unconfirmed results on mobile and desktop')
}
