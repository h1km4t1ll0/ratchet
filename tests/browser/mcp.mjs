import assert from 'node:assert/strict'
import { base, checkpoint, state } from './fixture.mjs'
import { checkMcpSearch } from './mcp-search.mjs'

const fits = el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth

async function checkMcpAliases(page, draft, options) {
  const command = '/mcp ' + 'b'.repeat(64)
  const long = options.filter({ hasText: command })
  const docs = options.filter({ hasText: '/mcp docs' })
  await draft.fill('/mcp ')
  assert.equal(await options.count(), 2)
  assert.ok(await docs.isVisible())
  assert.ok(await long.isVisible())
  assert.ok(await page.locator('.tools').evaluate(fits))
  assert.ok(await long.evaluate(el => el.scrollWidth <= el.clientWidth))
  assert.equal(await docs.getAttribute('aria-selected'), 'true')
  await draft.press('ArrowDown')
  assert.equal(await long.getAttribute('aria-selected'), 'true')
  await draft.press('Tab')
  assert.equal(await draft.inputValue(), command)
  assert.equal(await options.count(), 0)
  await draft.fill('/mcp d')
  assert.equal(await options.count(), 1)
  assert.ok(await docs.isVisible())
  await draft.press('Escape')
  assert.equal(await options.count(), 0)
  assert.equal(await draft.inputValue(), '/mcp d')
  await draft.fill('/mcp doc')
  await page.locator('#feed [data-act=chatSchedule]').click()
  assert.equal(await options.count(), 0)
  assert.equal(await draft.inputValue(), '/mcp doc')
  await page.locator('#intent [data-act=unsetMode]').click()
  await draft.fill('/mcp d')
  await draft.evaluate(field => { field.value = 'New private draft' })
  await docs.click()
  assert.equal(await draft.inputValue(), 'New private draft')
  assert.equal(await options.count(), 0)
  await draft.fill('/mcp do')
  await docs.click()
  assert.equal(await draft.inputValue(), '/mcp docs')
  assert.equal(await options.count(), 0)
  assert.ok(await draft.evaluate(el => el === document.activeElement))
  const call = '/mcp docs/find {"query":"Private draft"}'
  await draft.fill(call)
  assert.equal(await options.count(), 0)
  assert.equal(await draft.inputValue(), call)
  await draft.fill('/mcp d')
  await draft.dispatchEvent('keydown', { key: 'Enter', isComposing: true })
  assert.equal(await draft.inputValue(), '/mcp d')
  await page.keyboard.down('Enter')
  await page.keyboard.down('Enter')
  await page.keyboard.up('Enter')
  assert.equal(await draft.inputValue(), '/mcp docs')
  assert.equal(await options.count(), 0)
}

async function checkMcpFields(page, open, draft) {
  const form = page.locator('dialog[open] #mcpFields')
  const query = form.locator('textarea[name=field0]')
  const number = form.locator('input[name=field1]')
  const id = form.locator('input[name=field2]')
  const active = form.locator('select[name=field3]')
  const insert = form.locator('.primary')
  const reject = async (before = '') => {
    await insert.click()
    assert.ok(await form.isVisible())
    assert.ok((await form.locator('.hex-error').innerText()).trim())
    assert.equal(await draft.inputValue(), before)
  }
  await open.click()
  await query.fill('Discard on cancel')
  await page.keyboard.press('Escape')
  await form.waitFor({ state: 'hidden' })
  assert.equal(await draft.inputValue(), '')

  const text = '  "雪"\nline  two  '
  for (const width of [320, 1280]) {
    await page.setViewportSize({ width, height: 640 })
    await open.click()
    await form.waitFor()
    assert.ok(await page.locator('dialog[open]').evaluate(fits))
    for (const field of [query, number, id, active]) assert.equal(await field.inputValue(), '')
    assert.equal(await form.locator('img, a').count(), 0)
    if (width === 320) {
      await reject()
      assert.ok(await query.evaluate(el => document.activeElement === el))
      // Check the encoded JSON size as well as the composer character limit.
      for (const value of ['雪'.repeat(6000), '"'.repeat(8000)]) {
        await query.fill(value)
        await reject()
        assert.equal(await query.inputValue(), value)
      }
    }
    await query.fill(text)
    let args = '"query":' + JSON.stringify(text)
    if (width === 1280) {
      await number.fill('01')
      await reject()
      await number.fill('-1.25')
      await id.fill('1.5')
      await reject()
      await id.fill('9007199254740993')
      await form.locator('button[data-choice=field3]').click()
      await form.locator('[data-choice=field3] [role=option]').last().click()
      assert.equal(await active.inputValue(), 'false')
      args += ',"optional":-1.25,"id":9007199254740993,"active":false'
    }
    await insert.click()
    assert.equal(await draft.inputValue(), '/mcp docs/find {' + args + '}')
    assert.equal(await page.locator('dialog[open]').count(), 0)
    await draft.fill('')
  }

  // A draft that changes after the dialog opens still belongs to the user.
  await open.click()
  await query.fill('Ready to insert')
  await draft.evaluate(el => {
    el.value = 'New private draft'
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await reject('New private draft')
  await page.keyboard.press('Escape')
  await form.waitFor({ state: 'hidden' })
  await draft.fill('')
}

const rawChoices = {
  mixed: ['plain', 1], multiline: ['plain', 'two\nlines'], blank: [''], duplicate: ['café', 'cafe\u0301'],
  padded: ['alpha', 'alpha '], bidi: ['a\u202eb'], long: ['x'.repeat(129)], many: Array.from({ length: 33 }, (_, i) => String(i)),
}

async function checkMcpChoices(page, tools, draft, choice, literal) {
  for (const name of Object.keys(rawChoices)) {
    const raw = tools.filter({ has: page.getByText(name, { exact: true }) })
    assert.ok(await raw.locator('[data-act=mcpDraft]').isVisible())
    assert.equal(await raw.locator('[data-act=mcpFields]').count(), 0)
  }
  const pick = tools.filter({ has: page.getByText('pick', { exact: true }) })
  const open = pick.locator('[data-act=mcpFields]')
  assert.ok(await open.isVisible(), 'string enums offer guided choices')
  const form = page.locator('dialog[open] #mcpFields')
  const kind = form.locator('select[name=field0]')
  const scope = form.locator('select[name=field1]')
  const insert = form.locator('.primary')
  for (const width of [320, 1280]) {
    await page.setViewportSize({ width, height: 640 })
    await open.click()
    assert.equal(await kind.inputValue(), '')
    assert.equal(await scope.inputValue(), '')
    const labels = await scope.evaluate(el => Array.from(el.options, option => option.label))
    assert.equal(new Set(labels).size, labels.length, 'omission must look distinct from a literal choice')
    if (width === 320) {
      await insert.click()
      assert.match(await form.locator('.hex-error').innerText(), /kind/)
      assert.equal(await draft.inputValue(), '')
    }
    const picker = form.locator('button[data-choice=field0]')
    if (width === 320) {
      await picker.click()
      const option = form.getByRole('option', { name: choice, exact: true })
      assert.ok(await option.evaluate(el => el.scrollWidth <= el.clientWidth))
      await option.click()
    } else {
      await picker.press('End')
      await picker.press('Enter')
    }
    assert.equal(await form.locator('img, a').count(), 0)
    if (width === 320) {
      const caption = picker.locator('span')
      assert.equal(await caption.innerText(), choice)
      assert.ok(await caption.evaluate(el => el.scrollWidth <= el.clientWidth))
    }
    const args = { kind: choice }
    if (width === 1280) {
      await scope.evaluate(select => select.add(new Option('Forged', 'forged', false, true)))
      await insert.click()
      assert.match(await form.locator('.hex-error').innerText(), /scope/)
      assert.equal(await draft.inputValue(), '')
      const scopePicker = form.locator('button[data-choice=field1]')
      assert.ok(await scopePicker.evaluate(el => document.activeElement === el))
      await scopePicker.click()
      await form.getByRole('option', { name: literal, exact: true }).click()
      args.scope = literal
    }
    await insert.click()
    assert.equal(await draft.inputValue(), '/mcp docs/pick ' + JSON.stringify(args))
    await draft.fill('')
  }
}

export async function checkMcp(page) {
  const size = page.viewportSize()
  const model = { ...state, busy: false, task: null, jobs: [], skills: [], custom: [],
    config: { ...state.config, tools: 'read' }, mcpServers: [] }
  const user = { authenticated: true, username: 'admin', role: 'admin', tenant: 'default' }
  const decisions = [], calls = [], messages = [], requests = []
  let approval, pending
  const handler = async route => {
    const req = route.request().postDataJSON()
    requests.push(req.op)
    const reply = data => route.fulfill({ json: { data } })
    if (req.op === 'me') return reply(user)
    if (req.op === 'state') return reply(model)
    if (req.op === 'taskStatus') return reply(model.task)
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
  const options = page.locator('.tools [role=option]')
  const toggle = page.locator('[data-tool=mcp]')
  const docs = page.locator('[data-id="mcp docs"]')
  const setupLink = page.locator('.page a[href="https://github.com/h1km4t1ll0/ratchet/blob/main/docs/MCP.md"]')
  const click = selector => page.locator(selector).click()
  const mode = async value => {
    await click('.mode-btn')
    await click('#quick [data-act=setMode][data-id=' + value + ']')
  }
  const checkUnavailable = async () => {
    await draft.fill('/mcp ')
    assert.equal(await options.count(), 0)
    await draft.fill('/mcp docs')
    await draft.press('Enter')
    assert.equal(await draft.inputValue(), '/mcp docs')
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
    await checkUnavailable()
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
    const beforeAliases = requests.length
    await checkMcpAliases(page, draft, options)
    assert.deepEqual(requests.slice(beforeAliases), [], 'MCP alias suggestions and insertion stay local')
    await draft.press('Enter')
    await page.waitForSelector('#compose .send[type=submit]')
    assert.deepEqual(calls, [['/mcp docs', 'ask']])
    for (const text of ['Private draft', '']) {
      await draft.fill(text)
      await click('[data-act=quickCommands]')
      await docs.click()
      assert.equal(await draft.inputValue(), text || '/mcp docs')
    }
    await mode('read')
    await click('[data-act=quickCommands]')
    assert.equal(await page.locator('#quick [data-id^=mcp]').count(), 0)
    await page.keyboard.press('Escape')
    await draft.fill('/mc')
    assert.equal(await page.locator('.tools [data-id=mcp]').count(), 0)
    await checkUnavailable()
    assert.equal(calls.length, 1)
    await mode('full')
    const path = 'docs/find.v2'
    const args = control => '{ "query": "<img src=x><button data-act=approve>' + control + 'x'.repeat(1024) +
      '", "id": 9007199254740993, "filters": ["雪", "a  b"] }'
    const flagged = args('\u202e\u200b\\u202e'), plain = args('\\\\u202e')
    for (const [width, id, input] of [[320, 'one', flagged], [1280, 'two', '[]'], [1280, 'three', plain]]) {
      const valid = input !== '[]', warn = input === flagged
      await page.setViewportSize({ width, height: 670 })
      approval = { id, tool: 'mcp', path, input: valid ? '\n' + input + '\r\n' : input }
      await draft.fill('/mcp ' + path + ' ' + (valid ? input : plain))
      await draft.press('Enter')
      const dialog = page.locator('dialog[open]:has(.mcp-review)')
      const review = dialog.locator('.mcp-review'), raw = review.getByRole('region')
      await review.waitFor()
      assert.equal(await review.locator('img, a, button').count(), 0)
      assert.equal(await review.locator('code.mcp-server').textContent(), 'docs')
      assert.equal(await review.locator('code.mcp-name').textContent(), 'find.v2')
      assert.equal(await raw.textContent(), approval.input)
      assert.equal(await review.locator('.mcp-payload small').textContent(), 'JSON · ' + Buffer.byteLength(approval.input) + ' B')
      const marks = await raw.locator('.mcp-literal').evaluateAll(nodes => nodes.map(n => [n.dataset.code, n.textContent]))
      assert.deepEqual(marks, warn ? [['U+202E', '\u202e'], ['U+200B', '\u200b']] : [])
      assert.deepEqual(await raw.locator('.mcp-escape').allTextContents(), warn ? ['\\u202e'] : [])
      assert.equal(await raw.locator('.mcp-literal:visible, .mcp-escape:visible').count(), warn ? 3 : 0)
      assert.equal(await review.locator('.mcp-warning:visible').count(), Number(warn))
      for (const part of [dialog, review, raw]) assert.ok(await part.evaluate(fits))
      assert.equal(await dialog.locator('[data-act=approve]').count(), Number(valid))
      if (id === 'one') assert.deepEqual(decisions, [], 'Full access still requires a decision')
      if (!valid) assert.ok(await review.locator('[role=alert]').isVisible())
      await dialog.locator(valid ? '[data-act=approve]' : '[data-act=deny]').click()
      await page.waitForSelector('#compose .send[type=submit]')
    }
    assert.deepEqual(decisions, [['approve', 'one'], ['deny', 'two'], ['approve', 'three']])
    assert.deepEqual(calls.map(([, access]) => access), ['ask', 'full', 'ask', 'ask'])

    // Only the recorded discovery reply supplies this catalog. Its remote
    // descriptions are plain text and cannot add links or controls.
    const description = 'Search <img src=x> [open settings](#/settings) [run](javascript:alert(1))'
    const catalog = JSON.stringify([
      { name: 'find', description, inputSchema: { type: 'object', properties: {
        query: { type: 'string', default: 'Do not forward this text', examples: ['<img src=x>'] },
        optional: { type: 'number', default: 42 },
        id: { type: 'integer', examples: [13] },
        active: { type: 'boolean', default: true },
      }, required: ['query'] } },
      { name: 'batch', description: 'Filter results', inputSchema: { type: 'object', properties: {
        filters: { type: 'object', properties: { tag: { type: 'string' } } },
      }, required: ['filters'] } },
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
    assert.equal(await tools.count(), 3)
    const find = tools.filter({ hasText: /\bfind\b/ })
    const batch = tools.filter({ hasText: /\bbatch\b/ })
    assert.ok(await batch.locator('[data-act=mcpDraft]').isVisible())
    assert.equal(await batch.locator('[data-act=mcpFields]').count(), 0)
    assert.ok((await find.innerText()).includes(description))
    assert.equal(await list.locator('img, a').count(), 0)
    assert.equal(await page.locator('#feed a.deep-link, #feed img[src=x]').count(), 0)
    assert.ok(await list.evaluate(fits))
    const prepare = find.locator('[data-act=mcpDraft]')
    const fields = find.locator('[data-act=mcpFields]')
    assert.ok(await fields.isVisible(), 'simple MCP schemas offer a local argument form')
    await mode('read')
    assert.equal(await prepare.isVisible(), false)
    assert.equal(await fields.isVisible(), false)
    await mode('ask')
    await draft.fill('Private draft')
    if (await prepare.isEnabled()) await prepare.click()
    assert.equal(await draft.inputValue(), 'Private draft')
    if (await fields.isEnabled()) await fields.click()
    assert.equal(await page.locator('dialog[open]').count(), 0)
    assert.equal(await draft.inputValue(), 'Private draft')
    await draft.fill('')
    await prepare.click()
    const command = await draft.inputValue()
    assert.match(command, /^\/mcp docs\/find\s+/)
    assert.deepEqual(JSON.parse(command.slice('/mcp docs/find'.length)), { query: '' })
    assert.equal(await page.locator('dialog[open]').count(), 0)
    assert.equal(calls.length, 4, 'preparing a catalog command must not send it')
    await draft.fill('')
    await tools.last().locator('[data-act=mcpDraft]').click()
    assert.equal(await draft.inputValue(), '/mcp docs/ping {}')
    await draft.fill('')
    const before = requests.length
    await checkMcpFields(page, fields, draft)
    assert.deepEqual(requests.slice(before), [], 'editing and preparing arguments must stay local')

    await checkMcpSearch(page, { draft, mode, requests, ru, messages, reload })

    const choice = '雪 "A" & <img src=x> ' + 'x'.repeat(80)
    const literal = ru ? 'Выберите' : 'Choose'
    messages[4].content = messages[5].content = JSON.stringify([
      { name: 'pick', description: '', inputSchema: { type: 'object', properties: {
        kind: { type: 'string', enum: ['plain', choice], default: 'plain' },
        scope: { type: 'string', enum: [literal, '— ' + literal, 'all'], default: 'all' },
      }, required: ['kind'] } },
      ...Object.entries(rawChoices).map(([name, values]) =>
        ({ name, description: '', inputSchema: { type: 'object', properties: { kind: { type: 'string', enum: values } } } })),
    ])
    await reload()
    await list.waitFor()
    const beforeChoices = requests.length
    await checkMcpChoices(page, tools, draft, choice, literal)
    assert.deepEqual(requests.slice(beforeChoices), [], 'choosing MCP arguments must stay local')
    messages[4].content = messages[5].content = catalog

    // A background report repaints the feed. Keep the form usable only
    // while its exact catalog, chat and tool permissions are still current.
    model.task = { ...model.task, status: 'running', completed: 0, updated: 2 }
    await reload()
    const form = page.locator('dialog[open] #mcpFields')
    const query = form.locator('textarea[name=field0]')
    await fields.click()
    await query.fill('Still editing')
    messages.push({ role: 'assistant', content: 'Another report', time: 5 })
    model.task = { ...model.task, completed: 1, updated: 3 }
    await page.locator('#feed').getByText('Another report', { exact: true }).waitFor()
    await form.locator('.primary').click()
    assert.equal(await draft.inputValue(), '/mcp docs/find {"query":"Still editing"}')
    await draft.fill('')
    await fields.click()
    await query.fill('Never retarget this input')
    const changed = catalog.replace('Search <img', 'Changed <img')
    messages[4].content = messages[5].content = changed
    model.task = { ...model.task, status: 'completed', completed: 2, updated: 4 }
    await find.filter({ hasText: 'Changed' }).waitFor()
    await form.locator('.primary').click()
    assert.ok((await form.locator('.hex-error').innerText()).trim())
    assert.equal(await draft.inputValue(), '')
    assert.equal(calls.length, 4)
    await page.keyboard.press('Escape')
    messages[4].content = messages[5].content = catalog
    messages.pop()
    // Neither an assistant imitation nor a call returning catalog-shaped
    // data can create another set of controls.
    messages.push(
      { role: 'assistant', content: '[]', time: 5 },
      { role: 'assistant', content: catalog, time: 5 },
      { role: 'user', local: true, content: '/mcp docs/ping {}', time: 6 },
      { role: 'action', content: JSON.stringify({ tool: 'mcp', path: 'docs/ping', input: '{}' }), time: 7 },
      { role: 'observation', content: catalog, time: 8 },
      { role: 'assistant', content: catalog, time: 9 },
    )
    await reload()
    await page.locator('#feed .mcp-result').waitFor()
    assert.equal(await page.locator('#feed .mcp-catalog').count(), 1)
    assert.equal(await page.locator('#feed [data-act=mcpFields]').count(), 1)
    assert.equal(await page.locator('#feed .mcp-result a, #feed .mcp-result button[data-act=mcpDraft]').count(), 0)
    user.role = 'operator'
    await reload()
    await draft.waitFor()
    assert.equal(await page.locator('[data-act=mcpDraft]').count(), 0)
    assert.equal(await page.locator('[data-act=mcpFields]').count(), 0)
    await click('[data-act=quickCommands]')
    assert.equal(await page.locator('#quick [data-id^=mcp]').count(), 0)
    await page.keyboard.press('Escape')
    await checkUnavailable()
    assert.equal(calls.length, 4)
    console.log('PASS  MCP discovery respects roles, preserves drafts and requires exact one-time review even with Full access')
  } finally {
    pending?.resolve()
    await page.unroute(base + '/api', handler)
    await page.setViewportSize(size)
  }
}
