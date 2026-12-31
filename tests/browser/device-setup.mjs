import assert from 'node:assert/strict'
import { requests } from './fixture.mjs'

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
    console.log('PASS  device setup copies only the chosen command and resets private preview without sending the draft')
  } finally {
    await page.evaluate(() => { delete navigator.clipboard })
    await page.setViewportSize(size)
  }
}
