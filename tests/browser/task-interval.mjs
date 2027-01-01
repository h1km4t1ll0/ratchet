import assert from 'node:assert/strict'
import { base, checkpoint, state } from './fixture.mjs'

export async function checkTaskInterval(page) {
  const id = 'task-interval', runId = 'd'.repeat(32), prompt = 'Compare three samples of the build log'
  const model = { ...state, config: { ...state.config, provider: 'codex', steps: '4' },
    task: null, busy: false, sessions: [{ id, title: 'Build log' }], jobs: [] }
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
    if (req.op === 'messages') {
      reads++
      return reply(Array.from({ length: model.task?.completed ?? 0 }, (_, i) => [
        { role: 'user', taskRun: runId, phase: i + 1, phases: 4, content: prompt, time: 1 },
        { role: 'assistant', content: 'Report ' + (i + 1), time: 2 },
      ]).flat())
    }
    if (!['taskStart', 'taskResume', 'taskStop', 'stop', 'chat'].includes(req.op)) return route.fallback()
    changes.push(req)
    if (req.op === 'taskStart') {
      model.task = { id, runId, prompt, phases: req.phases, completed: 1, status: 'running', error: '',
        updated: 1, callLimit: req.callLimit, callsUsed: 1, intervalMinutes: req.intervalMinutes,
        nextPhaseAt: Date.now() + 17 * 60000, waitingForPhase: 1 }
    } else if (req.op === 'taskStop') {
      model.task = { ...model.task, status: 'stopped', updated: 2, waitingForPhase: undefined }
    } else if (req.op === 'taskResume') {
      model.task = { ...model.task, status: 'running', updated: 3, waitingForPhase: 1 }
    }
    return reply(model.task)
  }
  const size = page.viewportSize()
  const draft = page.locator('#compose textarea')
  const form = page.locator('dialog[open] #taskStart')
  const phases = form.locator('[name=phases]')
  const limit = form.locator('[name=callLimit]')
  const pair = form.locator('[name=parallelism]')
  const interval = form.locator('select[name=intervalMinutes]')
  const picker = form.locator('button[data-choice=intervalMinutes]')
  const custom = form.locator('input[name=customInterval]')
  const wait = form.locator('#taskWait')
  const start = form.locator('.primary')
  const card = page.locator('#feed .task-card')
  const label = card.locator('[role=status] b')
  const time = label.locator('.task-waiting-phase time')
  const reports = card.locator('.task-reports [data-act=taskReport]')
  const stop = card.locator('[data-act=taskStop]')
  const fits = box => box.evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth)
  const choose = async value => {
    const index = await interval.evaluate((el, v) => Array.from(el.options).findIndex(option => option.value === v), value)
    assert.ok(index >= 0, 'Missing interval choice ' + value)
    await picker.click()
    await form.locator('[data-choice=intervalMinutes] [role=option][data-index="' + index + '"]').click()
    assert.equal(await interval.inputValue(), value)
  }
  await page.route(base + '/api', handler)
  try {
    await checkpoint(page)
    await page.setViewportSize({ width: 320, height: 640 })
    await page.goto(base + '/#/chats/' + id)
    await page.reload()
    await draft.fill('/task ' + prompt)
    await draft.press('Enter')
    await form.locator('.task-options > summary').click()
    await picker.waitFor()
    const ru = await page.evaluate(() => document.documentElement.lang === 'ru')
    const expectWait = async (english, russian) => {
      await wait.waitFor()
      assert.equal(await wait.locator('span').innerText(), ru ? 'Минимальное время ожидания' : 'Minimum total wait')
      assert.equal((await wait.locator('strong').innerText()).replace(/\s+/g, ' '), ru ? russian : english)
      assert.ok(await fits(wait) && await fits(form.locator('.task-fields')))
      assert.ok(await start.evaluate(el => el.getBoundingClientRect().bottom <= innerHeight))
    }
    assert.equal(await interval.inputValue(), '')
    assert.ok(await wait.isHidden())
    assert.ok(await custom.isHidden() && await picker.isEnabled())
    await phases.fill('4')
    await limit.fill('5')
    await pair.check()
    assert.ok(await picker.isDisabled())
    assert.ok(await wait.isHidden())
    await pair.uncheck()
    await choose('1440')
    const restart = form.locator('[name=autoResume]')
    const retry = form.locator('[name=retryProvider]')
    assert.ok(await retry.isHidden() && await retry.isDisabled())
    await restart.check()
    assert.ok(await retry.isVisible() && !await retry.isChecked())
    await retry.check()
    await restart.uncheck()
    assert.ok(await retry.isHidden() && !await retry.isChecked())
    await restart.check()
    assert.ok(!await retry.isChecked())
    await retry.check()
    assert.ok(await fits(form.locator('.task-fields')))
    assert.ok(await pair.isDisabled() && !await pair.isChecked())
    await phases.fill('12')
    await expectWait('10 × 1 day = 10 days', '10 × 1 дн. = 10 дн.')
    await phases.fill('3')
    await expectWait('1 day', '1 дн.')
    await phases.fill('13')
    assert.ok(await wait.isHidden())
    await phases.fill('2')
    assert.ok(await retry.isHidden() && !await retry.isChecked())
    await restart.uncheck()
    assert.ok(await picker.isDisabled())
    assert.ok(await wait.isHidden())
    await phases.fill('4')
    assert.equal(await interval.inputValue(), '', 'Returning to four phases must not restore a delay')
    assert.ok(await pair.isEnabled())
    await choose('custom')
    await custom.fill('781')
    await expectWait('2 × 13 hr 1 min = 1 day 2 hr 2 min', '2 × 13 ч 1 мин = 1 дн. 2 ч 2 мин')
    for (const invalid of ['', '0', '1.5', '1441']) {
      await custom.fill(invalid)
      assert.ok(await start.isDisabled(), 'Invalid delay ' + invalid)
      assert.ok(await wait.isHidden())
    }
    for (const valid of ['1', '1440', '17']) {
      await custom.fill(valid)
      assert.ok(await start.isEnabled())
    }
    await expectWait('2 × 17 min = 34 min', '2 × 17 мин = 34 мин')
    await phases.fill('5')
    await expectWait('3 × 17 min = 51 min', '3 × 17 мин = 51 мин')
    await phases.fill('4')
    await choose('')
    assert.ok(await wait.isHidden())
    await choose('custom')
    await expectWait('2 × 17 min = 34 min', '2 × 17 мин = 34 мин')
    assert.equal(await draft.inputValue(), '/task ' + prompt)
    assert.ok(await fits(form) && !await form.locator('[name=autoResume]').isChecked())
    assert.equal(await limit.inputValue(), '5')
    assert.deepEqual(changes, [])
    await start.click()
    await reports.first().waitFor()
    assert.deepEqual(changes, [{ op: 'taskStart', id, prompt, phases: 4, callLimit: 5, intervalMinutes: 17 }])
    const due = new Date(model.task.nextPhaseAt).toISOString()
    assert.equal(await time.getAttribute('datetime'), due)
    assert.match(await time.innerText(), /\d+:\d\d/)
    assert.ok(await fits(card) && await stop.isEnabled())
    assert.deepEqual(await card.locator('progress').evaluate(el => [el.value, el.max]), [1, 4])
    assert.match(await card.locator('.task-usage').innerText(), /1 \/ 5/)
    await stop.click()
    const resume = card.locator('[data-act=taskResume]')
    await resume.waitFor()
    assert.ok(await card.evaluate(el => el === document.activeElement), 'Stop lost keyboard focus')
    assert.equal(await time.count(), 0)
    await resume.press('Enter')
    assert.equal(await time.getAttribute('datetime'), due)
    assert.ok(await card.evaluate(el => el === document.activeElement), 'Resume lost keyboard focus')
    assert.deepEqual(changes.slice(1), [{ op: 'taskStop', runId, completed: 1 }, { op: 'taskResume', runId, completed: 1 }])

    // The engine releases the wait without writing a new checkpoint. The
    // browser clock may disagree and a slower chat read still sees the wait.
    await page.setViewportSize({ width: 1280, height: 800 })
    await draft.fill('Question for later')
    const previous = await draft.elementHandle()
    delayed = { ...model }
    await Promise.all([
      page.waitForRequest(r => r.url() === base + '/api' && r.postDataJSON().op === 'state'),
      page.locator('#rail .recent [data-act=open].active').click(),
    ])
    model.task = { ...model.task, waitingForPhase: undefined }
    await time.waitFor({ state: 'detached' })
    const working = await page.evaluate(() => document.documentElement.lang === 'ru' ? 'В работе' : 'Working')
    assert.equal(await label.innerText(), working)
    release.resolve()
    await previous.waitForElementState('hidden')
    await previous.dispose()
    assert.equal(await label.innerText(), working, 'A stale chat read must not restore the timer')
    assert.equal(await draft.inputValue(), 'Question for later')

    const nextPhaseAt = Date.now() + 17 * 60000
    model.task = { ...model.task, updated: 4, completed: 2, callsUsed: 2, nextPhaseAt, waitingForPhase: 1 }
    await reports.nth(1).waitFor()
    assert.equal(await time.getAttribute('datetime'), new Date(nextPhaseAt).toISOString())
    const before = reads
    await draft.focus()
    await draft.evaluate(el => el.setSelectionRange(2, 6, 'backward'))
    model.task = { ...model.task, waitingForPhase: undefined }
    await time.waitFor({ state: 'detached' })
    assert.equal(reads, before)
    assert.deepEqual(await draft.evaluate(el => [el === document.activeElement, el.selectionStart, el.selectionEnd,
      el.selectionDirection]), [true, 2, 6, 'backward'])
    model.task = { ...model.task, updated: 5, completed: 3, callsUsed: 3, nextPhaseAt: undefined }
    await reports.nth(2).waitFor()
    assert.equal(await label.innerText(), working, 'Synthesis does not wait for another sample')
    assert.equal(await time.count(), 0)
    model.task = { ...model.task, updated: 6, status: 'completed', completed: 4, callsUsed: 4 }
    await reports.nth(3).waitFor()
    assert.equal(await card.getAttribute('data-status'), 'completed')
    assert.equal(changes.length, 3)
    console.log('PASS  planned waits total only the gaps between observations and keep the selected settings')
    console.log('PASS  observation intervals require consent, preserve the deadline on resume and expire across stale reads')
  } finally {
    release.resolve()
    await page.unroute(base + '/api', handler)
    await page.setViewportSize(size)
  }
}
