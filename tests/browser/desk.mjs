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
    await page.locator('#feed .task-card[data-run=desk-1]:focus').waitFor()
    active = false
    await page.locator('#rail [data-id=missions]').click()
    await desk.locator('[data-launch]').click()
    await page.locator('#taskStart').waitFor()
    await page.keyboard.press('Escape')
    assert.equal(await page.locator('#rail .agent-nav').evaluate(el => el.open), false)
    assert(await page.locator('#rail [data-id=evolve]').isVisible())
    await checkSupervision(page)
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
    await checkpoint(page)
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
  const sessions = [{ id: 'other', title: 'Other chat' }, { id: 'archive', title: 'Archive <img data-probe>' },
    { id: 'bulk', title: 'Release reviews' }]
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
    if (req.id === 'bulk') return reply(Array.from({ length: 129 }, (_, n) =>
      phase('review-' + n, 1, n * 2 + 1, 'Check release ' + n, 'Draft ' + n)).flat())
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
    await chat.selectOption('bulk')
    await load.click()
    await open.nth(127).waitFor()
    assert.equal(await open.count(), 128)
    assert.match(await open.first().innerText(), /Check release 128/)
    await search.fill('Check release 0')
    assert.equal(await open.count(), 0)
    assert.match(await history.innerText(), /No matches/)
    await search.fill('review-127')
    assert.match(await open.innerText(), /Check release 127/)
    await chat.selectOption('archive')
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
    // A newer phase in the same run must not steal an earlier report link.
    rows.push(...phase('alpha-run', 2, 50, 'Phase 2 of 2', 'New final answer'))
    await open.nth(1).press('Enter')
    await target.waitFor()
    assert.match(await target.innerText(), /Partial answer/)
    await page.locator('#rail [data-id=missions]').click()
    await chat.selectOption('archive')
    await load.click()
    await open.nth(1).waitFor()
    // A replacement can have the same run, phase, time, index and text.
    latest[0].taskAttempt = latest[1].attempt = 'replacement'
    await open.nth(1).click()
    await page.locator('#toast', { hasText: 'Report no longer available in this chat.' }).waitFor()
    assert.equal(await target.count(), 0)
    assert.deepEqual(reads, ['other', 'archive', 'bulk', ...Array(6).fill('archive')])
    console.log('PASS  mission history ignores late reads, filters reports and rechecks the exact reply in chat')
  } finally {
    hold.resolve()
    await page.unroute(base + '/api', handler)
  }
}

async function checkSupervision(page) {
  const size = page.viewportSize()
  const id = 'desk-watch', runId = 'c'.repeat(32)
  const prompt = 'Assess rollout risks'
  const outline = ['Gather evidence', 'Check the interface', 'Review <img data-probe>', 'Summarize']
  const work = { id, runId, prompt, outline, status: 'running', phases: 4, completed: 1, updated: 1000, error: '',
    parallelism: 2, partner: 3, callsUsed: 3, callLimit: 8, meteredCalls: 2, reportedTokens: 1493,
    phaseUsage: [{ callsUsed: 1, meteredCalls: 1, reportedTokens: 800 },
      { callsUsed: 1, meteredCalls: 0, reportedTokens: 0 }, { callsUsed: 1, meteredCalls: 1, reportedTokens: 693 },
      { callsUsed: 0, meteredCalls: 0, reportedTokens: 0 }] }
  const rows = [1, 2, 3, 4].flatMap(n => [
    { role: 'user', taskRun: runId, phase: n, phases: 4, content: n === 1 ? prompt : 'Phase ' + n + ' of 4',
      time: n * 2, taskAttempt: 'attempt-' + n },
    { role: 'assistant', taskReport: runId, base: n - 1, attempt: 'attempt-' + n, time: n * 2 + 1, content: 'Evidence ' + n },
  ])
  let task = work, offline = false
  const changes = []
  const handler = route => {
    const req = route.request().postDataJSON()
    const reply = data => route.fulfill({ json: { data } })
    if (req.op === 'state') return reply({ ...state, config: { ...state.config, provider: 'codex' }, task, sessions: [], jobs: [] })
    if (req.op === 'taskStatus') return offline ? route.fulfill({ status: 503, json: { data: null } }) : reply(task)
    if (req.op === 'messages' && req.id === id) return reply(rows)
    if (['taskStart', 'taskResume', 'taskStop', 'chat', 'stop'].includes(req.op)) {
      changes.push(req.op)
      return reply(null)
    }
    return route.fallback()
  }
  const desk = page.locator('#desk')
  const go = () => page.locator('#rail [data-id=missions]').click()
  const refresh = () => page.locator('#top [data-act=refresh]').click()
  const poll = () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  const run = desk.locator('.desk-run')
  const plan = run.locator('.desk-plan')
  const search = desk.locator('[data-search-missions]')
  const report = run.locator('[data-desk-target=report]')
  const review = run.locator('[data-desk-target=review]')
  const progress = run.locator('progress')
  await page.route(base + '/api', handler)
  try {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await go()
    await run.waitFor()
    assert.match(await run.innerText(), /1,493 \(2 \/ 3\)/)
    assert.match(await run.innerText(), /Fractions show how many attempts reported tokens/)
    assert.equal(await run.locator('[data-probe]').count(), 0)
    assert.match(await plan.locator('li').first().innerText(), /Attempts 1/)
    assert.equal(await desk.locator('[data-desk-chat]').inputValue(), id)
    await desk.locator('[data-load-reports]').press('Enter')
    // An appended reply without its matching checkpoint is not a finished task.
    await desk.locator('[data-open-report]').waitFor()
    assert.match(await desk.locator('[data-open-report]').innerText(), /Phase 1 \/ 4/)
    await page.setViewportSize({ width: 320, height: 610 })
    await search.fill('rollout')
    const before = await search.evaluate(el => el.getBoundingClientRect().top)
    const meter = await progress.elementHandle()
    task = { ...work, partner: undefined, staged: 3, updated: 2000 }
    await poll()
    await plan.locator('.staged').waitFor()
    assert.equal(await plan.locator('.done').count(), 1)
    assert.equal(await plan.locator('.current').count(), 1)
    assert.equal(await progress.getAttribute('value'), '1')
    assert.ok(await meter.evaluate(el => el.isConnected))
    assert.ok(await search.evaluate(el => document.activeElement === el))
    assert.ok(Math.abs(before - await search.evaluate(el => el.getBoundingClientRect().top)) < 2)
    assert.equal(await search.inputValue(), 'rollout')
    assert.ok(await desk.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && !el.getAnimations({ subtree: true }).length))
    await report.focus()
    task = { ...task, staged: undefined, waitingForWorkspace: 1, completed: 3, updated: 3000 }
    await poll()
    await run.locator('.task-waiting-workspace').waitFor()
    assert.equal(await plan.locator('.current').count(), 0)
    assert.equal(await progress.getAttribute('value'), '3')
    assert.ok(await report.evaluate(el => document.activeElement === el))
    const waiting = task
    // A delayed status must not roll the visible count back to an older checkpoint.
    task = work
    const late = page.waitForResponse(r => r.url() === base + '/api' && r.request().postDataJSON().op === 'taskStatus')
    await poll()
    await (await late).finished()
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    assert.equal(await progress.getAttribute('value'), '3')
    task = { ...waiting, waitingForWorkspace: undefined, waitingForProvider: 1,
      retryProvider: 1, providerRetries: 2, providerRetryAt: 60000, updated: 3200 }
    await poll()
    await run.locator('.task-waiting-phase').waitFor()
    assert.match(await run.innerText(), /Next provider retry · 2\/3/)
    assert.equal(await run.locator('.task-waiting-phase time').getAttribute('datetime'), new Date(60000).toISOString())
    task = { ...waiting, waitingForWorkspace: undefined, waitingForCodex: 1, updated: 3400 }
    await poll()
    await run.locator('.task-waiting-codex').waitFor()
    assert.equal(await run.getAttribute('data-tone'), 'blocked')
    assert.equal(await plan.locator('.current').count(), 0)
    offline = true
    await poll()
    await run.locator('.desk-outage:visible').waitFor()
    assert.equal(await progress.getAttribute('value'), '3')
    assert.equal(await desk.locator('[data-launch]').count(), 0)
    offline = false
    task = { ...waiting, waitingForWorkspace: undefined, status: 'interrupted', reviewState: 'checking',
      reviewKey: 'first', updated: 4000, error: 'Check the reply <img data-probe>' }
    await poll()
    await desk.locator('[data-tone=paused]').waitFor()
    assert.match(await run.innerText(), /Check the last chat reply before resuming/)
    assert.equal(await run.locator('[data-probe]').count(), 0)
    assert.ok(await run.locator('.desk-outage').isHidden())
    await review.press('Enter')
    await page.locator('#feed .task-card .task-review:focus').waitFor()
    assert.equal(new URL(page.url()).hash, '#/chats/' + id)
    assert.equal(await page.locator('[data-act=taskResume]').count(), 1)
    await page.setViewportSize(size)

    task = { ...task, callsUsed: 8, reviewState: 'repairing', status: 'failed', updated: 5000 }
    await go()
    await desk.locator('[data-tone=blocked]').waitFor()
    assert.match(await run.innerText(), /Too few attempts left to finish/)
    task = { ...task, reviewState: 'approved', reviewKey: 'latest', error: '', updated: 6000 }
    await refresh()
    await desk.locator('[data-tone=paused]').waitFor()
    assert.match(await run.innerText(), /Resume posts the saved answer without calling the model/)
    task = { ...task, reviewKey: 'replaced' }
    await review.press('Enter')
    await page.locator('#toast', { hasText: 'Background task changed.' }).waitFor()
    assert.equal(await page.locator('.task-review:focus').count(), 0)

    task = { ...task, completed: 4, status: 'completed', updated: 7000 }
    await go()
    await desk.locator('[data-tone=done]').waitFor()
    assert.match(await report.innerText(), /View result/)
    await report.press('Enter')
    await page.locator('#feed [data-task-report="4"]:focus').waitFor()
    await go()
    await report.waitFor()
    rows.at(-1).attempt = 'another-attempt'
    await report.press('Enter')
    await page.locator('#toast', { hasText: 'Report no longer available in this chat.' }).waitFor()
    assert.equal(await page.locator('#feed [data-task-report]:focus').count(), 0)

    task = { ...work, runId: 'missing-chat', partner: undefined, status: 'failed', error: 'Task chat no longer exists.',
      meteredCalls: 9, reportedTokens: '<img data-probe>', updated: 8000 }
    await go()
    await desk.locator('[data-tone=blocked]').waitFor()
    assert.match(await run.innerText(), /Task cannot be resumed/)
    assert.equal(await run.locator('[data-desk-target]').count(), 0)
    assert.doesNotMatch(await run.innerText(), /Resume in chat|Reported tokens/)
    assert.match(await run.innerText(), /3 \/ 8/)
    assert.equal(await desk.locator('[data-probe]').count(), 0)
    task = { ...work, completed: 8, updated: 9000 }
    await refresh()
    await desk.getByText('Task updates unavailable. Retrying…', { exact: true }).waitFor()
    assert.equal(await desk.locator('[data-launch], [data-desk-target], progress').count(), 0)
    assert.deepEqual(changes, [])
    console.log('PASS  mission checkpoints preserve focus, distinguish staging and waits, and verify review and report targets')
  } finally {
    await page.unroute(base + '/api', handler)
    await page.emulateMedia({ reducedMotion: null })
    await page.setViewportSize(size)
  }
}
