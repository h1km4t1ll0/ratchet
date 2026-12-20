import assert from 'node:assert/strict'
import { openEmptyChat, withChat } from '../composer.mjs'
import { proofTimeout } from '../custom.mjs'

export async function testPackingUI(url, credentials, root, cfg) {
  const before = (await root('state')).custom
  const calls = (await root('stats')).usage.count
  assert.ok(!before.includes('packs_of_7'))
  await root('config', { ...cfg, provider: 'offline' })
  try {
    await withChat(url, credentials, async (page, click) => {
      await page.setViewportSize({ width: 320, height: 720 })
      await page.locator('[data-act=menu]:visible').first().click()
      await openEmptyChat(page, click)
      const chat = page.locator('#compose textarea')
      const chats = []
      page.on('request', request => {
        if (!request.url().endsWith('/api')) return
        const data = request.postDataJSON()
        if (data.op === 'chat') chats.push(data)
      })
      await chat.fill('How many packs of 7 do we need for 31 units?')
      await chat.press('Enter')
      const card = page.locator('#toolPlan')
      const detail = card.locator('.packing')
      await detail.waitFor({ timeout: proofTimeout })
      await detail.locator('summary').press('Enter')
      assert.match(await detail.innerText(), /Minimum packs · 5/)
      assert.deepEqual(await detail.locator('code').allTextContents(), ['31', '4 × 7 = 28', '5 × 7 = 35'])
      assert.ok(await card.evaluate(node => node.scrollWidth <= node.clientWidth))
      const proof = await card.locator('.proof-info code').textContent()
      assert.match(proof, /^[0-9a-f]{64}$/)
      assert.deepEqual((await root('state')).custom, before)
      await card.locator('.primary').press('Enter')
      await card.waitFor({ state: 'detached', timeout: proofTimeout })
      await page.reload()
      await chat.waitFor()
      await page.setViewportSize({ width: 1280, height: 800 })
      await chat.fill('Сколько пакетов по 7 штук нужно для 28 предметов?')
      await chat.press('Enter')
      const receipt = page.locator('.saved-run')
      await receipt.locator('.packing summary').press('Space', { timeout: proofTimeout })
      assert.deepEqual(await receipt.locator('.packing code').allTextContents(), ['28', '3 × 7 = 21', '4 × 7 = 28'])
      assert.equal(await receipt.locator('.proof-info code').textContent(), proof)
      assert.deepEqual(chats.map(req => req.localOnly), [true, true])
      assert.equal(chats[0].id, chats[1].id)
      assert.equal((await root('stats')).usage.count, calls)
      console.log('PASS  phone preview, explicit save, desktop reuse and keyboard inspection of both capacity checks')
    })
  } finally {
    if ((await root('state')).custom.includes('packs_of_7')) await root('deleteTool', { id: 'packs_of_7' })
    await root('config', cfg)
  }
}
