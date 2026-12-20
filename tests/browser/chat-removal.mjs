import assert from 'node:assert/strict'
import { base, state, proof, checkpoint } from './fixture.mjs'

export async function checkChatRemoval(page) {
  const name = 'minutes_to_seconds'
  const chat = 'run-history'
  const receipt = '9'.repeat(64)
  const model = { ...state, busy: false, sessions: [{ id: chat, title: 'Packing' }], custom: [name] }
  const action = { tool: 'run_tool', path: name, proof }
  const example = (marker, local = true) => [
    { role: 'user', local, content: 'Convert 3 minutes to seconds' },
    { role: 'action', content: JSON.stringify({ ...action, receipt: marker }) },
    { role: 'observation', content: '180' },
    { role: 'assistant', content: '180 seconds' },
  ]
  const rows = [undefined, 'not a marker', [receipt], receipt].flatMap(marker => example(marker))
  rows.push(...example(receipt, false))
  let release, wake
  const ready = new Promise(resolve => { wake = resolve })
  const requests = [], dialogs = []
  const handler = async route => {
    const req = route.request().postDataJSON()
    const reply = data => route.fulfill({ json: { data } })
    if (req.op === 'state') return reply(model)
    if (req.op === 'messages') return reply(req.id === chat ? rows : [])
    if (['reviewToolRemoval', 'reviewRunRemoval', 'deleteTool'].includes(req.op)) {
      requests.push(req)
      if (req.op === 'reviewRunRemoval') await new Promise(resolve => { release = resolve; wake() })
      return reply({ id: name, reports: '', generation: 'c'.repeat(32) })
    }
    return route.fallback()
  }
  const dismiss = async dialog => { dialogs.push(dialog.message()); await dialog.dismiss() }
  await page.route(base + '/api', handler)
  page.on('dialog', dismiss)
  try {
    await checkpoint(page)
    await page.goto(base + '/#/chats/' + chat)
    await page.reload()
    const remove = page.locator('.saved-run [data-act=deleteSavedTool]')
    await remove.waitFor()
    assert.equal(await page.locator('.saved-run [data-act=inspectTool]').count(), 1)
    assert.equal(await remove.count(), 1)
    const schedule = page.locator('.saved-run [data-act=scheduleAnswer]')
    assert.equal(await schedule.count(), 1)
    assert.equal(await schedule.getAttribute('data-id'), '13')
    assert.equal(await page.locator('.saved-run').count(), 4)
    assert.equal(await remove.getAttribute('data-id'), '13')
    assert.ok(!(await page.locator('.saved-run').last().innerHTML()).includes(receipt))
    const button = await remove.elementHandle()
    await remove.press('Enter')
    await ready
    await remove.press('Enter')
    await page.goto(base + '/#/chats/another')
    await remove.waitFor({ state: 'detached' })
    release()
    await page.waitForFunction(el => !el.hasAttribute('aria-busy'), button)
    assert.deepEqual(requests, [{ op: 'reviewRunRemoval', id: name, receipt }])
    assert.deepEqual(dialogs, [])
    console.log('PASS  only a marked local run can request deletion, a different chat invalidates a delayed reply')
  } finally {
    release?.()
    page.off('dialog', dismiss)
    await page.unroute(base + '/api', handler)
  }
}
