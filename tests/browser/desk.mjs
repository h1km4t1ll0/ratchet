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
