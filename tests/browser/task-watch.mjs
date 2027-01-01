import assert from 'node:assert/strict'
import { base, checkpoint, state } from './fixture.mjs'

export async function checkTaskWatch(page) {
  const size = page.viewportSize()
  const id = 'watch-source', runId = 'c'.repeat(32), prompt = 'Inspect the release'
  const outline = ['Read the <img data-probe> plan', 'Collect evidence', 'Check changes', 'Summarize']
  const model = { ...state, busy: true, jobs: [], sessions: [{ id, title: 'Release' }, { id: 'away', title: 'Other' }],
    task: { id, runId, prompt, outline, phases: 4, completed: 2, status: 'running', error: '', updated: 1,
      dependencies: [[], [1], [1], [1, 2, 3]] } }
  const phase = (n, attempt, content) => [
    { role: 'user', taskRun: runId, phase: n, phases: 4, taskAttempt: attempt, time: n * 2,
      content: n === 1 ? prompt : 'Phase ' + n + ' of 4' },
    { role: 'assistant', taskReport: runId, base: n - 1, attempt, content, time: n * 2 + 1 },
  ]
  const rows = [
    ...phase(1, 'plan', 'First saved report'), ...phase(2, 'collect', 'Second saved report'),
    ...phase(3, 'early', 'Unconfirmed third attempt'),
    ...Array.from({ length: 20 }, (_, i) => [
      { role: 'user', content: 'Follow-up ' + i, time: 10 + i * 2 },
      { role: 'assistant', content: 'Discussion ' + i, time: 11 + i * 2 },
    ]).flat(),
  ]
  const saved = Promise.withResolvers(), paused = Promise.withResolvers()
  const changes = []
  let reads = 0
  const handler = async route => {
    const req = route.request().postDataJSON()
    const reply = data => route.fulfill({ json: { data } })
    if (req.op === 'state') return reply(model)
    if (req.op === 'taskStatus') return reply(model.task)
    if (req.op === 'messages') {
      if (req.id !== id) return reply([])
      reads++
      if (model.task.completed === 3) await (model.busy ? saved : paused).promise
      return reply(rows)
    }
    if (['taskStop', 'taskResume', 'taskStart', 'stop', 'chat'].includes(req.op)) changes.push(req.op)
    return route.fallback()
  }
  const feed = page.locator('#feed')
  const card = feed.locator('.task-card')
  const stop = card.locator('[data-act=taskStop]')
  const resume = card.locator('[data-act=taskResume]')
  const watch = page.locator('#compose .task-watch')
  const overview = watch.locator('button[data-watch=card]')
  const latest = watch.locator('button[data-watch=report]')
  const draft = page.locator('#compose textarea')
  const typed = 'Keep this draft unsent'
  const focusInFeed = async target => assert.ok(await target.evaluate(el => {
    const box = el.getBoundingClientRect(), feed = el.closest('#feed').getBoundingClientRect()
    return el === document.activeElement && box.top < feed.bottom && box.bottom > feed.top
  }))
  const holdControl = async control => {
    await control.focus()
    assert.ok(await control.locator('.clip').evaluate(el => {
      const label = document.createRange()
      label.selectNodeContents(el)
      return el.scrollWidth <= el.clientWidth + 1 && label.getClientRects().length === 1
    }), 'The task control label must fit on a single line at 320px')
    const top = () => control.evaluate(el => el.getBoundingClientRect().top)
    const before = await top()
    return async () => {
      await focusInFeed(control)
      assert.ok(Math.abs(await top() - before) <= 1, 'Refresh moved the focused task control')
    }
  }
  const jump = async (trigger, n, answer) => {
    await trigger.press('Enter')
    const report = feed.locator('.msg[data-task-report="' + n + '"]')
    await focusInFeed(report)
    assert.equal(await report.locator('.pre').innerText(), answer)
    assert.equal(await draft.inputValue(), typed)
  }
  await page.route(base + '/api', handler)
  try {
    await checkpoint(page)
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto(base + '/#/chats/' + id)
    await page.reload()
    await latest.waitFor()
    const offset = await feed.evaluate(async el => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      return el.scrollHeight - el.scrollTop - el.clientHeight
    })
    assert.ok(Math.abs(offset) <= 1, 'The watch row must not hide the bottom of the chat on load')
    await draft.fill(typed)
    const initialReads = reads
    assert.equal(await watch.locator('[data-act]').count(), 0)
    await feed.evaluate(el => { el.scrollTop = 0 })
    assert.ok(await card.evaluate(el => el.getBoundingClientRect().top > innerHeight))
    model.task = { ...model.task, waitingForWorkspace: 1 }
    await card.locator('.task-waiting-workspace').waitFor()
    const status = card.locator('.task-status b')
    assert.equal(await overview.locator('strong').innerText(), await status.innerText())
    assert.equal(await feed.evaluate(el => el.scrollTop), 0)
    assert.equal(await card.locator('[aria-current=step]').count(), 0)
    model.task = { ...model.task, waitingForWorkspace: undefined }
    await card.locator('.task-waiting-workspace').waitFor({ state: 'detached' })
    assert.equal(await overview.locator('strong').innerText(), await status.innerText())
    assert.equal(await feed.evaluate(el => el.scrollTop), 0)
    assert.equal(await card.locator('[aria-current=step]').count(), 1)
    await overview.press('Space')
    await focusInFeed(card)
    await card.locator('.task-outline summary').press('Enter')
    const titles = card.locator('.task-phase-jump')
    assert.deepEqual(await titles.allTextContents(), outline.slice(0, 2))
    assert.equal(await titles.locator('[data-probe]').count(), 0)
    await jump(titles.first(), 1, 'First saved report')

    await page.setViewportSize({ width: 320, height: 640 })
    assert.ok(await watch.evaluate(el => [el, ...el.querySelectorAll('button')].every(item => {
      const box = item.getBoundingClientRect()
      return box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight && item.scrollWidth <= item.clientWidth + 1
    })))
    await jump(latest, 2, 'Second saved report')
    assert.equal(reads, initialReads)
    await overview.press('Enter')
    await focusInFeed(card)

    // The status advances before the new transcript. Do not link the interrupted attempt.
    await stop.focus()
    model.task = { ...model.task, completed: 3, updated: 2 }
    await card.locator('progress[value="3"]').waitFor()
    await focusInFeed(stop)
    assert.equal(await titles.count(), 2)
    await jump(latest, 2, 'Second saved report')
    await overview.click()
    const checkStop = await holdControl(stop)
    const replacement = phase(3, 'confirmed', 'Third saved report')
    rows.splice(6, 0, ...replacement)
    saved.resolve()
    await titles.nth(2).waitFor()
    await checkStop()
    await jump(latest, 3, 'Third saved report')

    // A reply inserted above the paused card must keep Resume reachable by keyboard.
    model.busy = false
    model.task = { ...model.task, status: 'interrupted', updated: 3 }
    await resume.waitFor()
    await overview.press('Enter')
    const checkResume = await holdControl(resume)
    rows.push({ role: 'user', content: 'Another question', time: 50 }, { role: 'assistant', content: 'Later reply', time: 51 })
    paused.resolve()
    await feed.getByText('Later reply', { exact: true }).waitFor()
    await checkResume()
    assert.equal(await draft.inputValue(), typed)

    await page.setViewportSize({ width: 1280, height: 800 })
    await page.locator('#rail .recent [data-act=open][data-id=away]').click()
    await page.waitForURL('**/#/chats/away')
    assert.equal(await watch.count(), 0)
    const source = page.locator('#rail .recent [data-act=open][data-id=watch-source]')
    // A mismatched receipt cannot replace the last usable report. A new run owns none of these replies.
    replacement[1].attempt = 'different'
    model.task = { ...model.task, status: 'failed', updated: 4 }
    await source.click()
    await feed.locator('.task-card[data-status=failed]').waitFor()
    await jump(latest, 2, 'Second saved report')
    model.task = { ...model.task, runId: 'd'.repeat(32), completed: 0, status: 'stopped', updated: 5 }
    await source.click()
    await feed.locator('.task-card[data-status=stopped]').waitFor()
    assert.ok(await latest.isHidden())
    await overview.press('Enter')
    await focusInFeed(card)
    replacement[1].attempt = 'confirmed'
    model.task = { ...model.task, runId, completed: 4, status: 'completed', updated: 6 }
    rows.push(...phase(4, 'final', 'Final saved report'))
    await source.click()
    await card.locator('progress[value="4"]').waitFor()
    assert.equal(await watch.count(), 0)
    assert.equal(await draft.inputValue(), typed)
    assert.deepEqual(changes, [])
    console.log('PASS  mission shortcuts follow confirmed replies, retain Stop and Resume focus and preserve the draft')
  } finally {
    saved.resolve()
    paused.resolve()
    await page.unroute(base + '/api', handler)
    await page.setViewportSize(size)
  }
}
