import { savedRun, removeFromChat } from './chat-removal.mjs'
import assert from 'node:assert/strict'
import { withChat } from '../composer.mjs'
import { reviewRemoval } from './remove-tool.mjs'

// A second administrator acts while the library confirmation is still open.
// No reload, extra approval or knowledge of report inputs by the browser.
export async function testToolRemoval(url, credentials, root, other, operator, cfg) {
  const id = 'hours_to_minutes'
  const chat = 'removal-review'
  const usage = (await root('stats')).usage.count
  assert.ok(!(await root('state')).custom.includes(id))
  const jobs = []
  const install = async () => {
    assert.equal(await root('chat', { id: chat, input: 'Convert 2 hours to minutes' }), '120 minutes')
    const messages = await root('messages', { id: chat })
    const plan = JSON.parse(messages.findLast(m => m.role === 'plan').content)
    assert.equal(plan.title, id)
    await root('decidePlan', { id: chat, token: plan.token, decision: 'save' })
    return plan.proof
  }
  const impact = () => reviewRemoval(root, id)
  const remove = (review, client = root) => client('deleteTool', { decision: 'delete', ...review })
  await root('config', { ...cfg, provider: 'offline' })
  try {
    const proof = await install()
    const first = await impact()
    assert.equal(first.reports, '')
    const old = await savedRun(root, chat, 'Convert 4 hours to minutes', '240 minutes', first, proof)
    const fromRun = (client, receipt) => client('reviewRunRemoval', { id, receipt })
    assert.deepEqual(await fromRun(root, old), first)
    for (const marker of [undefined, '', null, 0, proof, first.generation, 'f'.repeat(64)]) {
      await assert.rejects(fromRun(root, marker))
    }
    await assert.rejects(fromRun(operator, old), /Insufficient/)
    await assert.rejects(fromRun(other, old))
    await assert.rejects(operator('reviewToolRemoval', { id }), /Insufficient/)
    await assert.rejects(remove(first, operator), /Insufficient/)
    await assert.rejects(remove(first, other))
    await assert.rejects(root('deleteTool', { id }))
    await assert.rejects(root('deleteTool', first))
    for (const change of [{ decision: 'cancel' }, { id: undefined }, { reports: undefined },
      { generation: '' }, { reports: 0 }, { generation: '0'.repeat(32) }]) {
      await assert.rejects(remove({ ...first, ...change }))
    }
    const preview = async () => root('previewLocalReport', {
      id, proof, sourceKind: 'question', input: 'Convert 17 hours to minutes', minutes: '360',
    })
    const activate = async review => {
      const job = await root('enableLocalReport', { token: review.token, decision: 'enable' })
      jobs.push(job)
      return job
    }
    const review = await preview()
    assert.equal(review.result, '1020 minutes')
    assert.deepEqual(await impact(), first)
    await withChat(url, credentials, async (page, click) => {
      await page.waitForSelector('#rail')
      const agent = page.locator('#rail .agent-nav')
      if (!(await agent.evaluate(element => element.open))) await agent.locator('summary').click()
      await click('#rail [data-id=tool]')
      const button = page.locator('[data-act=deleteTool][data-id="' + id + '"]')
      await button.waitFor()
      await page.setViewportSize({ width: 320, height: 640 })
      const writes = []
      page.on('request', request => {
        if (request.url().endsWith('/api') && request.postDataJSON().op === 'deleteTool') {
          writes.push(request.postDataJSON())
        }
      })
      const question = async (count, action) => {
        const opening = page.waitForEvent('dialog')
        const pressed = button.press('Enter')
        const dialog = await opening
        try {
          assert.equal(dialog.type(), 'confirm')
          assert.ok(dialog.message().includes(id))
          assert.ok(dialog.message().includes('· ' + count))
          assert.doesNotMatch(dialog.message(), /Convert 17|1020|[a-f0-9]{32}/)
          await action(dialog)
        } finally {
          await dialog.dismiss().catch(() => {})
          await pressed
        }
      }
      await question(0, d => d.dismiss())
      assert.equal(writes.length, 0)
      await question(0, async dialog => {
        await activate(review)
        await dialog.accept()
      })
      await page.locator('#toast').getByText('The tool or its reports changed.', { exact: false }).waitFor()
      assert.equal(writes.length, 1)
      assert.equal(writes[0].generation, first.generation)
      const second = await impact()
      assert.equal(second.reports, jobs[0])
      assert.ok((await root('state')).jobs.find(j => j.id === jobs[0]).next > 0)
      await root('pauseJob', { id: jobs[0] })
      assert.deepEqual(await impact(), second)
      await question(1, d => d.dismiss())
      const extra = await activate(await preview())
      assert.equal((await impact()).reports, [...jobs].sort().join(','))
      await assert.rejects(remove(second))
      await root('unschedule', { id: jobs.shift() })
      const third = await impact()
      assert.equal(third.reports, extra)
      await assert.rejects(remove(second))
      assert.deepEqual(await impact(), third)
      await page.setViewportSize({ width: 1280, height: 800 })
      await question(1, d => d.accept())
      await button.waitFor({ state: 'detached' })
      assert.equal(writes.length, 2)
      assert.equal(writes[1].reports, extra)
      const state = await root('state')
      assert.ok(!state.custom.includes(id))
      assert.equal(state.jobs.find(j => j.id === extra).revoked, true)
    })
    assert.equal(await install(), proof)
    const replacement = await impact()
    assert.notEqual(replacement.generation, first.generation)
    assert.equal(replacement.reports, '')
    await assert.rejects(remove(first))
    assert.deepEqual(await impact(), replacement)
    await assert.rejects(fromRun(root, old), /changed/)
    const current = await savedRun(root, chat, 'Convert 5 hours to minutes', '300 minutes', replacement, proof)
    assert.notEqual(current, old)
    const linked = await activate(await preview())
    const finalReview = await impact()
    assert.equal(finalReview.reports, linked)
    assert.deepEqual(await fromRun(root, current), finalReview)
    await removeFromChat(url, credentials, root, chat, old, current, finalReview)
    await assert.rejects(fromRun(root, current), /changed/)
    await assert.rejects(remove(finalReview))
    await assert.rejects(remove(replacement))
    assert.equal((await root('stats')).usage.count, usage)
    console.log('PASS  stale tool removal, report substitution, pauses, explicit review and identical reinstall')
  } finally {
    for (const job of jobs) await root('unschedule', { id: job })
    if ((await root('state')).custom.includes(id)) await remove(await impact())
    await root('config', cfg)
  }
}
