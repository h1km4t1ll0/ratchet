import assert from 'node:assert/strict'
import { base, checkpoint, state } from './fixture.mjs'

export async function checkTaskSetup(page) {
  const size = page.viewportSize()
  const id = 'compact-setup', prompt = 'Compare the two options in this conversation.'
  const model = { ...state, busy: false, task: null, jobs: [], config: { ...state.config, steps: '6', provider: 'codex', tools: 'read' },
    sessions: [{ id, title: 'Choose an option' }] }
  const starts = []
  const handler = route => {
    const req = route.request().postDataJSON()
    const reply = data => route.fulfill({ json: { data } })
    if (req.op === 'state') return reply(model)
    if (req.op === 'messages' && req.id === id) return reply(model.task ? [
      { role: 'user', taskRun: model.task.runId, phase: 1, phases: 3, content: prompt, time: 1 },
      { role: 'assistant', content: 'First report', time: 2 },
    ] : [])
    if (req.op === 'taskStatus') return reply(model.task)
    if (['taskStart', 'taskResume', 'chat'].includes(req.op)) {
      starts.push(req)
      if (req.op === 'taskStart' && req.retryProvider === 1) {
        model.task = { id, runId: '4'.repeat(32), prompt, phases: 3, completed: 1, status: 'running', error: '',
          updated: 1, callLimit: 18, callsUsed: 1, autoResume: 1, intervalMinutes: 5, retryProvider: 1, providerRetries: 0 }
        return reply(model.task)
      }
      return route.fulfill({ json: { error: 'Test request received' } })
    }
    return route.fallback()
  }
  const draft = page.locator('#compose textarea')
  const form = page.locator('#taskStart')
  const limit = form.locator('[name=callLimit]')
  const phases = form.locator('[name=phases]')
  const options = form.locator('.task-options > summary')
  const minimum = form.locator('[data-budget=min]')
  const normal = form.locator('[data-budget=max]')
  const start = form.locator('.primary')
  const fits = async () => {
    assert.ok(await form.locator('.task-fields').evaluate(el => el.scrollWidth <= el.clientWidth))
    assert.ok(await start.evaluate(el => el.getBoundingClientRect().bottom <= innerHeight))
  }
  const open = async () => {
    await draft.fill('/task ' + prompt)
    await draft.press('Enter')
    await form.waitFor()
    assert.ok(await options.isVisible())
    assert.ok(await options.evaluate(el => getComputedStyle(el).display === 'flex' &&
      getComputedStyle(el, '::after').content === 'none'))
    assert.ok(await form.locator('[name=review]').isHidden())
    await fits()
  }
  await page.route(base + '/api', handler)
  try {
    await checkpoint(page)
    await page.setViewportSize({ width: 320, height: 640 })
    await page.goto(base + '/#/chats/' + id)
    await page.reload()
    await open()
    assert.equal(await limit.inputValue(), '18')
    await minimum.press('Enter')
    assert.equal(await limit.inputValue(), '3')
    assert.equal(await minimum.getAttribute('aria-pressed'), 'true')
    assert.ok(await form.locator('#minimumHint').isVisible())
    await form.locator('[data-step="phases:up"]').click()
    assert.equal(await phases.inputValue(), '4')
    assert.equal(await limit.inputValue(), '4')
    await options.press('Space')
    await form.locator('[name=review]').check()
    await form.locator('[name=inspect]').check()
    assert.equal(await limit.inputValue(), '6')
    await options.click()
    assert.match(await options.innerText(), /Review the final answer|Проверить итоговый ответ/)
    assert.match(await options.innerText(), /workspace file|файл/i)
    await fits()
    await normal.click()
    assert.equal(await limit.inputValue(), '24')
    await form.locator('[data-step="callLimit:down"]').click()
    assert.equal(await limit.inputValue(), '23')
    assert.equal(await normal.getAttribute('aria-pressed'), 'false')
    await limit.fill('7')
    await phases.fill('12')
    assert.equal(await limit.inputValue(), '7')
    assert.ok(await start.isDisabled())
    await minimum.click()
    assert.equal(await limit.inputValue(), '14')
    assert.ok(await start.isEnabled())
    await page.keyboard.press('Escape')
    await page.setViewportSize({ width: 1220, height: 800 })
    await open()
    assert.equal(await limit.inputValue(), '18')
    assert.equal(await normal.getAttribute('aria-pressed'), 'true')
    await minimum.click()
    await form.locator('[data-step="phases:down"]').click()
    assert.equal(await limit.inputValue(), '2')
    assert.ok(await form.locator('[data-step="phases:down"]').isDisabled())
    assert.deepEqual(starts, [])
    await start.click()
    await form.getByText('Test request received').waitFor()
    assert.deepEqual(starts, [{ op: 'taskStart', id, prompt, phases: 2, callLimit: 2 }])
    await page.keyboard.press('Escape')
    assert.equal(await draft.inputValue(), '/task ' + prompt)
    await page.setViewportSize({ width: 320, height: 640 })
    await open()
    await options.click()
    await form.locator('button[data-choice=intervalMinutes]').click()
    await form.locator('[data-choice=intervalMinutes] [role=option][data-index="2"]').click()
    await form.locator('[name=autoResume]').check()
    await form.locator('[name=retryProvider]').check()
    const title = await form.locator('#providerRetryTitle').innerText()
    await options.click()
    assert.ok((await options.innerText()).includes(title))
    await fits()
    await start.click()
    const card = page.locator('#feed .task-card')
    await card.waitFor()
    assert.deepEqual(starts[1], { op: 'taskStart', id, prompt, phases: 3, callLimit: 18,
      intervalMinutes: 5, autoResume: 1, retryProvider: 1 })
    const time = card.locator('.task-waiting-phase time')
    const deadline = Date.now() + 60_000
    Object.assign(model.task, { updated: 2, waitingForProvider: 1, providerRetryAt: deadline, providerRetries: 1 })
    await time.waitFor()
    assert.equal(await time.getAttribute('datetime'), new Date(deadline).toISOString())
    assert.match(await card.locator('.task-waiting-phase').innerText(), /1\/3/)
    assert.ok(await card.evaluate(el => el.scrollWidth <= el.clientWidth))
    delete model.task.waitingForProvider
    await time.waitFor({ state: 'detached' })
    assert.equal(starts.length, 2)
    console.log('PASS  provider retries require explicit consent and show the next retry on the existing task card')
    console.log('PASS  compact task setup keeps active permissions visible, respects manual caps and sends the selected minimum only on Start')
  } finally {
    await page.unroute(base + '/api', handler)
    await page.setViewportSize(size)
  }
}
