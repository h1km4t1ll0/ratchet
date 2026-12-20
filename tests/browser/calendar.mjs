import assert from 'node:assert/strict'
import { base } from './fixture.mjs'

export async function checkCalendar(page, click, form, width) {
  const box = page.locator(form)
  const time = box.locator('#localTime')
  const rule = box.locator('[name=cron]')
  const picker = box.locator('.week-picks')
  const chosen = () => picker.locator('[aria-pressed=true]').evaluateAll(items => items.map(b => Number(b.dataset.id)))
  const day = n => picker.locator('[data-id="' + n + '"]')
  const summary = box.locator('#freq')
  const next = box.locator('#nextDates')
  const original = await rule.inputValue()
  const source = await box.locator('[name=script]').inputValue()
  await page.setViewportSize({ width, height: 680 })
  await click(form + ' > details:has([name=cron]) > summary')
  await picker.waitFor()
  assert.deepEqual(await chosen(), [1, 2, 3, 4, 5])
  assert.equal(await day(0).getAttribute('aria-label'), 'Sunday')
  assert.equal(await picker.locator('button').count(), 7)
  // Six days and a stretched Sunday used to fit at 375px. Break before
  // the weekend whenever seven full touch targets cannot fit in one row.
  for (const w of [320, 375, 1280]) {
    await page.setViewportSize({ width: w, height: 680 })
    const targets = await picker.locator('button').evaluateAll(buttons =>
      buttons.map(b => ({ top: b.offsetTop, width: b.offsetWidth, height: b.offsetHeight })))
    assert.ok(targets.every(b => b.width >= 44 && b.height >= 44))
    assert.equal(targets[5].top, targets[6].top)
    assert.ok(Math.abs(targets[5].width - targets[6].width) <= 1)
    if (w === 1280) assert.equal(targets[0].top, targets[6].top)
  }
  await page.setViewportSize({ width, height: 680 })
  const peers = []
  let resume
  const pause = new Promise(resolve => { resume = resolve })
  const handler = async route => {
    const req = route.request().postDataJSON()
    if (['editJob', 'decidePlan', 'createJob'].includes(req.op)) peers.push(req.op)
    if (req.op === 'cronPreview' && req.cron === '0 0 29 2 *') {
      const data = [2028, 2032, 2036].map(year => Date.UTC(year, 1, 29) - Number(req.offset) * 60000)
      return route.fulfill({ json: { data } })
    }
    if (req.op === 'cronPreview' && req.cron === '0 0 30 3 *')
      return route.fulfill({ json: { data: [60000, 60000, 120000] } })
    if (req.op !== 'cronPreview' || req.cron !== '45 7 * * 1-5') return route.fallback()
    await pause
    return route.fulfill({ json: { error: 'Superseded preview' } })
  }
  await page.route(base + '/api', handler)
  try {
    const pending = page.waitForRequest(r => r.url() === base + '/api' && r.postDataJSON().cron === '45 7 * * 1-5')
    await time.fill('07:45')
    await pending
    assert.match(await next.innerText(), /Clarifying/)
    for (const n of [1, 3, 5]) await day(n).click()
    await day(6).press('Space')
    assert.equal(await rule.inputValue(), '45 7 * * 2,4,6')
    assert.deepEqual(await chosen(), [2, 4, 6])
    assert.equal(await summary.innerText(), 'Tue, Thu, Sat · 07:45')
    await next.getByText(/Upcoming runs/).waitFor()
    const preview = await next.innerText()
    const finished = page.waitForResponse(r => r.url() === base + '/api' && r.request().postDataJSON().cron === '45 7 * * 1-5')
    resume()
    await (await finished).finished()
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    assert.equal(await next.innerText(), preview)
    assert.ok(await picker.evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth))
    await click(form + ' details details > summary')
    await rule.fill('0 0 29 2 *')
    await next.getByText(/2028/).waitFor()
    const rows = next.locator('time')
    assert.deepEqual(await rows.locator('strong').allTextContents(), ['00:00', '00:00', '00:00'])
    for (const [i, year] of [2028, 2032, 2036].entries()) {
      assert.match(await rows.nth(i).innerText(), new RegExp(String(year)))
      assert.equal(await rows.nth(i).getAttribute('datetime'), new Date(Date.UTC(year, 1, 29)).toISOString())
    }
    assert.ok(await next.evaluate(el => el.scrollWidth <= el.clientWidth))
    await rule.fill('0 0 30 3 *')
    await next.getByText('Could not confirm upcoming runs').waitFor()
    assert.equal(await rows.count(), 0)
    await rule.fill('30 10 * * 7')
    assert.deepEqual(await chosen(), [0])
    assert.equal(await day(0).getAttribute('aria-disabled'), 'true')
    await day(0).press('Enter')
    assert.equal(await rule.inputValue(), '30 10 * * 7')
    await day(3).click()
    assert.equal(await rule.inputValue(), '30 10 * * 3,0')
    await rule.fill('30 10 1 * 2')
    assert.equal(await picker.isVisible(), false)
    await time.fill('06:32')
    assert.equal(await rule.inputValue(), '32 6 1 * 2')
    await rule.fill('0 */2 * * *')
    assert.equal(await picker.isVisible(), false)
    assert.equal(await time.isVisible(), false)
    assert.equal(await rule.inputValue(), '0 */2 * * *')
    await click(form + ' .cron-picks [data-id="1"]')
    assert.equal((await chosen()).length, 7)
    await time.fill('')
    assert.equal(await time.evaluate(el => el.validity.valueMissing), true)
    assert.match(await next.innerText(), /Choose a run time/)
    // Selecting a weekday cannot silently restore the old time.
    await day(4).click()
    assert.equal(await time.inputValue(), '')
    assert.equal(await time.evaluate(el => el === document.activeElement), true)
    await click(form + ' .cron-picks [data-id="0"]')
    assert.equal(await time.inputValue(), '')
    await box.evaluate(el => el.requestSubmit())
    await rule.fill(original)
    await next.getByText(/Upcoming runs/).waitFor()
    assert.equal(await time.inputValue(), '09:00')
    assert.equal(await box.locator('[name=script]').inputValue(), source)
    assert.deepEqual(peers, [])
    await click(form + ' details details > summary')
    await click(form + ' > details:has([name=cron]) > summary')
  } finally {
    resume()
    await page.unroute(base + '/api', handler)
  }
  console.log('PASS  weekly selection, date constraints, keyboard, stale preview and explicit save at', width)
}
