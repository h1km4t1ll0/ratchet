import assert from 'node:assert/strict'
import { base, state, checkpoint } from './fixture.mjs'

export async function checkTaskDraft(page) {
  const size = page.viewportSize()
  const draft = page.locator('#compose textarea')
  const form = page.locator('dialog[open] #taskStart')
  const goal = form.locator('[name=prompt]')
  const copy = form.locator('button#taskDraft[type=button]')
  const start = form.locator('.primary')
  const autoResume = form.locator('input[type=checkbox][name=autoResume]')
  const badge = page.locator('.task-card .task-auto-resume')
  const config = { ...state.config }
  const original = '  Review this draft\n雪  '
  const starts = [], unexpected = []
  let task = null, hold
  const handler = async route => {
    const req = route.request().postDataJSON()
    const reply = data => route.fulfill({ json: { data } })
    if (req.op === 'state') return reply({ ...state, config, task, busy: !!task, sessions: [], jobs: [] })
    if (req.op === 'messages') return reply([])
    if (req.op === 'taskStatus') return reply(task)
    if (req.op === 'taskStart') {
      starts.push(req)
      if (starts.length === 1) return route.fulfill({ json: { error: 'Start refused' } })
      if (hold) await hold.promise
      task = { id: req.id, prompt: req.prompt, phases: req.phases, completed: 0, status: 'running',
        runId: 'e'.repeat(32), updated: Date.now(), error: '' }
      if (req.autoResume === 1) Object.assign(task, { autoResume: 1, parallelism: req.parallelism,
        callLimit: req.callLimit, callsUsed: 0, reviewState: 'requested', reviewKey: 'b'.repeat(32), repairs: 0 })
      return reply(task)
    }
    if (['chat', 'localTask', 'taskResume', 'taskStop'].includes(req.op)) unexpected.push(req.op)
    return route.fallback()
  }

  async function open(text, eligible) {
    await draft.fill(text)
    await page.locator('[data-act=quickCommands]').click()
    await page.locator('#quick [data-act=backgroundTask]').click()
    assert.equal(await goal.inputValue(), '')
    assert.equal(await copy.isVisible(), eligible, text)
    assert.ok(await start.isDisabled())
    await form.locator('.task-options > summary').click()
    assert.ok(await autoResume.isEnabled() && !await autoResume.isChecked())
  }
  async function cancel(text) {
    await page.keyboard.press('Escape')
    await form.waitFor({ state: 'hidden' })
    assert.equal(await draft.inputValue(), text)
  }

  await page.route(base + '/api', handler)
  try {
    await checkpoint(page)
    await page.setViewportSize({ width: 320, height: 640 })
    await page.goto(base + '/#/chats/task-draft')
    await page.reload()
    for (const text of ['', ' \n ', '/mcp docs/find {"query":"private"}', '  /read notes.txt', '/task private',
      'Count words: private', 'Convert 12 hours to minutes']) {
      await open(text, false)
      await cancel(text)
    }
    await page.locator('#feed [data-act=chatSchedule]').click()
    await open(original, false)
    await cancel(original)
    await page.locator('#intent [data-act=unsetMode]').click()
    await open(original, true)
    const ru = await page.evaluate(() => document.documentElement.lang === 'ru')
    assert.equal((await copy.innerText()).trim(), ru ? 'Вставить черновик' : 'Insert draft')
    await goal.fill('Already typed')
    assert.ok(await copy.isHidden())
    await goal.fill('')
    await copy.click()
    assert.equal(await goal.inputValue(), original)
    assert.ok(await goal.evaluate(el => document.activeElement === el))
    assert.ok(await start.isEnabled())
    assert.ok(await copy.isHidden())
    await autoResume.check()
    await cancel(original)
    assert.deepEqual(starts, [])

    await open(original, true)
    await copy.click()
    await autoResume.check()
    await start.click()
    await form.getByText('Start refused').waitFor()
    assert.ok(await autoResume.isChecked())
    assert.equal(await goal.inputValue(), original)
    await cancel(original)

    // At phone width all three options must be reachable without losing the source draft.
    config.provider = 'local'
    await checkpoint(page)
    await page.reload()
    await open(original, true)
    await copy.click()
    await goal.fill('Review both sources')
    await form.locator('[name=phases]').fill('4')
    await form.locator('[name=parallelism]').check()
    await form.locator('[name=review]').check()
    await autoResume.check()
    const title = await form.locator('#autoResumeTitle').innerText()
    assert.equal(title, ru ? 'Автоматически продолжать после перезапуска движка' : 'Auto-resume after an engine restart')
    assert.equal(await autoResume.getAttribute('aria-describedby'), 'autoResumeHint')
    const hint = await form.locator('#autoResumeHint').innerText()
    assert.match(hint, ru ? /не будет автоматически повторять/ : /won’t automatically retry/)
    assert.ok(await form.locator('.task-fields').evaluate(el => el.scrollWidth <= el.clientWidth))
    assert.ok(await start.evaluate(el => {
      const box = el.getBoundingClientRect()
      return box.top >= 0 && box.bottom <= innerHeight && box.right <= innerWidth
    }))
    await start.click()
    await badge.waitFor()
    assert.equal((await badge.textContent()).trim(), title)
    assert.equal(await badge.getAttribute('title'), hint)
    assert.equal(await draft.inputValue(), original)
    assert.ok(await page.locator('.task-card').evaluate(el => el.scrollWidth <= el.clientWidth))

    config.provider = state.config.provider
    await page.setViewportSize({ width: 1280, height: 800 })
    for (const scenario of ['unchanged', 'edited goal', 'new draft']) {
      task = null
      await checkpoint(page)
      await page.reload()
      await open(original, true)
      await copy.click()
      if (scenario === 'unchanged') {
        await autoResume.check()
        await autoResume.uncheck()
      }
      if (scenario === 'edited goal') await goal.fill('Revised goal')
      if (scenario === 'new draft') hold = Promise.withResolvers()
      const sent = page.waitForRequest(r => r.url() === base + '/api' && r.postDataJSON().op === 'taskStart')
      await start.click()
      await sent
      if (hold) {
        await draft.evaluate(el => {
          el.value = 'New private text'
          el.dispatchEvent(new Event('input', { bubbles: true }))
        })
        hold.resolve()
      }
      await page.locator('.task-card [data-act=taskStop]').waitFor()
      assert.equal(await badge.count(), 0)
      assert.equal(await page.locator('.task-card .task-usage').count(), 0, 'legacy tasks have no usage data')
      const expected = scenario === 'new draft' ? 'New private text' : scenario === 'edited goal' ? original : ''
      assert.equal(await draft.inputValue(), expected, scenario)
    }
    const plain = { op: 'taskStart', id: 'task-draft', prompt: original.trim(), phases: 3, callLimit: 3 * Number(config.steps) }
    assert.deepEqual(starts, [
      { ...plain, autoResume: 1 },
      { ...plain, prompt: 'Review both sources', phases: 4, callLimit: 4 * Number(config.steps),
        parallelism: 2, review: 1, autoResume: 1 },
      plain, { ...plain, prompt: 'Revised goal' }, plain,
    ])
    assert.deepEqual(unexpected, [])
    console.log('PASS  auto-resume requires explicit opt-in and works with paired phases and review on a phone')
    console.log('PASS  only a successful unchanged copied task clears the original draft')
  } finally {
    hold?.resolve()
    await page.unroute(base + '/api', handler)
    await page.setViewportSize(size)
  }
  await checkStartRecovery(page)
}

// Publishing a task and delivering its HTTP reply are separate events.
// The status read may find progress even if the launch reply never arrives.
async function checkStartRecovery(page) {
  const size = page.viewportSize()
  const id = 'task-draft', runId = 'c'.repeat(32)
  const command = '/task Check the release notes'
  const draft = page.locator('#compose textarea')
  const form = page.locator('dialog[open] #taskStart')
  const progress = form.locator('[role=status]')
  const open = progress.locator('[data-act=open]')
  const card = page.locator('#feed .task-card')
  const requests = []
  let task, scenario, release
  const handler = async route => {
    const req = route.request().postDataJSON()
    const reply = data => route.fulfill({ json: { data } })
    if (req.op === 'state') return reply({ ...state, task, busy: task?.status === 'running',
      sessions: [{ id, title: 'Review' }, { id: 'other', title: 'Other chat' }] })
    if (req.op === 'messages') return reply(!task || req.id !== id ? [] : [
      { role: 'user', taskRun: task.runId, phase: 1, phases: 3, content: task.prompt, time: 1 },
      { role: 'assistant', content: 'First saved report', time: 2 },
    ])
    if (req.op === 'taskStatus') return reply(task)
    if (!['taskStart', 'taskResume', 'taskStop', 'chat', 'stop'].includes(req.op)) return route.fallback()
    requests.push(req)
    if (req.op === 'taskStart') {
      const ack = { id, runId, prompt: req.prompt, phases: req.phases, completed: 0, status: 'running',
        callLimit: req.callLimit, callsUsed: 0, updated: 1, error: '' }
      task = { ...ack, completed: 1, callsUsed: 1, updated: 2 }
      if (scenario === 'different') task = { ...task, runId: 'd'.repeat(32), autoResume: 1 }
      if (scenario === 'lost') return route.abort('failed')
      if (scenario === 'stale') return reply({ ...ack, runId: 'b'.repeat(32), prompt: 'Old task in this chat' })
      await release.promise
      return reply(ack)
    }
    if (req.op === 'taskStop') task = { ...task, status: 'stopped', updated: 3 }
    return reply(task)
  }
  await page.route(base + '/api', handler)
  try {
    for (scenario of ['lost', 'stale', 'late', 'different']) {
      release = Promise.withResolvers()
      task = null
      requests.length = 0
      await checkpoint(page)
      await page.setViewportSize(scenario === 'lost' ? { width: 320, height: 640 } : { width: 1280, height: 800 })
      await page.reload()
      await draft.fill(command)
      await draft.press('Enter')
      await form.locator('.primary').click()
      if (scenario === 'different') {
        await card.locator('[data-act=taskStop]').waitFor()
        assert.ok(await form.isVisible() && await open.isHidden())
        await page.keyboard.press('Escape')
        await page.locator('#rail [data-id=other]').click()
        await page.waitForURL('**/#/chats/other')
        await draft.fill('Private draft in another chat')
      } else {
        await open.waitFor()
        assert.ok(await form.locator('[name=prompt]').isDisabled())
        assert.ok(await form.locator('[name=phases]').isDisabled())
        assert.ok(await form.locator('[name=autoResume]').isDisabled())
        assert.match(await progress.innerText(), /1\s*\/\s*3/)
        assert.ok(await open.isEnabled() && await form.evaluate(el => el.scrollWidth <= el.clientWidth))
        assert.equal(await form.locator('button.primary:not([type=button]):enabled').count(), 0)
        await open.click()
        await form.waitFor({ state: 'hidden' })
        await page.locator('[data-task-report="1"]').filter({ hasText: 'First saved report' }).waitFor()
        assert.equal(await draft.inputValue(), command)
        await card.locator('[data-act=taskStop]').click()
        await card.locator('[data-act=taskResume]').waitFor()
      }
      if (scenario === 'late' || scenario === 'different') {
        const late = page.waitForResponse(r => r.url() === base + '/api' && r.request().postDataJSON().op === 'taskStart')
        release.resolve()
        await (await late).finished()
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      }
      assert.equal(requests[0].op, 'taskStart')
      if (scenario === 'different') {
        assert.equal(await draft.inputValue(), 'Private draft in another chat')
        assert.equal(await card.count(), 0)
        assert.equal(requests.length, 1)
      } else {
        assert.equal(await draft.inputValue(), command)
        assert.equal(await card.getAttribute('data-status'), 'stopped')
        assert.deepEqual(requests.slice(1), [{ op: 'taskStop', runId, completed: 1 }])
      }
    }
    console.log('PASS  lost and delayed task starts expose progress without resubmitting, losing drafts or undoing Stop')
  } finally {
    release?.resolve()
    await page.unroute(base + '/api', handler)
    await page.setViewportSize(size)
  }
}
