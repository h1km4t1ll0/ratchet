import assert from 'node:assert/strict'

// Both callers create a disposable headless Chromium context with no user
// session. Read only this synthetic clipboard, after initializing it here.
export async function checkCalendarCopy(page, form, inject) {
  const ui = form.locator('.event-answer')
  const copy = ui.locator('[data-act=copyEventResult]')
  const text = await ui.locator('strong').innerText()
  const origin = new URL(page.url()).origin
  const context = page.context()
  const read = () => page.evaluate(() => navigator.clipboard.readText())
  const expected = await page.evaluate(() =>
    new Intl.NumberFormat(localStorage.getItem('ratchet.language') || 'en', {
      style: 'unit', unit: 'second', unitDisplay: 'long', useGrouping: false,
    }).format(7200))
  assert.equal(text, expected)
  assert.ok(await copy.evaluate(button => button.getAttribute('aria-label').includes(
    button.closest('.event-answer').querySelector('strong').textContent)))
  await context.grantPermissions(['clipboard-write', 'clipboard-read'], { origin })
  try {
    await page.evaluate(() => navigator.clipboard.writeText('unchanged'))
    await copy.evaluate(button => button.click())
    assert.equal(await read(), 'unchanged')
    const stamp = form.locator('#jobSummary .proof-info code')
    const digest = await stamp.textContent()
    await stamp.evaluate(el => { el.textContent = '0'.repeat(64) })
    await copy.press('Enter')
    assert.equal(await read(), 'unchanged')
    await stamp.evaluate((el, value) => { el.textContent = value }, digest)
    await copy.press('Enter')
    await page.waitForFunction(el => !el.disabled, await copy.elementHandle())
    assert.equal(await read(), expected)
    assert.ok(await form.evaluate(f => f.scrollWidth <= f.clientWidth + 1))
    if (inject) {
      // Denial must have a manual fallback and leave the clipboard alone.
      await page.evaluate(async () => {
        await navigator.clipboard.writeText('unchanged')
        Object.defineProperty(navigator.clipboard, 'writeText', {
          configurable: true, value: () => Promise.reject(new Error('private clipboard diagnostic')),
        })
      })
      try {
        await copy.click()
        await page.waitForFunction(answer => window.getSelection()?.toString() === answer, expected)
        assert.equal(await read(), 'unchanged')
        assert.doesNotMatch(await page.locator('#toast').innerText(), /private clipboard/)
      } finally {
        await page.evaluate(() => { delete navigator.clipboard.writeText })
      }
    }
    console.log('PASS  trusted keyboard activation copies only the displayed converted duration')
  } finally {
    await context.clearPermissions()
  }
}
