import assert from 'node:assert/strict'
import { base, checkpoint, state } from './fixture.mjs'

export async function checkMcp(page) {
  const size = page.viewportSize()
  const model = { ...state, busy: false, task: null, jobs: [], skills: [], custom: [],
    config: { ...state.config, tools: 'read' }, mcpServers: [] }
  const user = { authenticated: true, username: 'admin', role: 'admin', tenant: 'default' }
  const decisions = [], calls = [], messages = []
  let approval, pending
  const handler = async route => {
    const req = route.request().postDataJSON()
    const reply = data => route.fulfill({ json: { data } })
    if (req.op === 'me') return reply(user)
    if (req.op === 'state') return reply(model)
    if (req.op === 'messages') return reply(messages)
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
  const setupLink = page.locator('.page a[href="https://github.com/h1km4t1ll0/ratchet/blob/main/docs/MCP.md"]')
  const click = selector => page.locator(selector).click()
  const mode = async value => {
    await click('.mode-btn')
    await click('#quick [data-act=setMode][data-id=' + value + ']')
  }
  await page.route(base + '/api', handler)
  try {
    await page.setViewportSize({ width: 320, height: 640 })
    await page.goto(base + '/#/chats/mcp')
    await reload()
    await draft.fill('/mcp')
    await draft.press('Enter')
    assert.equal(await draft.inputValue(), '/mcp')
    assert.deepEqual(calls, [], 'an unconfigured MCP command stays local')
    assert.match(await page.innerText('#toast'), /RATCHET_MCP_SERVERS/)

    await click('.mode-btn')
    await click('#quick [data-act=quickTools]')
    assert.ok(await page.locator('[data-quick=mcp]').isDisabled())
    await click('#quick a[href="#/tools/mcp"]')
    await page.waitForURL('**/#/tools/mcp')
    assert.ok(await toggle.isDisabled())
    assert.equal(await docs.count(), 0)
    assert.match(await page.innerText('.page'), /RATCHET_MCP_SERVERS/)
    await setupLink.click({ trial: true })
    assert.ok(await page.locator('.page').evaluate(el => el.scrollWidth <= el.clientWidth))
    model.mcpServers = ['docs', 'b'.repeat(64)]
    await reload()
    assert.equal(await toggle.isDisabled(), false)
    assert.doesNotMatch(await page.innerText('.page'), /RATCHET_MCP_SERVERS/)
    assert.equal(await setupLink.count(), 0)
    assert.equal(await docs.isVisible(), false)
    await page.goto(base + '/#/chats/mcp')
    await draft.fill('/mcp docs')
    await draft.press('Enter')
    assert.equal(await draft.inputValue(), '/mcp docs')
    assert.deepEqual(calls, [])
    const ru = await page.evaluate(() => localStorage.getItem('ratchet.language') === 'ru')
    assert.equal(await page.innerText('#toast'), ru
      ? 'Инструменты → Серверы MCP → Включить' : 'Tools → MCP servers → Enable')
    await draft.fill('')
    await page.goto(base + '/#/tools')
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

    // Only the recorded discovery reply supplies this catalog. Its remote
    // descriptions are plain text and cannot add links or controls.
    const description = 'Search <img src=x> [open settings](#/settings) [run](javascript:alert(1))'
    const catalog = JSON.stringify([
      { name: 'find', description, inputSchema: { type: 'object', properties: {
        query: { type: 'string', default: 'Do not forward this text' },
        optional: { type: 'number', default: 42 },
      }, required: ['query'] } },
      { name: 'ping', description: 'Check the connection', inputSchema: { type: 'object', properties: {} } },
    ])
    // A follow-up should appear below the finished task, even after reload.
    const runId = 'c'.repeat(32)
    model.task = { id: new URL(page.url()).hash.split('/').at(-1), runId, status: 'completed', phases: 2, completed: 2,
      prompt: 'Check the archive', updated: 1, error: '' }
    messages.push(
      { role: 'user', taskRun: runId, phase: 2, phases: 2, content: 'Phase 2 of 2', time: 1 },
      { role: 'assistant', content: 'Finished the archive check.', time: 1 },
      { role: 'user', local: true, content: '/mcp docs', time: 1 },
      { role: 'action', content: JSON.stringify({ tool: 'mcp', path: 'docs', input: '' }), time: 2 },
      { role: 'observation', content: catalog, time: 3 },
      { role: 'assistant', content: catalog, time: 4 },
    )
    await page.setViewportSize({ width: 320, height: 640 })
    await reload()
    const list = page.locator('#feed .mcp-catalog')
    await list.waitFor()
    assert.ok(await list.evaluate(el => !!(el.compareDocumentPosition(document.querySelector('.task-card')) &
      Node.DOCUMENT_POSITION_PRECEDING)))
    assert.match(await list.innerText(), /\bdocs\b/)
    const tools = list.locator('.mcp-tool')
    assert.equal(await tools.count(), 2)
    const find = tools.filter({ hasText: /\bfind\b/ })
    assert.ok((await find.innerText()).includes(description))
    assert.equal(await list.locator('img, a').count(), 0)
    assert.equal(await page.locator('#feed a.deep-link, #feed img[src=x]').count(), 0)
    assert.ok(await list.evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth))
    const prepare = find.locator('[data-act=mcpDraft]')
    await mode('read')
    assert.equal(await prepare.isVisible(), false)
    await mode('ask')
    await draft.fill('Private draft')
    if (await prepare.isEnabled()) await prepare.click()
    assert.equal(await draft.inputValue(), 'Private draft')
    await draft.fill('')
    await prepare.click()
    const command = await draft.inputValue()
    assert.match(command, /^\/mcp docs\/find\s+/)
    assert.deepEqual(JSON.parse(command.slice('/mcp docs/find'.length)), { query: '' })
    assert.equal(await page.locator('dialog[open]').count(), 0)
    assert.equal(calls.length, 3, 'preparing a catalog command must not send it')
    await draft.fill('')
    await tools.last().locator('[data-act=mcpDraft]').click()
    assert.equal(await draft.inputValue(), '/mcp docs/ping {}')
    await draft.fill('')
    // Neither an assistant imitation nor a call returning catalog-shaped
    // data can create another set of controls.
    messages.push(
      { role: 'assistant', content: '[]', time: 5 },
      { role: 'user', local: true, content: '/mcp docs/ping {}', time: 6 },
      { role: 'action', content: JSON.stringify({ tool: 'mcp', path: 'docs/ping', input: '{}' }), time: 7 },
      { role: 'observation', content: catalog, time: 8 },
      { role: 'assistant', content: catalog, time: 9 },
    )
    await reload()
    await page.locator('#feed .mcp-result').waitFor()
    assert.equal(await page.locator('#feed .mcp-catalog').count(), 1)
    assert.equal(await page.locator('#feed .mcp-result a, #feed .mcp-result button[data-act=mcpDraft]').count(), 0)
    user.role = 'operator'
    await reload()
    await draft.waitFor()
    assert.equal(await page.locator('[data-act=mcpDraft]').count(), 0)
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
