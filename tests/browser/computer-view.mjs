import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'

const origin = 'http://127.0.0.1:51389'
const key = 'f4'.repeat(32)
const policy = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob:; " +
  "connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
const files = new Map([['/', 'view.html'], ['/view.js', 'view.js'], ['/view.css', 'view.css']])

export async function checkComputerView(browser) {
  const context = await browser.newContext({ viewport: { width: 960, height: 540 }, serviceWorkers: 'block' })
  const delayed = Promise.withResolvers()
  try {
    const page = await context.newPage()
    page.setDefaultTimeout(5000)
    await page.setContent('<h1>Local browser fixture</h1>')
    const body = await page.screenshot({ type: 'jpeg' })
    const errors = []
    let reads = 0, age = 0, status = 200, control = 'hex'
    page.on('pageerror', e => errors.push(e.message))
    await context.addCookies([{ name: 'account', value: 'test', url: origin }])
    await context.route('**/*', async route => {
      const req = route.request()
      const url = new URL(req.url())
      const headers = await req.allHeaders()
      if (req.method() !== 'GET' || url.origin !== origin || url.search || headers.referer?.includes(key))
        errors.push('Unexpected viewer request')
      if (url.pathname === '/frame') {
        if (headers.authorization !== 'Bearer ' + key || headers.cookie || headers.referer || req.postData())
          errors.push('Unexpected frame credentials or input')
        reads++
        const metadata = { 'X-Frame-Age-Ms': String(age), 'X-Browser-Control': control }
        if (reads === 2) await delayed.promise
        if (status !== 200) return route.fulfill({ status })
        return route.fulfill({ contentType: 'image/jpeg', headers: metadata, body })
      }
      const asset = files.get(url.pathname)
      if (!asset || headers.authorization) {
        errors.push('Unexpected asset or authorization')
        return route.abort()
      }
      return route.fulfill({
        path: fileURLToPath(new URL('../../runtime/computer/' + asset, import.meta.url)),
        headers: { 'Content-Security-Policy': policy, 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store' },
      })
    })
    const now = Date.UTC(2026, 11, 31)
    await page.clock.install({ time: now - 60000 })
    await page.clock.pauseAt(now)
    const frame = page.locator('#frame')
    const check = async (state, count) => {
      await page.locator('body[data-state=' + state + ']').waitFor()
      assert.equal(reads, count)
      assert.equal(page.url(), origin + '/')
      assert.ok(!(await page.content()).includes(key))
      assert.equal(await frame.isVisible(), state === 'live')
      if (state !== 'live') {
        assert.equal(await frame.getAttribute('src'), null)
        assert.equal(await page.textContent('#control'), '')
      }
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth &&
        [...document.querySelectorAll('button:not([hidden]), .bar, #control, header, footer')].every(el => {
          const box = el.getBoundingClientRect()
          return box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight
        })))
    }

    await page.goto(origin)
    await page.clock.fastForward(5000)
    await check('invalid', 0)
    await page.goto(origin + '/#' + key)
    await page.reload()
    await page.clock.fastForward(1)
    await check('live', 1)
    assert.equal(await page.innerText('#size'), '960 × 540')
    assert.match(await page.innerText('#control'), /Hex can request steps.*\/takeover/)
    assert.equal(await page.locator('input,textarea,[contenteditable]').count(), 0)
    assert.equal(await frame.evaluate(el => getComputedStyle(el).pointerEvents), 'none')
    await page.locator('#viewport').click()
    await page.keyboard.type('Never forward this')
    await page.setViewportSize({ width: 320, height: 640 })
    await check('live', 1)
    await page.getByRole('button', { name: 'Actual size' }).click()
    assert.ok(await page.locator('#viewport').evaluate(el => el.scrollWidth > el.clientWidth))
    await page.getByRole('button', { name: 'Fit to window' }).click()
    await check('live', 1)

    // Pause with a read in flight. Its eventual reply must not uncover the frame.
    await Promise.all([page.waitForRequest(origin + '/frame'), page.clock.fastForward(1000)])
    await page.getByRole('button', { name: 'Pause' }).click()
    await check('paused', 2)
    delayed.resolve()
    await page.clock.fastForward(6000)
    await check('paused', 2)
    control = 'local'
    await page.getByRole('button', { name: 'Resume' }).click()
    await page.clock.fastForward(1)
    await check('live', 3)
    assert.match(await page.innerText('#control'), /Local control/)
    age = 4000
    await page.clock.fastForward(1000)
    await check('stale', 4)
    age = 0
    control = 'unattended'
    await page.clock.fastForward(1000)
    await check('live', 5)
    assert.equal(await page.innerText('#control'), 'Hex can request steps')
    control = 'local'
    await page.clock.fastForward(1000)
    await page.locator('#control', { hasText: 'Local control' }).waitFor()
    await check('live', 6)
    control = 'unknown'
    await page.clock.fastForward(1000)
    await page.locator('#control').waitFor({ state: 'hidden' })
    await check('live', 7)
    status = 403
    await page.clock.fastForward(1000)
    await check('invalid', 8)
    assert.ok(await page.locator('#pause').isDisabled())
    assert.ok(await page.locator('#retry').isHidden())
    await page.clock.fastForward(10000)
    await check('invalid', 8)
    assert.deepEqual(errors, [])
    console.log('PASS  private Chromium viewer locks on denied reads and discards late frames while paused at 320px')
  } finally {
    delayed.resolve()
    await context.close()
  }
}
