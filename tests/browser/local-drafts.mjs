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
