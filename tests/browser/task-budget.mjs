import assert from 'node:assert/strict'
import { base, state, checkpoint } from './fixture.mjs'

export async function checkTaskBudget(page) {
  const id = 'task-budget', runId = '6'.repeat(32), prompt = 'Review the latest changes'
  const model = { ...state, config: { ...state.config, steps: '6' }, busy: false, task: null, jobs: [], sessions: [] }
  const changes = []
  const deliverStop = Promise.withResolvers()
  let reads = 0
  const handler = async route => {
    const req = route.request().postDataJSON()
    const reply = data => route.fulfill({ json: { data } })
    if (req.op === 'state') return reply(model)
    if (req.op === 'taskStatus') return reply(model.task)
    if (req.op === 'messages') {
      if (req.id !== id || !model.task) return reply([])
      reads++
      return reply([{ role: 'user', taskRun: runId, phase: 1, phases: 4, content: prompt, time: 1 }])
    }
    if (!['taskStart', 'taskResume', 'taskStop', 'stop', 'chat'].includes(req.op)) return route.fallback()
    changes.push(req)
    if (req.op === 'taskStart') {
      model.busy = true
      model.task = { id, runId: model.task ? '7'.repeat(32) : runId, status: 'running', phases: req.phases,
        prompt: req.prompt, completed: 0, updated: 1, error: '', callLimit: req.callLimit,
        callsUsed: 0, meteredCalls: 0, reportedTokens: 0 }
    } else if (req.op === 'taskStop') {
      // The worker has settled its last attempt before Stop's reply arrives.
      const snapshot = { ...model.task, status: 'stopping', callsUsed: 5, updated: 2 }
      model.busy = false
      model.task = { ...snapshot, status: 'stopped', meteredCalls: 4, reportedTokens: 256, updated: 3 }
      await deliverStop.promise
      return reply(snapshot)
    }
    return reply(model.task)
  }

  const size = page.viewportSize()
  const draft = page.locator('#compose textarea')
  const form = page.locator('dialog[open] #taskStart')
  const phases = form.locator('[name=phases]')
  const limit = form.locator('input[name=callLimit]')
  const start = form.locator('.primary')
  const card = page.locator('#feed .task-card')
  const usage = card.locator('.task-usage')
  const stop = card.locator('[data-act=taskStop]')
  const fits = box => box.evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth)
  const bounds = () => limit.evaluate(el => [el.min, el.max, el.value])
  await page.route(base + '/api', handler)
  try {
    await checkpoint(page)
    await page.setViewportSize({ width: 320, height: 640 })
    await page.goto(base + '/#/chats/' + id)
    await page.reload()
    await draft.fill('/task ' + prompt)
    await draft.press('Enter')
    assert.deepEqual(await bounds(), ['3', '18', '18'])
    await phases.fill('4')
    assert.deepEqual(await bounds(), ['4', '24', '24'])
    assert.ok(await start.isEnabled() && await fits(form))
    for (const invalid of ['', '3', '4.5', '25']) {
      await limit.fill(invalid)
      assert.ok(await start.isDisabled(), 'invalid attempt limit ' + invalid)
    }
    await limit.fill('4')
    assert.ok(await start.isEnabled())
    await phases.fill('5')
    assert.deepEqual(await bounds(), ['5', '30', '4'])
    assert.ok(await start.isDisabled())
    await limit.fill('5')
    await phases.fill('4')
    assert.deepEqual(await bounds(), ['4', '24', '5'])
    assert.deepEqual(changes, [])
    await start.click()
    await page.locator('#feed .task-phase').waitFor()
    assert.deepEqual(changes, [{ op: 'taskStart', id, prompt, phases: 4, callLimit: 5 }])
    assert.match(await usage.innerText(), /0 \/ 5/)
    const initialReads = reads

    // Neither the phase nor its timestamp changes as the provider reports usage.
    await draft.fill('Keep this question')
    model.task = { ...model.task, callsUsed: 3, meteredCalls: 2, reportedTokens: 128 }
    await usage.filter({ hasText: /128 \(2 \/ 3\)/ }).waitFor()
    assert.match(await usage.innerText(), /3 \/ 5/)
    assert.ok(await fits(usage) && await fits(card))
    assert.ok(await draft.evaluate(el => el === document.activeElement))
    await stop.focus()
    model.task = { ...model.task, meteredCalls: 3, reportedTokens: 192 }
    await usage.filter({ hasText: '192' }).waitFor()
    assert.ok(await stop.evaluate(el => el === document.activeElement))
    assert.equal(reads, initialReads)
    await stop.click()
    await card.locator('.task-budget-warning').waitFor()
    const late = page.waitForResponse(r => r.url() === base + '/api' && r.request().postDataJSON().op === 'taskStop')
    deliverStop.resolve()
    await (await late).finished()
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    assert.equal(await card.getAttribute('data-status'), 'stopped')
    assert.match(await usage.innerText(), /5 \/ 5/)
    assert.match(await usage.innerText(), /256 \(4 \/ 5\)/)
    assert.equal(await card.locator('[data-act=taskResume]').count(), 0)
    assert.ok(await fits(card))
    assert.equal(await draft.inputValue(), 'Keep this question')

    await page.setViewportSize({ width: 1280, height: 800 })
    await draft.fill('/task Start fresh')
    await draft.press('Enter')
    await form.locator('.task-warning').waitFor()
    assert.deepEqual(await bounds(), ['3', '18', '18'])
    await start.click()
    await stop.waitFor()
    assert.deepEqual(changes.slice(1), [
      { op: 'taskStop', runId, completed: 0 },
      { op: 'taskStart', id, prompt: 'Start fresh', phases: 3, callLimit: 18, runId, completed: 0 },
    ])
    assert.match(await usage.innerText(), /0 \/ 18/)
    assert.equal(await card.locator('.task-budget-warning').count(), 0)
    model.busy = false
    model.task = { ...model.task, status: 'interrupted', callsUsed: 1, updated: 4 }
    await card.locator('[data-act=taskResume]').waitFor()
    assert.match(await usage.innerText(), /1 \/ 18/)
    console.log('PASS  task limits follow phases, usage preserves focus and an exhausted run requires reviewed replacement')
  } finally {
    deliverStop.resolve()
    await page.unroute(base + '/api', handler)
    await page.setViewportSize(size)
  }
}
