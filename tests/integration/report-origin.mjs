import assert from 'node:assert/strict'
import { writeFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { withChat } from '../composer.mjs'
import { proofTimeout } from '../custom.mjs'
import { removeTool, reviewRemoval } from './remove-tool.mjs'

// A chat and a separate administrator session see the same program, but a
// removal between opening and submitting the form ends the old authority.
export async function testReportOrigin(url, credentials, root, other, operator, cfg) {
  const name = 'hours_to_minutes'
  const chat = 'report-origin'
  const file = 'ShiftHours.txt'
  const path = join(process.env.RATCHET_WORK, file)
  const before = await root('state')
  const usage = (await root('stats')).usage.count
  assert.ok(!before.custom.includes(name))
  const offline = { ...cfg, provider: 'offline' }
  const install = async () => {
    const id = 'origin-source'
    assert.equal(await root('chat', { id, input: 'Convert 7 hours to minutes' }), '420 minutes')
    const messages = await root('messages', { id })
    const plan = JSON.parse(messages.findLast(m => m.role === 'plan').content)
    assert.equal(plan.title, name)
    await root('decidePlan', { id, token: plan.token, decision: 'save' })
    return plan.proof
  }
  const run = async expected => {
    const input = 'Convert the hours in ' + file + ' to minutes'
    assert.equal(await root('chat', { id: chat, input }), expected)
    const messages = await root('messages', { id: chat })
    const { receipt } = JSON.parse(messages.findLast(m => m.role === 'action').content)
    assert.match(receipt, /^[0-9a-f]{64}$/)
    return receipt
  }
  const confirm = token => root('enableLocalReport', { decision: 'enable', token })
  await writeFile(path, '3\r\n', { flag: 'wx' })
  try {
    await root('config', offline)
    const proof = await install()
    const original = await reviewRemoval(root, name)
    const receipt = await run('180 minutes')
    const request = { id: name, proof, sourceKind: 'file', input: file, minutes: '60', receipt }
    const preview = (fields = {}, client = root) => client('previewRunReport', { ...request, ...fields })
    for (const value of [undefined, '', null, [], 0, proof, original.generation, 'f'.repeat(64)]) {
      await assert.rejects(preview({ receipt: value }))
    }
    await assert.rejects(preview({ sourceKind: 'input', input: '42' }))
    await assert.rejects(preview({}, operator), /permissions/)
    await assert.rejects(preview({}, other))
    await assert.rejects(root('previewLocalReport', request))
    const pending = await preview()
    assert.equal(pending.result, '180')
    assert.doesNotMatch(JSON.stringify(pending), new RegExp(receipt + '|' + original.generation))
    await withChat(url, credentials, async page => {
      await page.setViewportSize({ width: 320, height: 680 })
      await page.goto(new URL(url).origin + '/#/chats/' + chat)
      await page.locator('.saved-run [data-act=scheduleAnswer]').press('Enter')
      const dialog = page.locator('dialog[open] .local-report')
      assert.equal(await dialog.locator('[name=file]').inputValue(), file)
      assert.ok(!(await dialog.innerHTML()).includes(receipt))
      await removeTool(root, name)
      assert.equal(await install(), proof)
      assert.notEqual((await reviewRemoval(root, name)).generation, original.generation)
      await writeFile(path, '4\n')
      const attempts = []
      page.on('request', req => {
        if (!req.url().endsWith('/api')) return
        const data = req.postDataJSON()
        if (['previewRunReport', 'previewLocalReport', 'enableLocalReport'].includes(data.op)) attempts.push(data)
      })
      await dialog.locator('.report-preview').press('Enter')
      await dialog.locator('.hex-error:not(:empty)').waitFor({ timeout: proofTimeout })
      assert.match(await dialog.locator('.hex-error').innerText(), /tool changed/i)
      assert.equal(await dialog.locator('.report-review').textContent(), '')
      assert.equal(await dialog.locator('.report-enable').isVisible(), false)
      assert.deepEqual(attempts.map(req => [req.op, req.receipt]), [['previewRunReport', receipt]])
      await dialog.locator('.report-back').press('Enter')
      await dialog.waitFor({ state: 'detached' })
    })
    await assert.rejects(confirm(pending.token))
    await root('config', { ...offline, tools: 'list' })
    // Reject a stale identity before checking file permission or reading input.
    await assert.rejects(preview(), /tool changed/i)
    await root('config', offline)
    const fresh = await run('240 minutes')
    assert.notEqual(fresh, receipt)
    const next = await preview({ receipt: fresh })
    assert.equal(next.result, '240')
    await root('config', { ...offline, tools: 'list' })
    await assert.rejects(confirm(next.token), /disabled/)
    await root('discardLocalReport', { token: next.token })
    await root('config', offline)
    await assert.rejects(confirm(next.token))
    assert.deepEqual((await root('state')).jobs, before.jobs)
    assert.equal((await root('stats')).usage.count, usage)
    console.log('PASS  stale chat interval blocked across reinstall, cancelled preview and revoked file permission')
  } finally {
    if ((await root('state')).custom.includes(name)) await removeTool(root, name)
    await root('config', cfg)
    await unlink(path)
  }
}
