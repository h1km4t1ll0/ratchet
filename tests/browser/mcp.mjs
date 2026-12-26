import assert from 'node:assert/strict'
import { base, checkpoint, state } from './fixture.mjs'

export async function checkMcp(page) {
  const size = page.viewportSize()
  const model = { ...state, busy: false, task: null, jobs: [], skills: [], custom: [],
    config: { ...state.config, tools: 'read' }, mcpServers: [] }
  const user = { authenticated: true, username: 'admin', role: 'admin', tenant: 'default' }
  const decisions = [], calls = []
  let approval, pending
  const handler = async route => {
    const req = route.request().postDataJSON()
    const reply = data => route.fulfill({ json: { data } })
    if (req.op === 'me') return reply(user)
    if (req.op === 'state') return reply(model)
    if (req.op === 'messages') return reply([])
    if (req.op === 'permissions') {
      model.config.tools = req.tools
      return reply(true)
    }
    if (req.op === 'chat') {
      calls.push([req.input, req.access])
      if (approval) {
        pending = Promise.withResolvers()
        await pending.promise
      }
      return reply('OK')
    }
    if (req.op === 'approval') return reply(pending ? approval : null)
    if (req.op === 'approve' || req.op === 'deny') {
      decisions.push([req.op, req.id])
      await reply(true)
      pending.resolve()
      pending = approval = undefined
      return
    }
    return route.fallback()
  }
  const reload = async () => {
    await checkpoint(page)
    await page.reload()
  }
  const draft = page.locator('#compose textarea')
  const toggle = page.locator('[data-tool=mcp]')
  const docs = page.locator('[data-id="mcp docs"]')
  const click = selector => page.locator(selector).click()
  const mode = async value => {
    await click('.mode-btn')
    await click('#quick [data-act=setMode][data-id=' + value + ']')
  }
  await page.route(base + '/api', handler)
  try {
    await page.setViewportSize({ width: 320, height: 640 })
    await page.goto(base + '/#/tools')
    await reload()
    assert.ok(await toggle.isDisabled())
    assert.equal(await docs.count(), 0)
    model.mcpServers = ['docs', 'b'.repeat(64)]
    await reload()
    assert.equal(await toggle.isDisabled(), false)
    assert.equal(await docs.isVisible(), false)
    await toggle.click()
    await docs.waitFor()
    assert.ok(await page.locator('.page').evaluate(el => el.scrollWidth <= el.clientWidth))
    await docs.click()
    await draft.waitFor()
    assert.equal(await draft.inputValue(), '/mcp docs')
    assert.deepEqual(calls, [], 'insertion only prepares discovery')
    await click('.mode-btn')
    await click('#quick [data-act=quickTools]')
    assert.ok(await page.locator('[data-quick=mcp]').isChecked())
    await page.keyboard.press('Escape')
    await draft.press('Enter')
    await page.waitForSelector('#compose .send[type=submit]')
    assert.deepEqual(calls, [['/mcp docs', 'ask']])
    await draft.fill('Private draft')
    await click('[data-act=quickCommands]')
    await docs.click()
    assert.equal(await draft.inputValue(), 'Private draft')
    await draft.fill('')
    await click('[data-act=quickCommands]')
    await docs.click()
    assert.equal(await draft.inputValue(), '/mcp docs')
    await mode('read')
    await click('[data-act=quickCommands]')
    assert.equal(await page.locator('#quick [data-id^=mcp]').count(), 0)
    await page.keyboard.press('Escape')
    await draft.fill('/mc')
    assert.equal(await page.locator('.tools [data-id=mcp]').count(), 0)
    await draft.fill('/mcp docs')
    await draft.press('Enter')
    assert.equal(await draft.inputValue(), '/mcp docs')
    assert.equal(calls.length, 1)
    await mode('full')
    const path = 'docs/find.v2'
    const args = '{ "query": "<img src=x>", "id": 9007199254740993, "filters": ["雪", "a  b"] }'
    for (const [width, id, valid] of [[320, 'one', true], [1280, 'two', false]]) {
      await page.setViewportSize({ width, height: 670 })
      approval = { id, tool: 'mcp', path, input: valid ? '\n' + args + '\r\n' : '[]' }
      await draft.fill('/mcp ' + path + ' ' + args)
      await draft.press('Enter')
      const review = page.locator('dialog[open] .mcp-review')
      await review.waitFor()
      assert.equal(await review.locator('img').count(), 0)
      assert.equal(await review.locator('code').textContent(), path)
      assert.equal(await review.locator('pre').textContent(), approval.input)
      assert.ok(await page.locator('dialog[open]').evaluate(el => el.scrollWidth <= el.clientWidth))
      assert.equal(await page.locator('dialog [data-act=approve]').count(), valid ? 1 : 0)
      if (valid) assert.deepEqual(decisions, [], 'Full access still requires a decision')
      else assert.ok(await review.locator('[role=alert]').isVisible())
      await click('dialog [data-act=' + (valid ? 'approve' : 'deny') + ']')
      await page.waitForSelector('#compose .send[type=submit]')
    }
    assert.deepEqual(decisions, [['approve', 'one'], ['deny', 'two']])
    assert.equal(calls[1][1], 'full')
    assert.equal(calls[2][1], 'ask')
    user.role = 'operator'
    await reload()
    await click('[data-act=quickCommands]')
    assert.equal(await page.locator('#quick [data-id^=mcp]').count(), 0)
    await page.keyboard.press('Escape')
    await draft.fill('/mcp docs')
    await draft.press('Enter')
    assert.equal(await draft.inputValue(), '/mcp docs')
    assert.equal(calls.length, 3)
    console.log('PASS  MCP discovery respects roles, preserves drafts and requires exact one-time review even with Full access')
  } finally {
    pending?.resolve()
    await page.unroute(base + '/api', handler)
    await page.setViewportSize(size)
  }
}
