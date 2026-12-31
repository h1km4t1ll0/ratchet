import assert from 'node:assert/strict'
import { base, state, checkpoint } from './fixture.mjs'

async function checkResumeCards(page) {
  const failures = await page.evaluate(async () => {
    const { taskCard } = await import('/chat/tasks.js')
    const { tr } = await import('/i18n.js')
    const task = { id: 'check', runId: 'a'.repeat(32), prompt: 'Check the source', status: 'interrupted',
      completed: 2, phases: 3, updated: 1, error: '', callLimit: 6, callsUsed: 3 }
    const approved = { ...task, reviewState: 'approved', reviewKey: 'b'.repeat(32),
      reviewNote: 'Both sources agree.', repairs: 0, callsUsed: 6 }
    const publication = tr('Resume posts the saved answer without calling the model.')
    const card = document.createElement('template')
    const failures = []
    function check(name, checkpoint, resume = false, publish = false) {
      card.innerHTML = taskCard(checkpoint, new Map())
      const button = card.content.querySelector('[data-act=taskResume]')
      if (!!button !== resume || card.content.textContent.includes(publication) !== publish) failures.push(name)
    }
    check('ordinary checkpoint', task, true)
    check('approved with no attempts left', approved, true, true)
    check('deleted chat', { ...approved, error: 'Task chat no longer exists.' })
    check('orphan review key', { ...task, reviewKey: approved.reviewKey })
    check('unknown review', { ...task, reviewState: 'unknown', reviewKey: approved.reviewKey })
    check('early approval', { ...approved, completed: 1 })
    check('missing review key', { ...approved, reviewKey: undefined })
    check('partial budget', { ...task, callsUsed: undefined })
    check('invalid budget', { ...task, callsUsed: -1 })
    return failures
  })
  assert.deepEqual(failures, [], 'Resume and publication guidance must agree with the checkpoint')
}

export async function checkTaskReview(page) {
  const id = 'task-review', runId = 'c'.repeat(32), prompt = 'Compare both sources'
  const model = { ...state, config: { ...state.config, steps: '1' }, task: null, busy: false,
    sessions: [{ id, title: 'Review' }], jobs: [] }
  const note = '<img src=x> [link](#/settings) "evidence" ' + 'x'.repeat(120)
  const requests = []
  let delayed, reads = 0
  let release = Promise.withResolvers()
  function update(reviewState, key, changes = {}) {
    model.task = { ...model.task, reviewState, reviewKey: key.repeat(32), ...changes }
    model.busy = model.task.status === 'running'
  }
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
    if (req.op === 'messages') {
      reads++
      const task = model.task
      return reply(Array.from({ length: task?.completed ?? 0 }, (_, i) => [
        { role: 'user', phase: i + 1, phases: task.phases, content: task.prompt, taskRun: task.runId, time: 1 },
        { role: 'assistant', content: i === 2 ? 'Published answer' : 'Evidence ' + i, time: 2 },
      ]).flat())
    }
    if (!['taskStart', 'taskResume', 'taskStop', 'chat'].includes(req.op)) return route.fallback()
    requests.push(req)
    if (req.op === 'taskStart') {
      if (req.runId) return route.fulfill({ json: { error: 'Start refused' } })
      update('requested', '1', { id, runId, prompt, phases: 3, completed: 2, status: 'running', error: '',
        updated: 1, callLimit: req.callLimit, callsUsed: 2, repairs: 0, inspect: req.inspect })
    } else if (req.op === 'taskStop') {
      update('repairing', '4', { status: 'stopped' })
    } else if (req.op === 'taskResume') {
      if (model.task.reviewState === 'approved') update('approved', '7', { status: 'completed', completed: 3 })
      else update('checking', '5', { status: 'running', repairs: 1, callsUsed: 5 })
    }
    return reply(model.task)
  }
  const draft = page.locator('#compose textarea')
  const form = page.locator('dialog[open] #taskStart')
  const review = form.locator('input[type=checkbox][name=review]')
  const inspect = form.locator('input[type=checkbox][name=inspect]')
  const phases = form.locator('[name=phases]')
  const limit = form.locator('[name=callLimit]')
  const bounds = () => limit.evaluate(el => [el.min, el.max, el.value])
  const start = form.locator('.primary')
  const actionsVisible = () => start.evaluate(el => {
    const box = el.getBoundingClientRect()
    const dialog = el.closest('dialog').getBoundingClientRect()
    return box.bottom <= dialog.bottom && box.top >= dialog.top && box.bottom <= innerHeight
  })
  const card = page.locator('#feed .task-card')
  const panel = card.locator('.task-review')
  const stage = name => card.locator('.task-review[data-review-state="' + name + '"]')
  const resume = card.locator('[data-act=taskResume]')
  const stop = card.locator('[data-act=taskStop]')
  const reports = card.locator('.task-reports [data-act=taskReport]')
  const reopen = page.locator('#rail .recent [data-act=open].active')
  const fits = box => box.evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth)
  const open = async () => {
    await draft.fill('/task ' + prompt)
    await draft.press('Enter')
    await form.waitFor()
    await form.locator('.task-options > summary').click()
  }
  const holdEarlierCheck = async () => {
    const previous = await draft.elementHandle()
    release = Promise.withResolvers()
    delayed = { ...model }
    await Promise.all([
      page.waitForRequest(r => r.url() === base + '/api' && r.postDataJSON().op === 'state'),
      reopen.click(),
    ])
    return async () => {
      release.resolve()
      await previous.waitForElementState('hidden')
      await previous.dispose()
    }
  }
  const size = page.viewportSize()
  await page.route(base + '/api', handler)
  try {
    await checkpoint(page)
    await page.goto(base + '/#/chats/' + id)
    await page.reload()
    await checkResumeCards(page)
    await open()
    assert.ok(await review.isDisabled() && !await review.isChecked())
    await page.keyboard.press('Escape')
    model.config.steps = '3'
    model.config.tools = 'list,skill'
    await checkpoint(page)
    await page.reload()
    await open()
    await review.check()
    assert.ok(await inspect.isVisible() && await inspect.isDisabled() && !await inspect.isChecked())
    await page.keyboard.press('Escape')
    model.config.tools = 'list,read'
    await checkpoint(page)
    await page.reload()
    await page.setViewportSize({ width: 320, height: 640 })
    await open()
    assert.ok(await review.isEnabled() && !await review.isChecked())
    assert.ok(await inspect.isHidden())
    assert.ok(await actionsVisible(), 'The user can always reach Start task on a phone')
    const ru = await page.evaluate(() => document.documentElement.lang === 'ru')
    assert.equal(await form.locator('#reviewTitle').innerText(), ru ? 'Проверить итоговый ответ' : 'Review the final answer')
    await limit.fill('3')
    await review.check()
    assert.deepEqual(await bounds(), ['4', '9', '3'])
    assert.ok(await start.isDisabled())
    assert.ok(await inspect.isEnabled() && !await inspect.isChecked())
    await inspect.check()
    await review.uncheck()
    assert.ok(await inspect.isHidden() && !await inspect.isChecked())
    assert.deepEqual(await bounds(), ['3', '9', '3'])
    assert.ok(await start.isEnabled())
    await review.check()
    await phases.fill('4')
    assert.deepEqual(await bounds(), ['5', '12', '3'])
    await phases.fill('3')
    await limit.fill('6')
    assert.ok(await fits(form) && await start.isEnabled())
    await start.click()
    await stage('requested').waitFor()
    await reports.nth(1).waitFor()
    assert.deepEqual(requests, [{ op: 'taskStart', id, prompt, phases: 3, callLimit: 6, review: 1 }])
    await draft.fill('Private next question')
    // Missions focuses this panel when opening a review in chat.
    const focusedReview = await panel.elementHandle()
    await focusedReview.evaluate(el => { el.tabIndex = -1; el.focus({ preventScroll: true }) })
    update('checking', '2', { callsUsed: 3 })
    await stage('checking').waitFor()
    assert.ok(await focusedReview.evaluate(el => el === document.activeElement), 'A review poll must preserve focus')
    await focusedReview.dispose()
    const firstCheck = await panel.locator('strong').innerText()
    const before = reads
    await stop.focus()
    model.task = { ...model.task, meteredCalls: 2, reportedTokens: 42 }
    await card.locator('.task-usage', { hasText: '42' }).waitFor()
    assert.ok(await stop.evaluate(el => el === document.activeElement))
    assert.equal(reads, before)

    // A delayed navigation snapshot must not undo newer feedback at the same timestamp.
    await page.setViewportSize({ width: 1280, height: 800 })
    const showEarlierCheck = await holdEarlierCheck()
    update('repairing', '3', { callsUsed: 4, reviewNote: note })
    await stage('repairing').waitFor()
    await showEarlierCheck()
    assert.equal(await stage('repairing').count(), 1)
    await page.setViewportSize({ width: 320, height: 640 })
    assert.ok((await panel.textContent()).includes(note))
    assert.equal(await panel.locator('img, a').count(), 0)
    assert.ok(await fits(panel) && await fits(card))
    assert.equal(await reports.count(), 2)
    await stop.click()
    await resume.waitFor()
    assert.deepEqual(requests[1], { op: 'taskStop', runId, completed: 2 })
    await resume.click()
    await stage('checking').waitFor()
    assert.deepEqual(requests[2], { op: 'taskResume', runId, completed: 2, reviewKey: '4'.repeat(32) })
    assert.notEqual(await panel.locator('strong').innerText(), firstCheck)
    update('approved', '6', { status: 'interrupted', callsUsed: 6, reviewNote: 'Both sources agree.' })
    await stage('approved').waitFor()
    assert.ok(await resume.isVisible())
    assert.match(await panel.innerText(), ru ? /без запроса к модели/ : /without calling the model/)
    assert.ok(await fits(card))
    assert.equal(await reports.count(), 2)
    assert.equal(await page.getByText('Published answer', { exact: true }).count(), 0)
    const result = card.getByRole('button', { name: ru ? 'Открыть результат' : 'View result', exact: true })
    assert.equal(await result.count(), 0, 'Approval alone is not a published result')
    await resume.click()
    await reports.nth(2).waitFor()
    assert.doesNotMatch(await panel.innerText(), /без запроса к модели|without calling the model/)
    assert.deepEqual(requests[3], { op: 'taskResume', runId, completed: 2, reviewKey: '6'.repeat(32) })
    assert.equal(await draft.inputValue(), 'Private next question')
    assert.equal(await card.getAttribute('data-status'), 'completed')
    assert.equal(await result.getAttribute('data-id'), '3')
    assert.ok(await fits(result))
    await result.press('Enter')
    const final = page.locator('#feed .msg[data-task-report="3"]:focus')
    assert.match(await final.innerText(), /Published answer/)
    await final.locator('[data-act=taskOverview]').press('Enter')
    assert.ok(await card.evaluate(el => document.activeElement === el))
    assert.equal(await draft.inputValue(), 'Private next question')
    assert.equal(requests.length, 4)

    await page.setViewportSize({ width: 1280, height: 800 })
    for (const [phase, separator] of [['approved', '\u2028'], ['repairing', '\u2029']]) {
      const title = 'Legacy ' + phase
      update(phase, '8', { status: 'interrupted', prompt: title, completed: 2, callsUsed: 4, repairs: 0,
        runId: (phase === 'approved' ? 'a' : 'b').repeat(32), reviewNote: 'Saved' + separator + 'reason' })
      await reopen.click()
      await card.locator('.task-goal', { hasText: title }).waitFor()
      assert.equal(await resume.count(), 0)
      assert.match(await panel.innerText(), ru ? /Запустите новую задачу/ : /Start a new task/)
      assert.doesNotMatch(await panel.innerText(), /без запроса к модели|without calling the model/)
    }
    for (const [i, [stateName, remaining, canResume, staged]] of [
      ['requested', 2, false, 3], ['requested', 3, true, 3],
      ['requested', 1, false], ['requested', 2, true], ['checking', 0, false], ['checking', 1, true],
      ['repairing', 1, false], ['repairing', 2, true], ['rejected', 3, false],
    ].entries()) {
      const title = 'Paused ' + i
      update(stateName, '9', { status: 'failed', completed: staged ? 1 : 2, phases: staged ? 4 : 3, staged,
        parallelism: staged ? 2 : 1, repairs: 0, prompt: title, callsUsed: 6 - remaining,
        runId: String(i).repeat(32), reviewNote: ['repairing', 'rejected'].includes(stateName) ? note : '',
        error: stateName === 'rejected' ? 'The final review did not pass.' : '' })
      await reopen.click()
      await card.locator('.task-goal', { hasText: title }).waitFor()
      assert.equal(await resume.isVisible(), canResume, title)
      assert.equal(await card.locator('.task-budget-warning').isVisible(), !canResume && stateName !== 'rejected')
    }
    assert.ok(await stage('rejected').isVisible())
    assert.ok(!(await card.innerHTML()).includes(model.task.reviewKey))
    await open()
    assert.ok(await form.locator('.task-warning').isVisible())
    assert.ok(await actionsVisible(), 'Keep the action visible next to the replacement warning')
    await start.click()
    await form.getByText('Start refused').waitFor()
    assert.deepEqual(requests.slice(4), [{ op: 'taskStart', id, prompt, phases: 3, callLimit: 9,
      runId: model.task.runId, completed: 2, reviewKey: model.task.reviewKey }])
    await page.keyboard.press('Escape')
    assert.equal(await draft.inputValue(), '/task ' + prompt)
    console.log('PASS  model review is optional, respects budgets, preserves feedback and publishes only on approval')

    model.task = null
    await checkpoint(page)
    await page.reload()
    await page.setViewportSize({ width: 320, height: 640 })
    await open()
    await review.check()
    await limit.fill('4')
    assert.ok(await start.isEnabled())
    await inspect.check()
    assert.deepEqual(await bounds(), ['5', '9', '4'])
    assert.ok(await start.isDisabled(), 'Opting in must not increase a custom budget')
    await limit.fill('5')
    await phases.fill('4')
    assert.deepEqual(await bounds(), ['6', '12', '5'])
    await phases.fill('3')
    assert.ok(await start.isEnabled() && await actionsVisible() && await fits(form))
    await start.click()
    await stage('requested').waitFor()
    await reports.nth(1).waitFor()
    assert.deepEqual(requests.slice(5), [{ op: 'taskStart', id, prompt, phases: 3, callLimit: 5, review: 1, inspect: 1 }])
    update('checking', '2', { callsUsed: 4 })
    await stage('checking').waitFor()
    const source = panel.locator('.task-source')
    assert.equal(await source.count(), 0)
    await draft.fill('Keep this draft')
    const reviewPath = 'src/<img src=x>' + 'x'.repeat(120) + '.rt'
    await page.setViewportSize({ width: 1280, height: 800 })
    const showBeforeSource = await holdEarlierCheck()
    // Both snapshots have the same phase, timestamp, call count and review state.
    update('checking', '3', { reviewPath, reviewPage: '7' })
    await source.waitFor()
    await showBeforeSource()
    assert.equal(await source.count(), 1, 'A stale first check cannot erase the selected source')
    assert.ok((await source.textContent()).includes(reviewPath))
    assert.match(await source.innerText(), /7/)
    assert.equal(await panel.locator('img, a').count(), 0)
    assert.equal(await draft.inputValue(), 'Keep this draft')
    await page.setViewportSize({ width: 320, height: 640 })
    assert.ok(await fits(panel) && await fits(card))
    assert.equal(await reports.count(), 2)
    update('approved', '4', { status: 'completed', completed: 3, callsUsed: 5, reviewNote: 'Checked the source.' })
    await reports.nth(2).waitFor()
    assert.ok((await source.textContent()).includes(reviewPath))
    console.log('PASS  a reviewer needs read permission, consent and budget to inspect a source shown across refreshes')
  } finally {
    release.resolve()
    await page.unroute(base + '/api', handler)
    await page.setViewportSize(size)
  }
}
