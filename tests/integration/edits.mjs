import assert from 'node:assert/strict'
import { writeFileSync, unlinkSync } from 'node:fs'

// Two authenticated sessions edit the same paused job. Check the actual
// report and snapshot as well as the saved definition and runner digest.
export async function testConcurrentEdit(root, second) {
  assert.match(process.env.RATCHET_WORK, /\/build\/test_[0-9a-f]{16}\/workspace$/)
  const id = 'weekly-review'
  const first = { id, title: 'Review', script: 'fn run() { hex::post("Old report"); }', cron: '10 9 * * *', offset: '0' }
  const task = async api => (await api('state')).jobs.find(j => j.id === id)
  const report = async () => {
    assert.deepEqual(await root('runJob', { id, receipt: 'status' }), { id, ok: true })
    const last = (await root('state')).history.at(-1)
    assert.equal(last.id, id)
    return last.result
  }
  await root('createJob', first)
  try {
    const base = await task(second)
    await root('pauseJob', { id })
    await root('editJob', { ...first, base, script: 'fn run() { hex::changes("."); }' })
    const current = await task(root)
    assert.equal(current.next, 0)
    assert.notEqual(current.executable, base.executable)
    assert.match(await report(), /Initial scan/)
    await assert.rejects(second('editJob', { ...first, base, title: 'Monday review' }), /Task changed/)
    assert.deepEqual(await task(root), current)
    const marker = process.env.RATCHET_WORK + '/schedule-check.txt'
    writeFileSync(marker, 'new entry', { flag: 'wx' })
    try {
      assert.match(await report(), /Added · schedule-check\.txt/)
      await second('editJob', { ...current, base: current, title: 'Monday review' })
      assert.deepEqual(await task(root), { ...current, title: 'Monday review' })
      assert.equal(await report(), 'No changes.')
    } finally {
      unlinkSync(marker)
    }
  } finally {
    await root('unschedule', { id })
  }
  console.log('PASS  two sessions preserve the newer program, pause, digest and scan history')
}

// A browser may normalize CRLF to LF. Saving the title must not be a
// source replacement, even after a concurrent schedule change.
export async function testEditorRecovery(url, credentials, root) {
  const { withChat } = await import('../composer.mjs')
  const { proofTimeout } = await import('../custom.mjs')
  const id = 'windows-report'
  const script = '\r\nfn run() {\r\n    hex::post("Report ready");\r\n}'
  const saved = async () => (await root('state')).jobs.find(j => j.id === id)
  await root('createJob', { id, title: 'Review', cron: '0 9 * * *', offset: '0', script })
  try {
    await root('pauseJob', { id })
    const before = await saved()
    assert.equal(before.script, script)
    await withChat(url, credentials, async (page, click) => {
      if (!await page.isVisible('#rail .agent-nav[open]')) await click('#rail .agent-nav summary')
      await click('#rail [data-id=clock]')
      await page.setViewportSize({ width: 375, height: 720 })
      await click('[data-job="windows-report"] [data-act=editJob]')
      await page.fill('#jobPlan [name=title]', 'Updated review')
      const updated = { ...before, cron: '5 14 * * 1-5' }
      await root('editJob', { ...updated, base: before })
      await click('#jobPlan .primary')
      await page.waitForSelector('.schedule-review')
      assert.equal(await page.locator('.schedule-review input').count(), 0)
      await click('.schedule-review .primary')
      assert.equal(await page.inputValue('#jobPlan [name=title]'), 'Updated review')
      assert.equal(await page.inputValue('#jobPlan [name=cron]'), updated.cron)
      assert.deepEqual(await saved(), updated)
      await click('#jobPlan [data-act=verifyJob]')
      await page.waitForSelector('#jobSummary .proof', { timeout: proofTimeout })
      await click('#jobPlan .primary')
      await page.waitForSelector('#jobPlan', { state: 'hidden', timeout: proofTimeout })
      assert.deepEqual(await saved(), { ...updated, title: 'Updated review' })
    })
  } finally {
    await root('unschedule', { id })
  }
  console.log('PASS  mobile conflict recovery preserves CRLF, pause and the verified executable through save')
}
