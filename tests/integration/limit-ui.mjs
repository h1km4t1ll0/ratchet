import { removeTool } from './remove-tool.mjs'
import { testToolFile, testLibraryRevoke } from './tool-file.mjs'
import assert from 'node:assert/strict'
import { openEmptyChat, withChat } from '../composer.mjs'
import { proofTimeout } from '../custom.mjs'

export async function testLimitUI(url, credentials, root, cfg) {
  const prior = await root('state')
  await root('config', { ...cfg, provider: 'offline' })
  try {
    await withChat(url, credentials, async (page, click) => {
      page.setDefaultTimeout(20_000)
      await openEmptyChat(page, click)
      const text = page.locator('#compose textarea')
      const chats = []
      const headers = []
      page.on('request', request => {
        if (!request.url().endsWith('/api')) return
        const data = request.postDataJSON()
        if (data.op === 'chat') chats.push(data)
        if (data.op === 'localTask') headers.push(data.input)
      })
      await page.setViewportSize({ width: 320, height: 680 })
      const example = page.locator('[data-act=limitExample]')
      await example.focus()
      await example.press('Enter')
      assert.equal(await text.inputValue(), 'Does this fit in 24 UTF-8 bytes: Tomorrow at 10')
      assert.equal(await text.evaluate(t => t.value.slice(t.selectionStart, t.selectionEnd)), 'Tomorrow at 10')
      await text.fill('draft')
      await click('[data-act=limitExample]')
      assert.equal(await text.inputValue(), 'draft')
      assert.deepEqual(chats, [])
      // A schedule-like payload must stay input and never become a cron request.
      await text.fill('Does this fit in 12 bytes: every day 🌙')
      await text.press('Enter')
      await page.waitForSelector('#toolPlan .build-ok', { timeout: proofTimeout })
      await page.getByText(/^No\. UTF-8 bytes/).waitFor()
      assert.equal(chats.length, 1)
      assert.equal(chats[0].localOnly, true)
      assert.equal(chats[0].intent, undefined)
      assert.deepEqual(headers, ['Does this fit in 12 bytes:'])
      assert.match(await page.innerText('#toolPlan'), /Enable to reuse/)
      const digest = await page.textContent('#toolPlan .proof-info code')
      assert.match(digest, /^[0-9a-f]{64}$/)
      assert.deepEqual((await root('state')).custom, prior.custom)
      assert.ok(await page.locator('#toolPlan').evaluate(f => f.scrollWidth <= f.clientWidth))
      await click('#toolPlan .primary')
      await page.waitForSelector('#toolPlan', { state: 'detached', timeout: proofTimeout })
      await page.reload()
      await text.waitFor()
      await page.setViewportSize({ width: 1280, height: 800 })
      await click('[data-act=reuseLocal]')
      assert.equal(await text.inputValue(), 'Does this fit in 12 bytes: ')
      assert.equal(chats.length, 1)
      await text.fill('Поместится ли в 12 байт: Привет')
      await text.press('Enter')
      await page.locator('.saved-run .proof').waitFor({ timeout: proofTimeout })
      assert.equal(await page.textContent('.saved-run .proof-info code'), digest)
      assert.equal(await page.locator('#toolPlan').count(), 0)
      await page.getByText(/^Да\. Байт UTF-8/).waitFor()
      assert.equal(chats.length, 2)
      await testToolFile(page, digest, root)
      const unsupported = 'Does this fit in 12 bytes excluding spaces: abc'
      await text.fill(unsupported)
      await text.press('Enter')
      await page.locator('dialog[open]').getByText('Connect a model', { exact: true }).waitFor()
      assert.equal(await text.inputValue(), unsupported)
      assert.equal(chats.length, 2)
      await page.keyboard.press('Escape')
      await text.fill('')
      await openEmptyChat(page, click)
      await page.locator('[data-act=limitExample]').waitFor()
      await text.fill('Сколько минут в 7 часах?')
      await text.press('Enter')
      await page.waitForSelector('#toolPlan .build-ok', { timeout: proofTimeout })
      await page.getByText('420 мин', { exact: true }).waitFor()
      const conversion = await page.textContent('#toolPlan .proof-info code')
      assert.match(conversion, /^[0-9a-f]{64}$/)
      assert.notEqual(conversion, digest)
      await click('#toolPlan .primary')
      await page.waitForSelector('#toolPlan', { state: 'detached', timeout: proofTimeout })
      await click('[data-act=reuseLocal]')
      assert.equal(await text.inputValue(), 'Сколько минут в  часах?')
      assert.equal(chats.length, 3)
      await page.keyboard.insertText('23')
      assert.equal(await text.inputValue(), 'Сколько минут в 23 часах?')
      await text.press('Enter')
      await page.getByText('1380 мин', { exact: true }).waitFor({ timeout: proofTimeout })
      assert.equal(await page.textContent('.saved-run .proof-info code'), conversion)
      assert.equal(await page.locator('#toolPlan').count(), 0)
      assert.equal(chats.length, 4)
      assert.ok(chats.every(chat => chat.localOnly === true && !chat.intent))
      assert.deepEqual((await root('state')).jobs.map(j => j.id), prior.jobs.map(j => j.id))
      if (!prior.custom.includes('hours_to_minutes')) await testLibraryRevoke(page, root, 'hours_to_minutes')
    })
  } finally {
    await root('config', cfg)
    const installed = (await root('state')).custom
    for (const id of ['max_bytes_12', 'hours_to_minutes']) {
      if (!prior.custom.includes(id) && installed.includes(id)) await removeTool(root, id)
    }
  }
  console.log('PASS  offline phone draft, keyboard submit, approval, reload, pinned rerun, retained draft and duration cursor')
}
