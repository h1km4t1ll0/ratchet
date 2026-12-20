import assert from 'node:assert/strict'

// Both callers create a disposable Chromium context. Initialize its synthetic
// clipboard before reading it. Never request clipboard access in the app.
export async function checkReportCopy(page, expected, inject = false) {
  const value = page.locator('#feed .report-quantity')
  const copy = page.locator('#feed .msg').filter({ has: page.locator('.report-quantity') })
    .locator('[data-act=copy]')
  assert.equal(await value.innerText(), expected)
  const context = page.context()
  const origin = new URL(page.url()).origin
  const read = () => page.evaluate(() => navigator.clipboard.readText())
  await context.grantPermissions(['clipboard-write', 'clipboard-read'], { origin })
  try {
    await page.evaluate(() => navigator.clipboard.writeText('unchanged'))
    await copy.evaluate(button => button.click())
    assert.equal(await read(), 'unchanged')
    const digits = value.locator('.pre')
    const original = await digits.textContent()
    await digits.evaluate(el => { el.textContent = '0' })
    await copy.press('Enter')
    assert.equal(await read(), 'unchanged')
    await digits.evaluate((el, text) => { el.textContent = text }, original)
    await copy.press('Enter')
    await page.waitForFunction(text => navigator.clipboard.readText().then(s => s === text), expected)
    assert.equal(await read(), expected)
    if (!inject) return
    await page.evaluate(async () => {
      await navigator.clipboard.writeText('unchanged')
      Object.defineProperty(navigator.clipboard, 'writeText', {
        configurable: true, value: () => Promise.reject(new Error('private clipboard diagnostic')),
      })
    })
    try {
      await copy.click()
      await page.waitForFunction(text => getSelection()?.toString() === text, expected)
      assert.equal(await read(), 'unchanged')
      assert.doesNotMatch(await page.locator('#toast').innerText(), /private clipboard/)
    } finally {
      await page.evaluate(() => { delete navigator.clipboard.writeText })
    }
  } finally {
    await context.clearPermissions()
  }
}
