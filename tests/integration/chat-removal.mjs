import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { withChat } from '../composer.mjs'

export async function savedRun(root, chat, input, expected, review, proof) {
  assert.equal(await root('chat', { id: chat, input, localOnly: true }), expected)
  const rows = await root('messages', { id: chat })
  const action = JSON.parse(rows.findLast(row => row.role === 'action').content)
  assert.equal(action.tool, 'run_tool')
  assert.equal(action.path, review.id)
  assert.equal(action.proof, proof)
  assert.equal(action.receipt, createHash('sha256').update(review.generation).digest('hex'))
  assert.ok(!JSON.stringify(rows).includes(review.generation))
  return action.receipt
}

export async function removeFromChat(url, credentials, root, chat, old, current, expected) {
  await withChat(url, credentials, async page => {
    await page.waitForSelector('#rail')
    const requests = []
    const dialogs = []
    let approve = false
    page.on('request', request => {
      if (!request.url().endsWith('/api')) return
      const data = request.postDataJSON()
      if (['reviewToolRemoval', 'reviewRunRemoval', 'deleteTool'].includes(data.op)) requests.push(data)
    })
    page.on('dialog', async dialog => {
      dialogs.push(dialog.message())
      if (approve) await dialog.accept()
      else await dialog.dismiss()
    })
    await page.setViewportSize({ width: 320, height: 640 })
    await page.goto(new URL('/#/chats/' + chat, url).href)
    const buttons = page.locator('.saved-run [data-act=deleteSavedTool]')
    await buttons.nth(1).waitFor()
    assert.equal(await buttons.count(), 2)
    const rendered = await page.locator('#feed').innerHTML()
    for (const token of [old, current, expected.generation, expected.reports]) assert.ok(!rendered.includes(token))
    const input = page.locator('#compose textarea')
    await input.fill('My unsent question')
    async function enter(button) {
      const element = await button.elementHandle()
      await button.press('Enter')
      await page.waitForFunction(el => !el.hasAttribute('aria-busy'), element)
    }
    const review = receipt => ({ op: 'reviewRunRemoval', id: expected.id, receipt })
    await enter(buttons.first())
    assert.deepEqual(requests, [review(old)])
    assert.equal(dialogs.length, 0)
    await enter(buttons.last())
    assert.deepEqual(requests, [review(old), review(current)])
    assert.equal(dialogs.length, 1)
    assert.ok(dialogs[0].includes(expected.id))
    assert.ok(dialogs[0].includes('· 1'))
    assert.doesNotMatch(dialogs[0], /[a-f0-9]{32}/)
    assert.ok((await root('state')).custom.includes(expected.id))
    assert.ok(await buttons.last().evaluate(b => {
      const item = b.closest('.saved-run')
      return item.scrollWidth <= item.clientWidth + 1
    }))
    approve = true
    await buttons.last().click()
    await buttons.last().waitFor({ state: 'detached' })
    assert.deepEqual(requests, [review(old), review(current), review(current),
      { op: 'deleteTool', ...expected, decision: 'delete' }])
    assert.deepEqual(dialogs, [dialogs[0], dialogs[0]])
    assert.equal(await input.inputValue(), 'My unsent question')
    assert.equal(await page.locator('.saved-run').count(), 2)
    assert.equal(await page.locator('.saved-run button').count(), 0)
    assert.ok((await page.locator('#feed').innerText()).includes('300 minutes'))
    const state = await root('state')
    assert.ok(!state.custom.includes(expected.id))
    assert.equal(state.jobs.find(job => job.id === expected.reports).revoked, true)
    console.log('PASS  mobile chat removal pins the actual installation, keeps the draft and revokes its report')
  })
}
