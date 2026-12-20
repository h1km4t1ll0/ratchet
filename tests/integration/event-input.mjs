import { removeTool } from './remove-tool.mjs'
import assert from 'node:assert/strict'
import { openEmptyChat, withChat } from '../composer.mjs'
import { proofTimeout } from '../custom.mjs'
import { checkEventInput } from '../browser/event-input.mjs'

export async function testEventInput(url, credentials, root, cfg) {
  const name = 'minutes_to_seconds'
  const before = (await root('state')).custom
  assert.ok(!before.includes(name))
  const usage = (await root('stats')).usage.count
  await root('config', { ...cfg, provider: 'offline' })
  try {
    await withChat(url, credentials, async (page, click) => {
      page.setDefaultTimeout(20000)
      await openEmptyChat(page, click)
      const chat = page.locator('#compose textarea')
      const chats = []
      page.on('request', request => {
        if (!request.url().endsWith('/api')) return
        const data = request.postDataJSON()
        if (data.op === 'chat') chats.push(data.id)
      })
      await chat.fill('How many seconds are in 9 minutes?')
      await chat.press('Enter')
      const plan = page.locator('#toolPlan')
      await plan.locator('.build-ok').waitFor({ timeout: proofTimeout })
      const proof = await plan.locator('.proof-info code').textContent()
      assert.match(proof, /^[a-f0-9]{64}$/)
      await plan.locator('.primary').press('Enter')
      await plan.waitFor({ state: 'detached', timeout: proofTimeout })
      await chat.fill('Переведи 5 минут в секунды')
      await chat.press('Enter')
      const receipt = page.locator('.saved-run')
      await receipt.locator('[data-act=inspectTool]').press('Enter', { timeout: proofTimeout })
      await page.locator('#jobPlan [name=input]').waitFor({ timeout: proofTimeout })
      const [id] = chats
      assert.ok(id)
      assert.deepEqual(chats, [id, id])
      const events = await root('messages', { id })
      assert.ok(events.some(e => e.role === 'observation' && e.content === '300'))
      await checkEventInput(page, proof)
      await page.keyboard.press('Escape')
      assert.deepEqual(await root('messages', { id }), events)
      assert.deepEqual(chats, [id, id])
      assert.equal((await root('stats')).usage.count, usage)
      console.log('PASS  exported event, pinned offline calculation of seconds, no chat or provider activity')
    })
  } finally {
    if ((await root('state')).custom.includes(name)) await removeTool(root, name)
    await root('config', cfg)
  }
}
