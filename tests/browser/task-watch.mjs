import assert from 'node:assert/strict'
import { base, checkpoint, state } from './fixture.mjs'

export async function checkTaskWatch(page) {
  await checkPendingApproval(page)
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

// A foreground tool approval may overlap an interrupted task in the same
// conversation. Returning to the task is local navigation, never consent.
async function checkPendingApproval(page) {
  const size = page.viewportSize()
  const id = 'task-approval', prompt = 'Compare delivery options'
  const task = { id, runId: 'c'.repeat(32), prompt, status: 'interrupted', phases: 3, completed: 0, updated: 1, error: '' }
  const model = { ...state, task, busy: false, jobs: [], sessions: [{ id, title: 'Delivery options' }],
    config: { ...state.config, provider: 'codex', tools: 'read,write' } }
  const approval = { id: 'check-upload', tool: 'write', path: 'summary.md', input: 'Compare delivery times.' }
  const done = Promise.withResolvers()
  const rows = [], commands = []
  let offer = false
  const handler = async route => {
    const req = route.request().postDataJSON()
    const reply = data => route.fulfill({ json: { data } })
    if (req.op === 'state') return reply(model)
    if (req.op === 'messages') return reply(req.id === id ? rows : [])
    if (req.op === 'taskStatus') return reply(task)
    if (req.op === 'approval') return reply(offer ? approval : null)
    if (!['chat', 'deny', 'approve', 'taskResume', 'taskStart', 'taskStop', 'stop'].includes(req.op)) return route.fallback()
    commands.push([req.op, req.id])
    if (req.op === 'chat') {
      model.busy = true
      rows.push({ role: 'user', time: 1, content: req.input })
      await done.promise
      return reply('OK')
    }
    if (req.op === 'deny') {
      offer = model.busy = false
      rows.push({ role: 'assistant', time: 2, content: 'Write declined.' })
      await reply(true)
      done.resolve()
      return
    }
    return route.fulfill({ json: { error: 'Unexpected task command' } })
  }
  await page.route(base + '/api', handler)
  try {
    await page.setViewportSize({ width: 320, height: 640 })
    await checkpoint(page)
    await page.goto(base + '/#/chats/' + id)
    await page.reload()
    const draft = page.locator('#compose textarea')
    const card = page.locator('#feed .task-card')
    const resume = card.locator('[data-act=taskResume]')
    await resume.waitFor()
    await draft.fill('Save the summary')
    await draft.press('Enter')
    await page.locator('#compose [data-act=stop]').waitFor()
    await draft.fill('Still drafting')
    await page.locator('#compose [data-watch=card]').press('Enter')
    assert.ok(await resume.isDisabled())
    assert.ok(await card.evaluate(el => el === document.activeElement))
    offer = true
    const deny = page.locator('#modal:modal [data-act=deny]')
    await deny.waitFor()
    assert.deepEqual(commands, [['chat', id]])
    await deny.press('Enter')
    await page.getByText('Write declined.', { exact: true }).waitFor()
    await page.locator('#feed .task-card:focus').waitFor()
    assert.ok(await card.evaluate(el => el === document.activeElement))
    assert.ok(await resume.isEnabled())
    assert.equal(await draft.inputValue(), 'Still drafting')
    assert.deepEqual(commands, [['chat', id], ['deny', approval.id]])
    console.log('PASS  pending approval suspends Resume and the keyboard returns to the interrupted task')
  } finally {
    offer = false
    done.resolve()
    await page.unroute(base + '/api', handler)
    await page.setViewportSize(size)
  }
}
