import assert from 'node:assert/strict'
import { base, state, checkpoint } from './fixture.mjs'

export async function checkTaskDraft(page) {
  const size = page.viewportSize()
  const draft = page.locator('#compose textarea')
  const form = page.locator('dialog[open] #taskStart')
  const goal = form.locator('[name=prompt]')
  const copy = form.locator('button#taskDraft[type=button]')
  const start = form.locator('.primary')
  const original = '  Review this draft\n雪  '
  const starts = [], limits = [], unexpected = []
  let task = null, hold
  const handler = async route => {
    const req = route.request().postDataJSON()
    const reply = data => route.fulfill({ json: { data } })
    if (req.op === 'state') return reply({ ...state, task, busy: !!task, sessions: [], jobs: [] })
    if (req.op === 'messages') return reply([])
    if (req.op === 'taskStatus') return reply(task)
    if (req.op === 'taskStart') {
      starts.push(req.prompt)
      limits.push(req.callLimit)
      if (starts.length === 1) return route.fulfill({ json: { error: 'Start refused' } })
      if (hold) await hold.promise
      task = { id: req.id, prompt: req.prompt, phases: req.phases, completed: 0, status: 'running',
        runId: 'e'.repeat(32), updated: Date.now(), error: '' }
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
    await cancel(original)
    assert.deepEqual(starts, [])

    await open(original, true)
    await copy.click()
    await start.click()
    await form.getByText('Start refused').waitFor()
    assert.equal(await goal.inputValue(), original)
    await cancel(original)

    await page.setViewportSize({ width: 1280, height: 800 })
    for (const scenario of ['unchanged', 'edited goal', 'new draft']) {
      task = null
      await checkpoint(page)
      await page.reload()
      await open(original, true)
      await copy.click()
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
      assert.equal(await page.locator('.task-card .task-usage').count(), 0, 'legacy tasks have no usage data')
      const expected = scenario === 'new draft' ? 'New private text' : scenario === 'edited goal' ? original : ''
      assert.equal(await draft.inputValue(), expected, scenario)
    }
    assert.deepEqual(starts, [original.trim(), original.trim(), 'Revised goal', original.trim()])
    assert.deepEqual(limits, starts.map(() => 3 * Number(state.config.steps)))
    assert.deepEqual(unexpected, [])
    console.log('PASS  only a successful unchanged copied task clears the original draft')
  } finally {
    hold?.resolve()
    await page.unroute(base + '/api', handler)
    await page.setViewportSize(size)
  }
}
