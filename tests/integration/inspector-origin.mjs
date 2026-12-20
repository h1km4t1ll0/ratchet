import { checkDurationFile } from '../browser/duration-file.mjs'
import assert from 'node:assert/strict'
import { withChat } from '../composer.mjs'
import { proofTimeout } from '../custom.mjs'
import { removeTool, reviewRemoval } from './remove-tool.mjs'

// A proof identifies an executable. A separately reviewed installation of the
// very same executable must not inherit an open inspector's private input.
export async function testInspectorOrigin(url, credentials, root, other, operator, cfg) {
  const name = 'hours_to_minutes'
  const chat = 'inspector-origin'
  const before = await root('state')
  const usage = (await root('stats')).usage.count
  assert.ok(!before.custom.includes(name))
  const install = async () => {
    const id = 'inspector-source'
    assert.equal(await root('chat', { id, input: 'Convert 7 hours to minutes' }), '420 minutes')
    const messages = await root('messages', { id })
    const plan = JSON.parse(messages.findLast(m => m.role === 'plan').content)
    assert.equal(plan.title, name)
    await root('decidePlan', { id, token: plan.token, decision: 'save' })
    return plan.proof
  }
  const run = async () => {
    assert.equal(await root('chat', { id: chat, input: 'Convert 3 hours to minutes' }), '180 minutes')
    const messages = await root('messages', { id: chat })
    return JSON.parse(messages.findLast(m => m.role === 'action').content).receipt
  }
  try {
    await root('config', { ...cfg, provider: 'offline' })
    const proof = await install()
    const original = await reviewRemoval(root, name)
    const receipt = await run()
    const source = { id: name, view: 'inspector', receipt }
    const profile = await root('toolSource', source)
    assert.equal(profile.receipt, receipt)
    assert.equal(profile.calendar.receipt, receipt)
    const trial = { ...source, input: '8', script: profile.script }
    await assert.rejects(other('previewTool', trial))
    await assert.rejects(operator('previewTool', trial), /permissions/)
    const preview = { id: name, proof, input: '8', sourceKind: 'input', receipt, minutes: '60' }
    const review = fields => root('previewInspectorReport', { ...preview, ...fields })
    for (const bad of [undefined, '', null, [], 0, proof, original.generation]) {
      await assert.rejects(review({ receipt: bad }))
    }
    await assert.rejects(review({ sourceKind: 'question', input: 'Convert 8 hours to minutes' }))
    const pending = await review()
    assert.equal(pending.result, '480')
    await withChat(url, credentials, async page => {
      await page.setViewportSize({ width: 320, height: 680 })
      await page.goto(new URL(url).origin + '/#/chats/' + chat)
      const open = page.locator('.saved-run [data-act=inspectTool]')
      const box = page.locator('dialog[open] .code-check')
      const input = box.locator('[name=input]')
      const calls = []
      page.on('request', req => {
        if (!req.url().endsWith('/api')) return
        const data = req.postDataJSON()
        if (['toolSource', 'verifyTool', 'previewTool', 'previewInspectorReport'].includes(data.op)) {
          calls.push([data.op, data.receipt])
        }
      })
      const wait = { timeout: proofTimeout }
      await open.press('Enter')
      await box.waitFor(wait)
      assert.ok(await input.evaluate(field => field === document.activeElement))
      assert.equal(await box.locator('.duration-rule').innerText(), '1 hour = 60 minutes')
      assert.equal(await input.getAttribute('inputmode'), 'numeric')
      assert.equal(await box.locator('#codeSource').inputValue(), profile.script)
      assert.equal(await box.locator('#codeSource').isEditable(), false)
      assert.ok(!(await box.innerHTML()).includes(receipt))
      await checkDurationFile(page, receipt, '8', '480')
      await input.fill('6')
      await box.locator('[data-act=testJob]').press('Enter')
      await box.locator('.dry-run:visible').waitFor(wait)
      assert.equal(await box.locator('.dry-run .report-quantity .pre').innerText(), '360')
      assert.equal(await box.locator('.dry-run').innerText(), '360 minutes')
      assert.ok(await box.locator('.dry-run').evaluate(output => output === document.activeElement))
      await page.keyboard.press('Tab')
      assert.ok(await box.locator('#jobSummary summary').evaluate(node => node === document.activeElement))
      await page.keyboard.press('Tab')
      assert.ok(await box.locator('[data-act=scheduleTrial]').evaluate(node => node === document.activeElement))
      await box.locator('[data-act=captureToolCase]').press('Enter')
      await box.locator('[data-act=addToolCase]').press('Enter')
      await box.locator('.given').last().fill('9')
      await box.locator('.expected').last().fill('540')
      await input.fill('8')
      assert.deepEqual(calls, ['toolSource', 'verifyTool', 'previewTool', 'previewTool'].map(op => [op, receipt]))
      await removeTool(root, name)
      assert.equal(await install(), proof)
      assert.notEqual((await reviewRemoval(root, name)).generation, original.generation)
      const error = box.locator('.hex-error:not(:empty)')
      for (const action of ['testJob', 'runToolCases']) {
        const response = page.waitForResponse(r => r.url().endsWith('/api') &&
          r.request().postDataJSON().op === 'previewTool', wait)
        await box.locator('[data-act=' + action + ']').press('Enter')
        assert.match((await (await response).json()).error, /executable changed/i)
        await error.waitFor(wait)
        assert.match(await error.innerText(), /executable changed/i)
        assert.equal(await input.inputValue(), '8')
        assert.equal(await box.locator('.dry-run:visible, .matched, [data-act=scheduleTrial]').count(), 0)
      }
      await page.keyboard.press('Escape')
      await box.waitFor({ state: 'detached' })
      await open.press('Enter')
      await page.getByText('The executable changed. Reopen this tool.', { exact: true }).waitFor(wait)
      assert.equal(await box.count(), 0)
      assert.deepEqual(calls.slice(4), ['previewTool', 'previewTool', 'toolSource'].map(op => [op, receipt]))
    })
    await assert.rejects(root('enableLocalReport', { decision: 'enable', token: pending.token }))
    await assert.rejects(review(), /tool changed/i)
    await assert.rejects(review({ sourceKind: 'file', input: 'Missing.txt' }), /tool changed/i)
    await assert.rejects(root('verifyTool', trial), /executable changed/i)
    const fresh = await run()
    assert.notEqual(fresh, receipt)
    const next = await review({ receipt: fresh })
    assert.equal(next.result, '480')
    await root('discardLocalReport', { token: next.token })
    assert.equal((await root('previewTool', { ...trial, receipt: fresh })).output, '480')
    assert.deepEqual((await root('state')).jobs, before.jobs)
    assert.equal((await root('stats')).usage.count, usage)
    console.log('PASS  reinstallation invalidates open trials, example batches and reviews even on the same executable')
  } finally {
    if ((await root('state')).custom.includes(name)) await removeTool(root, name)
    await root('config', cfg)
  }
}
