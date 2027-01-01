import assert from 'node:assert/strict'
import { base, requests } from './fixture.mjs'

// The fixture has a connected browser. Exploring setup must never select
// that browser, send the draft, run a command or touch the system clipboard.
export async function checkDeviceSetup(page) {
  const size = page.viewportSize()
  const url = page.url()
  const draft = page.locator('#compose textarea')
  assert.equal(await draft.inputValue(), 'Keep this draft')
  const before = requests.length
  const devices = page.locator('dialog[open] .devices')
  const summary = devices.locator('summary').filter({ hasText: 'Connect a device' })
  const offline = devices.getByRole('button', { name: /Offline demo/ })
  const site = devices.locator('[data-target=site]')
  const mac = devices.locator('[data-target=mac]')
  const watch = devices.locator('[data-watch]')
  const privacy = devices.locator('#device-privacy')
  const sharing = devices.locator('.device-commands')
  const pre = devices.locator('.snippet pre')
  const copy = devices.getByRole('button', { name: 'Copy command', exact: true })
  const copied = []
  async function check(target, command, watching = false) {
    assert.equal(await devices.locator('[data-target][aria-pressed=true]').count(), 1)
    assert.equal(await target.getAttribute('aria-pressed'), 'true')
    if (target === mac) assert.ok(await watch.isHidden())
    else {
      assert.ok(await watch.isVisible())
      assert.equal(await watch.isChecked(), watching)
    }
    assert.equal(await privacy.isVisible(), watching)
    assert.equal(await sharing.isVisible(), command.includes(' --profile '))
    if (watching) assert.match(await privacy.innerText(), /private link.*keep it secret.*page text may be visible/i)
    const expected = (command.includes(' --profile ') ? 'RATCHET_TENANT=default ' : '') +
      './ratchet computer ' + command + (watching ? ' --watch' : '')
    assert.equal(await pre.count(), 1)
    assert.ok(await pre.isVisible())
    assert.equal(await pre.textContent(), expected)
    assert.ok(await devices.evaluate(el => {
      const dialog = el.closest('dialog')
      const rect = dialog.getBoundingClientRect()
      return rect.left >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight &&
        [dialog, el, ...el.querySelectorAll('details, .snippet, pre, [data-target]')]
          .every(node => node.scrollWidth <= node.clientWidth + 1)
    }), 'device setup must fit at 320px, including the complete command')
    await copy.click()
    copied.push(expected)
    assert.deepEqual(await page.evaluate(() => navigator.clipboard.writes), copied)
  }
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writes: [], async writeText(value) { this.writes.push(value) },
    } })
  })
  try {
    await page.setViewportSize({ width: 320, height: 640 })
    if (!await summary.evaluate(el => el.closest('details').open)) await summary.click()
    await check(offline, 'browser')
    await watch.check()
    await check(offline, 'browser', true)
    await site.click()
    await check(site, 'browser https://example.org')
    await watch.check()
    await check(site, 'browser https://example.org', true)
    const saved = devices.locator('[data-persist]')
    const origin = devices.locator('[data-origin]')
    const profile = devices.locator('[data-profile]')
    assert.ok(!await saved.isChecked())
    await saved.check()
    assert.ok(await sharing.isVisible())
    assert.deepEqual(await sharing.locator('code').allTextContents(),
      ['/share 5', '/confirm share', '/status', '/takeover', '/save-exit'])
    const help = await devices.locator('.device-fields').innerText()
    assert.match(help, /Hex and workspace admins/)
    assert.equal(await devices.locator('.device-personal code').textContent(), '/share 5 admin')
    assert.match(help, /Chats remain shared/)
    assert.match(help, /1–5 whole minutes.*Omit the number for 5 minutes/)
    assert.match(help, /Review and confirm each grant.*never renews automatically/)
    assert.match(help, /Check time remaining/)
    assert.match(help, /select the device again in chat and request a fresh inspection/)
    assert.ok(await copy.isDisabled())
    await origin.fill('https://news.example.org/')
    await profile.fill('reading')
    await check(site, 'browser https://news.example.org --profile reading', true)
    assert.equal(await devices.locator('[data-forget]').textContent(),
      'RATCHET_TENANT=default ./ratchet computer browser https://news.example.org --forget-profile reading')
    for (const bad of ['evil; echo', 'a$HOME', '-f', 'folder/two', 'A', 'a'.repeat(33)]) {
      await profile.fill(bad)
      assert.ok(await copy.isDisabled())
      assert.equal(await pre.textContent(), '')
      assert.equal(await devices.locator('[data-forget]').textContent(), '')
    }
    await profile.fill('reading')
    for (const bad of ['127.0.0.1', 'user@news.example.org', 'http://site.org', 'site.org/secret', 'a.local',
      'site.org?session=value', 'example.org$(id)', 'https://site.org:8443']) {
      await origin.fill(bad)
      assert.ok(await copy.isDisabled())
      assert.equal(await pre.textContent(), '')
    }
    await origin.fill('News.Example.org')
    await check(site, 'browser https://news.example.org --profile reading', true)
    await mac.click()
    await check(mac, 'mac com.apple.TextEdit')
    await site.click()
    assert.ok(!await saved.isChecked())
    assert.equal(await origin.inputValue(), '')
    await check(site, 'browser https://example.org')
    await offline.click()
    await check(offline, 'browser')
    assert.equal(await draft.inputValue(), 'Keep this draft')
    assert.ok(await page.locator('#intent').isHidden())
    assert.equal(page.url(), url)
    assert.deepEqual(requests.slice(before).filter(op => !['state', 'taskStatus', 'approval'].includes(op)), [])
    const shared = { device: 'browser-' + 'a'.repeat(24), label: 'Chromium profile · https://fixture.invalid · 12ab34cd' }
    const code = 'a4b202c05adfe318'
    const pairing = { device: 'pairing', label: 'Chromium pairing · ' + code, until: 0 }
    let response = [pairing]
    const picker = async route => route.request().postDataJSON().op === 'devices'
      ? route.fulfill({ json: { data: response } })
      : route.fallback()
    await page.route(base + '/api', picker)
    try {
      await devices.locator('[data-act=computer]').click()
      const rows = devices.locator('.device-row')
      const instruction = devices.locator('.device-pairing')
      await instruction.waitFor()
      assert.equal(await rows.count(), 0)
      assert.equal(await instruction.locator('code').textContent(), '/confirm share ' + code)
      assert(await instruction.evaluate(el => el.scrollWidth <= el.clientWidth))
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
      assert.equal(await instruction.count(), 0)
      assert(!await page.evaluate(value => JSON.stringify([localStorage, sessionStorage, location.href,
        navigator.clipboard.writes, document.body.innerText]).includes(value), code))
      response = [{ ...pairing, label: pairing.label + ' unexpected' },
        { ...shared, until: Date.now() + 58000 }, { ...shared, device: 'stale' }]
      await devices.locator('[data-act=computer]').click()
      await rows.first().locator('time').waitFor()
      assert.equal(await rows.count(), 2)
      assert.equal(await instruction.count(), 0)
      assert.match(await rows.first().innerText(), /0:5[0-8]/)
      assert.ok(await rows.first().isEnabled())
      assert.ok(await rows.last().isDisabled(), 'A profile without a valid deadline cannot be chosen')
      await page.evaluate(() => {
        window.originalDeviceTime = Date.now
        Date.now = () => window.originalDeviceTime() + 61000
      })
      await rows.first().locator('time', { hasText: '0:00' }).waitFor()
      assert.ok(await rows.first().isDisabled())
      assert.ok(await page.locator('#intent').isHidden())
      assert.equal(await draft.inputValue(), 'Keep this draft')
    } finally {
      await page.evaluate(() => {
        if (window.originalDeviceTime) Date.now = window.originalDeviceTime
        delete window.originalDeviceTime
      })
      await page.unroute(base + '/api', picker)
    }
    console.log('PASS  device setup explains time-limited sharing only for saved profiles and copies only the chosen command')
  } finally {
    await page.evaluate(() => { delete navigator.clipboard })
    await page.setViewportSize(size)
  }
}
