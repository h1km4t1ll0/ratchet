import { base, state, proof, checkpoint } from './fixture.mjs'
import { openEmptyChat } from '../composer.mjs'
import assert from 'node:assert/strict'

// Hold the non-mutating classification response while editing the composer.
// A delayed answer cannot submit an earlier draft or open a schedule dialog.
export async function checkLocalDraft(page, click) {
  await page.setViewportSize({ width: 1280, height: 800 })
  await openEmptyChat(page, click)
  await page.waitForSelector('[data-act=limitExample]')
  const field = page.locator('#compose textarea')
  await page.setViewportSize({ width: 320, height: 680 })
  const example = page.locator('[data-act=limitExample]')
  await example.focus()
  await page.keyboard.press('Enter')
  assert.match(await field.inputValue(), /24 UTF-8 bytes/)
  await field.fill('Keep this question')
  await example.click()
  assert.equal(await field.inputValue(), 'Keep this question')
  const submitted = []
  const headers = []
  let resume
  const held = new Promise(resolve => { resume = resolve })
  const handler = async route => {
    const req = route.request().postDataJSON()
    if (req.op === 'chat') submitted.push(req)
    if (req.op !== 'localTask') return route.fallback()
    headers.push(req.input)
    await held
    return route.fulfill({ json: { data: true } })
  }
  await page.route('**/api', handler)
  try {
    const request = page.waitForRequest(r => r.url().endsWith('/api') && r.postDataJSON().op === 'localTask')
    const response = page.waitForResponse(r => r.url().endsWith('/api') && r.request().postDataJSON().op === 'localTask')
    await field.fill('Does this fit in 25 bytes: every day')
    await field.press('Enter')
    await request
    await field.press('Enter')
    await field.fill('New unsent question')
    resume()
    await response
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    assert.deepEqual(headers, ['Does this fit in 25 bytes:'])
    assert.deepEqual(submitted, [])
    assert.equal(await field.inputValue(), 'New unsent question')
  } finally {
    resume()
    await page.unroute('**/api', handler)
    await field.fill('')
  }
  console.log('PASS  offline example insertion, duplicate submit guard and stale header classification on mobile')
}

// Mixed local history must edit the selected question only, even when the
// capacity and quantity are identical or a nearby receipt is inconsistent.
export async function checkReuseDrafts(page) {
  const chat = 'local-drafts'
  const model = { ...state, busy: false, sessions: [{ id: chat, title: 'Packing' }],
    custom: ['packs_of_24', 'hours_to_minutes'] }
  const rows = []
  function saved(question, path, output, packing, file) {
    rows.push({ role: 'user', local: true, content: question })
    if (file) rows.push(
      { role: 'action', content: JSON.stringify({ tool: 'read', path: file, quantity: true }) },
      { role: 'observation', content: '2' },
    )
    rows.push(
      { role: 'action', content: JSON.stringify({ tool: 'run_tool', path, proof, packing }) },
      { role: 'observation', content: output },
      { role: 'assistant', content: output },
    )
  }
  saved('How many packs of 24 for 24 items?', 'packs_of_24', '1', { capacity: 24, items: 24 })
  saved('Convert 7 hours to minutes', 'hours_to_minutes', '420')
  saved('How many packs of 12 for 39 items?', 'packs_of_24', '2', { capacity: 24, items: 39 })
  saved('Convert the hours in Shift2.txt to minutes', 'hours_to_minutes', '120', undefined, 'Shift2.txt')
  const sent = []
  const handler = async route => {
    const req = route.request().postDataJSON()
    if (req.op === 'state') return route.fulfill({ json: { data: model } })
    if (req.op === 'messages' && req.id === chat) return route.fulfill({ json: { data: rows } })
    if (['localTask', 'chat', 'previewTool', 'decidePlan', 'previewLocalReport', 'previewRunReport', 'previewInspectorReport'].includes(req.op)) sent.push(req.op)
    return route.fallback()
  }
  const size = page.viewportSize()
  await page.route(base + '/api', handler)
  try {
    await checkpoint(page)
    await page.setViewportSize({ width: 320, height: 640 })
    await page.goto(base + '/#/chats/' + chat)
    await page.reload()
    const field = page.locator('#compose textarea')
    const reuse = page.locator('[data-act=reuseLocal]')
    await reuse.nth(3).waitFor()
    await field.fill('')
    await reuse.nth(2).press('Enter')
    assert.equal(await field.inputValue(), '')
    await reuse.first().press('Enter')
    assert.equal(await field.inputValue(), 'How many packs of 24 for  items?')
    await page.keyboard.insertText('25')
    await reuse.nth(1).press('Space')
    assert.equal(await field.inputValue(), 'How many packs of 24 for 25 items?')
    await field.fill('')
    await reuse.nth(1).press('Enter')
    await page.keyboard.insertText('8')
    assert.equal(await field.inputValue(), 'Convert 8 hours to minutes')
    await field.fill('')
    await page.setViewportSize({ width: 1280, height: 800 })
    await reuse.last().click()
    await page.keyboard.insertText('Shift3.txt')
    assert.equal(await field.inputValue(), 'Convert the hours in Shift3.txt to minutes')
    await field.fill('')
    assert.deepEqual(sent, [])
  } finally {
    await page.unroute(base + '/api', handler)
    await page.setViewportSize(size)
  }
  console.log('PASS  mixed chat history keeps the selected rule, edits only its operand and never submits the draft')
}
