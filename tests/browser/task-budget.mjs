import assert from 'node:assert/strict'
import { base, state, checkpoint } from './fixture.mjs'
import { openEmptyChat } from '../composer.mjs'
import { checkTaskReview } from './task-review.mjs'
import { checkTaskMeasurements } from './task-measurements.mjs'
import { checkTaskInterval } from './task-interval.mjs'

// A workspace wait can begin and end between two writes of the same checkpoint.
async function checkWorkspaceWait(model, card, draft) {
  const task = model.task
  const label = card.locator('[role=status] b')
  const stop = card.locator('[data-act=taskStop]')
  const ru = await card.evaluate(el => el.ownerDocument.documentElement.lang === 'ru')
  const working = ru ? 'В работе' : 'Working'
  const waiting = ru ? 'Ждём, пока освободится рабочее пространство' : 'Waiting for the workspace'
  assert.equal(await label.innerText(), working)
  await draft.fill('Keep this question')
  await draft.evaluate(el => el.setSelectionRange(5, 9, 'backward'))
  for (const [snapshot, text] of [[{ ...task, waitingForWorkspace: 1 }, waiting], [task, working]]) {
    model.task = snapshot
    await label.filter({ hasText: text }).waitFor()
    assert.equal(await label.innerText(), text)
    assert.ok(await stop.isVisible() && await stop.isEnabled())
    assert.ok(await card.evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth))
    assert.deepEqual(await card.locator('progress').evaluate(el => [el.value, el.max]), [task.completed, task.phases])
    assert.deepEqual(await draft.evaluate(el => [el.value, el === document.activeElement,
      el.selectionStart, el.selectionEnd, el.selectionDirection]), ['Keep this question', true, 5, 9, 'backward'])
  }
}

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
    await form.locator('.task-options > summary').click()
    assert.ok(await form.locator('[name=parallelism]').isHidden(), 'MLX is serial')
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
    await checkWorkspaceWait(model, card, draft)

    // Neither the phase nor its timestamp changes as the provider reports usage.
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
  await checkPairs(page)
  await checkPhaseUsage(page)
  await checkTaskReview(page)
  await checkTaskInterval(page)
}

// Parallel work can spend attempts before its report is published. There
// need not be an outline, and a delayed state read can predate a receipt.
async function checkPhaseUsage(page) {
  const id = 'phase-usage', runId = 'c'.repeat(32)
  const usage = (callsUsed, meteredCalls = 0, reportedTokens = 0) => ({ callsUsed, meteredCalls, reportedTokens })
  const initial = { id, runId, phases: 4, completed: 1, prompt: 'Check the manual', updated: 1, status: 'running',
    parallelism: 2, partner: 3, error: '', callLimit: 12, reviewState: 'requested', reviewKey: 'b'.repeat(32),
    ...usage(4, 2, 27), phaseUsage: [usage(2, 1, 12), usage(1), usage(1, 1, 15), usage(0)] }
  const model = { ...state, busy: true, jobs: [], sessions: [{ id, title: 'Review' }], task: initial }
  const changes = []
  const release = Promise.withResolvers()
  let delayed, reads = 0
  const handler = async route => {
    const req = route.request().postDataJSON()
    const reply = data => route.fulfill({ json: { data } })
    if (req.op === 'state' && delayed) {
      const snapshot = delayed
      delayed = undefined
      await release.promise
      return reply(snapshot)
    }
    if (req.op === 'state') return reply(model)
    if (req.op === 'taskStatus') return reply(model.task)
    if (req.op === 'messages' && req.id === id) {
      reads++
      const { completed, runId, prompt } = model.task
      return reply(Array.from({ length: completed }, (_, n) => [
        { role: 'user', taskRun: runId, phase: n + 1, phases: 4, content: prompt, time: 1 },
        { role: 'assistant', content: 'Evidence '.repeat(100), time: 2 },
      ]).flat())
    }
    if (['taskStart', 'taskResume', 'taskStop', 'stop', 'chat'].includes(req.op)) changes.push(req)
    return route.fallback()
  }
  const size = page.viewportSize()
  const draft = page.locator('#compose textarea')
  const card = page.locator('#feed .task-card')
  const totals = card.locator('.task-usage')
  const details = card.locator('details.phase-usage')
  const summary = details.locator('summary')
  const rows = details.locator('tbody tr')
  const values = () => rows.evaluateAll(items => items.map(row => [...row.cells].map(cell => cell.textContent.trim())))
  const reopen = page.locator('#rail .recent [data-act=open].active')
  await page.route(base + '/api', handler)
  try {
    await checkpoint(page)
    await page.setViewportSize({ width: 320, height: 640 })
    await page.goto(base + '/#/chats/' + id)
    await page.reload()
    await checkTaskMeasurements(card, initial)
    await draft.fill('Question for later')
    await summary.waitFor()
    assert.ok(await details.locator('table').isHidden())
    assert.match(await totals.innerText(), /27 \(2 \/ 4\)/)
    assert.equal(await card.locator('.task-outline').count(), 0)
    const before = reads
    await summary.press('Enter')
    assert.deepEqual(await values(), [['1', '2', '12 (1 / 2)'], ['2', '1', '— (0 / 1)'], ['3', '1', '15']])
    assert.equal(await details.locator('small').count(), 1)
    assert.ok(await card.locator('details, table, td, th').evaluateAll(nodes =>
      nodes.every(el => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth)))
    // Measure the receipt update after the chat's entrance animation settles.
    const top = await summary.evaluate(async el => {
      await Promise.all(el.closest('#feed').getAnimations().map(animation => animation.finished))
      el.scrollIntoView({ block: 'center' })
      return el.getBoundingClientRect().top
    })
    const latest = { ...initial, ...usage(5, 3, 43),
      phaseUsage: [usage(2, 1, 12), usage(2, 1, 16), usage(1, 1, 15), usage(0)] }
    model.task = latest
    await rows.nth(1).filter({ hasText: '16' }).waitFor()
    assert.equal(reads, before)
    assert.ok(await summary.evaluate(el => el === document.activeElement))
    assert.ok(Math.abs(await summary.evaluate(el => el.getBoundingClientRect().top) - top) <= 1)
    assert.deepEqual((await values())[1], ['2', '2', '16 (1 / 2)'])

    await page.setViewportSize({ width: 1280, height: 800 })
    const previous = await draft.elementHandle()
    delayed = { ...model }
    await Promise.all([
      page.waitForRequest(r => r.url() === base + '/api' && r.postDataJSON().op === 'state'),
      reopen.click(),
    ])
    model.task = { ...latest, ...usage(5, 4, 64),
      phaseUsage: [usage(2, 1, 12), usage(2, 2, 37), usage(1, 1, 15), usage(0)] }
    await rows.nth(1).filter({ hasText: '37' }).waitFor()
    release.resolve()
    await previous.waitForElementState('hidden')
    await previous.dispose()
    assert.match(await totals.innerText(), /64 \(4 \/ 5\)/)
    await summary.click()
    assert.deepEqual((await values())[1], ['2', '2', '37'])

    model.busy = false
    model.task = { ...model.task, status: 'interrupted', partner: undefined, staged: 3, updated: 2 }
    await card.locator('[data-act=taskResume]').waitFor()
    assert.ok(await details.locator('table').isVisible())
    assert.ok(await summary.evaluate(el => el === document.activeElement))
    assert.equal(await draft.inputValue(), 'Question for later')
    const settled = { ...model.task, completed: 4, status: 'completed', staged: undefined,
      reviewState: 'approved', repairs: 1, updated: 3, ...usage(9, 8, 193),
      phaseUsage: [...model.task.phaseUsage.slice(0, 3), usage(4, 4, 129)] }
    async function show(task) {
      model.task = task
      await reopen.click()
      await card.locator('.task-goal', { hasText: task.prompt }).waitFor()
    }
    await show({ ...settled, prompt: 'Final review' })
    await summary.click()
    assert.deepEqual((await values())[3], ['4', '4', '129'])
    assert.equal(await details.locator('small').count(), 2)
    const outline = ['Collect sources', 'Review the code', '<img data-invalid>', 'Verify and summarize']
    await show({ ...settled, prompt: 'Check the release', outline })
    await summary.click()
    assert.deepEqual((await values())[3], ['4 · Verify and summarize', '4', '129'])
    assert.equal((await values())[2][0], '3 · <img data-invalid>')
    assert.equal(await card.locator('[data-invalid]').count(), 0)
    await page.setViewportSize({ width: 320, height: 640 })
    assert.ok(await details.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
    await page.setViewportSize({ width: 1280, height: 800 })
    await show({ ...settled, prompt: 'Incomplete plan', outline: outline.slice(1) })
    await summary.click()
    assert.equal((await values())[0][0], '1')
    await show({ ...initial, runId: 'd'.repeat(32), status: 'stopped', prompt: 'No provider data', partner: undefined,
      ...usage(4), phaseUsage: [usage(2), usage(1), usage(1), usage(0)] })
    await summary.click()
    assert.deepEqual(await values(), [['1', '2'], ['2', '1'], ['3', '1']])

    const [first, ...rest] = settled.phaseUsage
    for (const [i, phaseUsage] of [undefined, 'invalid', rest, [null, ...rest], [{ callsUsed: 2 }, ...rest],
      [usage(2, 1, 13), ...rest], [usage(2, 0, 12), ...rest], [usage(2, 3, 12), ...rest],
      [{ ...first, callsUsed: 2.5 }, ...rest], [{ ...first, reportedTokens: '<img data-invalid>' }, ...rest]].entries()) {
      await show({ ...settled, prompt: 'Invalid usage ' + i, phaseUsage })
      assert.equal(await details.count(), 0)
      assert.match(await totals.innerText(), /193 \(8 \/ 9\)/)
      assert.equal(await card.locator('[data-invalid]').count(), 0)
    }
    assert.deepEqual(changes, [])
    console.log('PASS  per-phase attempts keep reported token coverage, focus and newer receipts across polls')
  } finally {
    release.resolve()
    await page.unroute(base + '/api', handler)
    await page.setViewportSize(size)
  }
}

async function checkPairs(page) {
  const model = { ...state, config: { ...state.config }, task: null, busy: false, sessions: [], jobs: [] }
  const prompt = 'Check the manual and release notes'
  const runId = 'a'.repeat(32)
  const outline = ['Collect sources', 'Review the manual', 'Review release notes', 'Verify']
  const requests = []
  const deliverState = Promise.withResolvers()
  let delayed
  const handler = async route => {
    const req = route.request().postDataJSON()
    const reply = data => route.fulfill({ json: { data } })
    if (req.op === 'state' && delayed) {
      const snapshot = delayed
      delayed = undefined
      await deliverState.promise
      return reply(snapshot)
    }
    if (req.op === 'state') return reply(model)
    if (req.op === 'taskStatus') return reply(model.task)
    if (req.op === 'messages') return reply(outline.slice(0, model.task?.completed ?? 0).flatMap((content, i) => [
      { role: 'user', taskRun: runId, phases: 4, phase: i + 1, content: prompt, time: 1 },
      { role: 'assistant', content, time: 2 },
    ]))
    if (!['taskStart', 'taskResume', 'taskStop', 'chat'].includes(req.op)) return route.fallback()
    requests.push(req)
    if (req.op === 'taskStart') {
      if (requests.length === 1 || req.runId) return route.fulfill({ json: { error: 'Start refused' } })
      model.busy = true
      model.task = { id: req.id, prompt, runId, phases: 4, completed: 1, status: 'running', error: '', updated: 1,
        callLimit: 5, callsUsed: 3, parallelism: 2, outline, dependencies: [[], [1], [1], [1, 2, 3]] }
    } else if (req.op === 'taskResume') {
      model.busy = true
      model.task = { ...model.task, status: 'running', completed: 2, callsUsed: 4, updated: 3 }
    }
    return reply(model.task)
  }
  const form = page.locator('dialog[open] #taskStart')
  const phases = form.locator('[name=phases]')
  const pair = form.locator('input[type=checkbox][name=parallelism]')
  const draft = page.locator('#compose textarea')
  const card = page.locator('.task-card')
  const plan = card.locator('.task-outline')
  const reports = card.locator('.task-reports [data-act=taskReport]')
  const size = page.viewportSize()
  await page.route(base + '/api', handler)
  try {
    await page.setViewportSize({ width: 1280, height: 800 })
    for (const provider of ['relay', 'offline', 'openai', 'deepseek', 'openrouter', 'codex', 'local']) {
      model.config.provider = provider
      await openEmptyChat(page, selector => page.locator(selector).click())
      if (provider === 'local') await page.setViewportSize({ width: 320, height: 640 })
      await draft.fill('/task ' + prompt)
      await draft.press('Enter')
      if (provider === 'offline') {
        await page.locator('dialog[open] [data-act=picker]').waitFor()
        assert.ok(await form.isHidden())
      } else {
        await phases.waitFor()
        await form.locator('.task-options > summary').click()
        assert.equal(await pair.isVisible(), provider !== 'relay', provider)
        if (provider !== 'relay') {
          assert.ok(await pair.isDisabled())
          assert.match(await pair.evaluate(el => el.labels[0].innerText), /4–12/)
        }
        const fieldTop = () => phases.evaluate(el => el.closest('dialog').offsetTop + el.offsetTop)
        const top = await fieldTop()
        await phases.fill('4')
        assert.equal(await pair.isVisible(), provider !== 'relay', provider)
        if (provider !== 'relay') {
          assert.ok(!await pair.isChecked())
          assert.equal(await fieldTop(), top)
        }
        if (provider === 'openai') {
          await pair.check()
          await pair.uncheck()
          await form.locator('.primary').click()
          await form.getByText('Start refused').waitFor()
          assert.ok(!Object.hasOwn(requests[0], 'parallelism'))
        }
        if (provider === 'local') break
      }
      await page.keyboard.press('Escape')
    }
    await pair.check()
    const ru = await page.evaluate(() => document.documentElement.lang === 'ru')
    assert.equal(await pair.evaluate(el => el.labels[0].querySelector('.grow > span').innerText.trim()),
      ru ? 'Выполнять независимые этапы парами' : 'Run independent phases in pairs')
    await phases.fill('3')
    assert.ok(await pair.isVisible() && await pair.isDisabled())
    await phases.fill('4')
    assert.equal(await form.locator('#taskRange').evaluate(el => {
      const range = document.createRange()
      range.selectNodeContents(el)
      return range.getClientRects().length
    }), 1, 'keep the numeric range together at 320px')
    assert.ok(!await pair.isChecked())
    await pair.check()
    await form.locator('[name=callLimit]').fill('5')
    await form.locator('.primary').click()
    await reports.first().waitFor()
    assert.deepEqual(requests[1], { op: 'taskStart', id: new URL(page.url()).hash.split('/').pop(),
      prompt, phases: 4, callLimit: 5, parallelism: 2 })
    await plan.locator('summary').click()
    await page.setViewportSize({ width: 1280, height: 800 })
    await checkWorkspaceWait(model, card, draft)
    assert.ok(await plan.locator('ol').isVisible())
    assert.equal(await reports.count(), 1)
    await page.setViewportSize({ width: 320, height: 640 })
    console.log('PASS  workspace waits preserve Stop, progress and draft selection at startup and between phases')

    // Both updates share the checkpoint and timestamp. The staged report is still private.
    model.task = { ...model.task, partner: 3 }
    await plan.locator('li:nth-child(3) .task-partner').waitFor()
    assert.match(await card.locator('[role=status]').innerText(), /2 \+ 3/)
    assert.ok(await draft.evaluate(el => el === document.activeElement))

    // Reopen this chat while a poll saves the sibling. The first usable
    // replacement must show the saved reply without waiting for another poll.
    await page.setViewportSize({ width: 1280, height: 800 })
    const previous = await draft.elementHandle()
    delayed = { ...model }
    await Promise.all([
      page.waitForRequest(r => r.url() === base + '/api' && r.postDataJSON().op === 'state'),
      page.locator('#rail .recent [data-act=open].active').click(),
    ])
    model.task = { ...model.task, partner: undefined, staged: 3, meteredCalls: 2, reportedTokens: 24 }
    await plan.locator('li:nth-child(3) .task-staged').waitFor()
    deliverState.resolve()
    await previous.waitForElementState('hidden')
    await previous.dispose()
    assert.equal(await plan.locator('li:nth-child(3) .task-staged').count(), 1)
    await page.setViewportSize({ width: 320, height: 640 })
    await plan.locator('summary').click()
    assert.ok((await card.locator('[role=status]').innerText()).includes(
      ru ? 'Отчёт сохранён и ждёт публикации' : 'Report saved, waiting to publish'))
    assert.equal(await plan.locator('.task-partner').count(), 0)
    assert.equal(await card.locator('progress').getAttribute('value'), '1')
    assert.equal(await reports.count(), 1)
    assert.ok(await card.evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth))
    assert.equal(await draft.inputValue(), 'Keep this question')
    model.busy = false
    model.task = { ...model.task, status: 'interrupted', updated: 2 }
    const resume = card.locator('[data-act=taskResume]')
    await resume.waitFor()
    assert.ok(await plan.locator('.task-staged').isVisible())
    assert.equal(await card.locator('.task-budget-warning').count(), 0)
    await draft.fill('/task Replace the paused task')
    await draft.press('Enter')
    const warning = form.locator('.task-warning')
    await warning.waitFor()
    assert.match(await warning.innerText(), ru ? /удалит неопубликованный отчёт/ : /discards the unpublished report/)
    await form.locator('.primary').click()
    await form.getByText('Start refused').waitFor()
    assert.equal(requests[2].staged, 3)
    assert.equal(requests[2].runId, runId)
    assert.equal(requests[2].completed, 1)
    await page.keyboard.press('Escape')
    assert.equal(await draft.inputValue(), '/task Replace the paused task')
    await draft.fill('Keep this question')
    await resume.click()
    await reports.nth(1).waitFor()
    assert.deepEqual(requests[3], { op: 'taskResume', runId, completed: 1 })
    assert.ok(await plan.locator('li:nth-child(3) .task-staged').isVisible())
    assert.equal(await plan.locator('li[aria-current=step]').count(), 0)
    model.task = { ...model.task, staged: undefined, completed: 3, updated: 4 }
    await reports.nth(2).waitFor()
    assert.equal(await plan.locator('.task-staged').count(), 0)
    assert.equal(await plan.locator('li[aria-current=step] > span').innerText(), outline[3])
    model.busy = false
    model.task = { ...model.task, status: 'completed', completed: 4, callsUsed: 5, updated: 5 }
    await reports.nth(3).waitFor()
    assert.equal(await draft.inputValue(), 'Keep this question')
    assert.equal(requests.length, 4)
    console.log('PASS  paired phases require opt-in and saved reports preserve the remaining attempt budget')
  } finally {
    deliverState.resolve()
    await page.unroute(base + '/api', handler)
    await page.setViewportSize(size)
  }
}
