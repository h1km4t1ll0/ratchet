import assert from 'node:assert/strict'
import { base, checkpoint, state } from './fixture.mjs'

export async function checkDesk(page) {
  const size = page.viewportSize()
  const origin = page.url()
  const language = await page.evaluate(() => localStorage.getItem('ratchet.language'))
  const task = { id: 'release', runId: 'desk-1', prompt: 'Review the next release', phases: 4, completed: 1,
    outline: ['Identify changes', 'Review the interface', 'Check the Rattle contracts', 'Report blockers'],
    parallelism: 2, partner: 3, error: '', status: 'running', updated: 1, callLimit: 16, callsUsed: 3,
    meteredCalls: 3, reportedTokens: 1493 }
  let active = true, count = 0, role = 'admin'
  const handler = async route => {
    const req = route.request().postDataJSON()
    const reply = data => route.fulfill({ json: { data } })
    if (req.op === 'me') return reply({ username: 'admin', tenant: 'default', role, authenticated: true })
    if (req.op === 'state') return reply({ ...state, config: { ...state.config, provider: 'codex', tools: 'read,mcp' },
      mcpServers: ['docs', '../not-an-alias'], task: active ? task : null })
    if (req.op === 'taskStatus') return reply(active ? task : null)
    if (req.op === 'mcpCatalog') {
      assert.deepEqual(req, { op: 'mcpCatalog', id: 'docs' })
      count++
      return reply(JSON.stringify([{ name: 'find', description: 'Search <img data-probe> by name',
        inputSchema: { type: 'object', required: ['query'] } }]))
    }
    return route.fallback()
  }
  const desk = page.locator('#desk')
  const go = section => page.goto(base + '/?fixture=desk#/' + section)
  await page.route(base + '/api', handler)
  try {
    await page.evaluate(() => localStorage.setItem('ratchet.language', 'en'))
    await page.setViewportSize({ width: 1280, height: 900 })
    await checkpoint(page)
    await go('missions')
    await page.reload()
    await desk.locator('progress').waitFor()
    assert.equal(await page.locator('#top [data-act=refresh],#desk [data-act=refresh]').count(), 1)
    assert.equal(await desk.locator('.desk-plan li').count(), 4)
    assert.equal(await desk.locator('.desk-plan .current').count(), 2)
    assert.equal(await desk.locator('.desk-plan [aria-current=step]').count(), 1)
    assert.equal(await desk.locator('.desk-status time').getAttribute('datetime'), new Date(task.updated).toISOString())
    assert.equal(await desk.locator('progress').getAttribute('value'), '1')
    assert((await desk.innerText()).includes('3 / 16'))
    assert.equal(await desk.locator('[data-launch]').count(), 0)
    await desk.locator('a[href="#/chats/release"]').click()
    await page.locator('#compose').waitFor()
    active = false
    await page.locator('#rail [data-id=missions]').click()
    await desk.locator('[data-launch]').click()
    await page.locator('#taskStart').waitFor()
    await page.keyboard.press('Escape')
    assert.equal(await page.locator('#rail .agent-nav').evaluate(el => el.open), false)
    assert(await page.locator('#rail [data-id=evolve]').isVisible())
    await checkMissionHistory(page)
    await page.locator('#rail [data-id=computer]').click()
    await desk.locator('[data-catalog=docs]').waitFor()
    assert.equal(await desk.locator('[data-catalog]').count(), 1)
    assert.equal(count, 0)
    await desk.locator('[data-catalog]').click()
    await desk.locator('summary').click()
    assert.equal(count, 1)
    assert((await desk.innerText()).includes('Search <img data-probe> by name'))
    assert.equal(await desk.locator('[data-probe]').count(), 0)
    assert.equal(await desk.locator('code').textContent(), 'query')
    await page.setViewportSize({ width: 320, height: 690 })
    assert(await desk.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
    await desk.locator('[data-launch=computer]').click()
    await page.locator('.devices').waitFor()
    await page.keyboard.press('Escape')
    role = 'operator'
    await go('computer')
    await page.reload()
    await page.locator('#filter').waitFor()
    assert.equal(await page.locator('#desk,#rail [data-id=computer],#rail [data-id=missions]').count(), 0)
    console.log('PASS  mission progress, chat launch, approved device setup and read-only MCP catalog')
  } finally {
    await page.unroute(base + '/api', handler)
    await page.setViewportSize(size)
    await page.evaluate(value => value === null ? localStorage.removeItem('ratchet.language') : localStorage.setItem('ratchet.language', value), language)
    await page.goto(origin)
    await page.reload()
  }
}

async function checkMissionHistory(page) {
  const sessions = [{ id: 'other', title: 'Other chat' }, { id: 'archive', title: 'Archive <img data-probe>' }]
  const phase = (run, n, time, goal, answer) => [
    { role: 'user', taskRun: run, phase: n, phases: 2, taskAttempt: run + n, time, content: goal },
    { role: 'assistant', taskReport: run, base: n - 1, attempt: run + n, time: time + 1, content: answer },
  ]
  const latest = phase('beta-run', 2, 30, 'Phase 2 of 2', 'Exact final answer')
  const rows = [
    ...phase('alpha-run', 1, 10, 'Inventory draft', 'Partial answer'),
    ...phase('beta-run', 1, 20, 'Audit <img data-probe>', 'Earlier answer'),
    ...latest,
    ...phase('bad-run', 1, 40, 'Unconfirmed draft', 'Unconfirmed answer'),
  ]
  rows.at(-1).attempt = 'different'
  const reads = []
  const hold = Promise.withResolvers()
  const handler = async route => {
    const req = route.request().postDataJSON()
    const reply = data => route.fulfill({ json: { data } })
    if (req.op === 'state') return reply({ ...state, config: { ...state.config, provider: 'codex' }, sessions, task: null })
    if (req.op !== 'messages') return route.fallback()
    reads.push(req.id)
    if (req.id === 'archive') return reply(rows)
    await hold.promise
    return reply(phase('old-run', 1, 5, 'Stale mission', 'Wrong chat'))
  }
  const history = page.locator('#desk .desk-history')
  const chat = history.locator('select[data-desk-chat]')
  const load = history.locator('button[data-load-reports]')
  const search = history.locator('input[data-search-missions]')
  const final = history.locator('input[type=checkbox][data-final-reports]')
  const open = history.locator('button[data-open-report]')
  const target = page.locator('#feed .msg[tabindex="-1"]:focus')
  await page.route(base + '/api', handler)
  try {
    await page.locator('#rail [data-id=missions]').click()
    await chat.selectOption('other')
    assert.deepEqual(reads, [])
    const pending = page.waitForRequest(r => r.url() === base + '/api' && r.postDataJSON().op === 'messages')
    await load.press('Enter')
    const request = await pending
    await chat.selectOption('archive')
    assert.deepEqual(reads, ['other'])
    await load.click()
    await open.nth(1).waitFor()
    hold.resolve()
    await (await request.response()).finished()
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    assert.equal(await open.count(), 2)
    assert.match(await open.first().innerText(), /Audit <img data-probe>/)
    assert.doesNotMatch(await history.innerText(), /Stale mission|Unconfirmed draft/)
    assert.equal(await history.locator('[data-probe]').count(), 0)
    const size = page.viewportSize()
    await page.setViewportSize({ width: 320, height: 690 })
    assert.ok(await history.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth))
    await search.fill('aUDIT')
    assert.match(await open.innerText(), /Audit/)
    assert.equal(await open.count(), 1)
    assert.ok(await search.evaluate(el => el === document.activeElement))
    await search.fill('ALPHA-RUN')
    assert.match(await history.innerText(), /Inventory draft/)
    assert.equal(await open.count(), 1)
    await final.press('Space')
    assert.equal(await open.count(), 0)
    await search.fill('')
    assert.equal(await open.count(), 1)
    assert.match(await open.innerText(), /Audit/)
    await page.setViewportSize(size)
    await chat.selectOption('other')
    assert.equal(await open.count(), 0)
    await chat.selectOption('archive')
    assert.deepEqual(reads, ['other', 'archive'])
    await load.click()
    await open.nth(1).waitFor()

    // Old index 5 now points to the earlier reply. Resolve the saved attempt again.
    rows.unshift({ role: 'user', content: 'Prior question', time: 1 }, { role: 'assistant', content: 'Prior reply', time: 2 })
    await open.first().press('Enter')
    await target.waitFor()
    assert.equal(new URL(page.url()).hash, '#/chats/archive')
    assert.match(await target.innerText(), /Exact final answer/)
    await page.locator('#rail [data-id=missions]').click()
    await chat.selectOption('archive')
    await load.click()
    await open.nth(1).waitFor()
    // A replacement can have the same run, phase, time, index and text.
    latest[0].taskAttempt = latest[1].attempt = 'replacement'
    await open.first().click()
    await page.locator('#toast', { hasText: 'Report no longer available in this chat.' }).waitFor()
    assert.equal(await target.count(), 0)
    assert.deepEqual(reads, ['other', 'archive', 'archive', 'archive', 'archive', 'archive'])
    console.log('PASS  mission history ignores late reads, filters reports and rechecks the exact reply in chat')
  } finally {
    hold.resolve()
    await page.unroute(base + '/api', handler)
  }
}
