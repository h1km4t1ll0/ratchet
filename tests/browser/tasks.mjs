import assert from 'node:assert/strict'
import { base, state, checkpoint } from './fixture.mjs'

// Record the first usable destination. A later poll could hide a rollback.
function observeDestination(page, id, answer) {
  return page.evaluateHandle(({ id, answer }) => {
    const view = document.querySelector('#view')
    const snapshot = {}
    const observer = new MutationObserver(() => {
      if (view.inert || location.hash !== '#/chats/' + id) return
      observer.disconnect()
      snapshot.completed = view.querySelector('.task-card progress')?.value
      snapshot.report = view.innerText.includes(answer)
    })
    observer.observe(view, { attributes: true, childList: true, subtree: true })
    return snapshot
  }, { id, answer })
}

// Hold an old progress response across Stop. The card must not roll back,
// resume by itself or confuse one background phase with a foreground turn.
export async function checkBackgroundTask(page) {
  const id = 'task-chat', runId = 'c'.repeat(32)
  const model = { ...state, busy: false, task: null, jobs: [], sessions: [
    { id, title: 'Review' }, { id: 'other', title: 'Other chat' },
  ] }
  const changes = []
  const rows = []
  const delayedId = 'd'.repeat(32)
  const resumed = Promise.withResolvers()
  const deliverResume = Promise.withResolvers()
  let deliverMessages = Promise.withResolvers()
  let failMessages = false
  let pollSnapshot
  let taskReads = 0
  const snapshots = []
  let release, ready
  const held = new Promise(resolve => { release = resolve })
  const polling = new Promise(resolve => { ready = resolve })
  let first = true
  const handler = async route => {
    const req = route.request().postDataJSON()
    const reply = data => route.fulfill({ json: { data } })
    if (req.op === 'state') return reply(model)
    if (req.op === 'messages') {
      if (req.id !== id) return reply([])
      taskReads++
      if (failMessages) {
        failMessages = false
        return route.fulfill({ json: { error: 'Could not load conversation' } })
      }
      const snapshot = snapshots.shift()
      if (snapshot?.until) await snapshot.until
      return reply(snapshot?.rows ?? rows)
    }
    if (req.op === 'taskStatus') {
      const snapshot = pollSnapshot ?? model.task
      if (first) {
        first = false
        ready()
        await held
      }
      return reply(snapshot)
    }
    if (!['taskStart', 'taskResume', 'taskStop', 'stop', 'chat'].includes(req.op)) return route.fallback()
    changes.push(req)
    if (req.op === 'taskStart') {
      model.busy = true
      model.task = { id, runId, status: 'running', phases: req.phases, completed: 0,
        prompt: req.prompt, updated: Date.now(), error: '' }
    } else if (req.op === 'taskStop') {
      model.task = { ...model.task, status: 'stopping', updated: Date.now() }
    } else if (req.op === 'taskResume') {
      model.busy = true
      model.task = { ...model.task, status: 'running', error: '', updated: Date.now() }
      if (model.task.runId === delayedId) {
        const snapshot = model.task
        resumed.resolve()
        await deliverResume.promise
        return reply(snapshot)
      }
    }
    return reply(model.task)
  }
  await page.route(base + '/api', handler)
  const size = page.viewportSize()
  const draft = page.locator('#compose textarea')
  const form = page.locator('dialog[open] #taskStart')
  const card = page.locator('#feed .task-card')
  const outline = ['Identify files', 'Check sources', 'Review findings', 'Verify <img src=x> ' + 'x'.repeat(64)]
  const plan = card.locator('.task-outline')
  const reports = card.locator('button[data-act=taskReport]')
  const reportPhases = () => reports.evaluateAll(buttons => buttons.map(button => button.dataset.id))
  const fit = box => box.evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth)
  try {
    await checkpoint(page)
    await page.setViewportSize({ width: 320, height: 640 })
    await page.goto(base + '/#/chats/' + id)
    await page.reload()
    await draft.fill('Private draft')
    await page.locator('[data-act=quickCommands]').click()
    await page.locator('#commandSearch').fill('/task')
    await page.locator('#commandSearch').press('Enter')
    assert.equal(await form.locator('textarea').inputValue(), '')
    const ru = await page.evaluate(() => localStorage.getItem('ratchet.language') === 'ru')
    assert.equal(await form.locator('.task-scope').innerText(), ru ? 'Только чтение' : 'Read only')
    assert.ok(await fit(form))
    await form.locator('textarea').fill('雪'.repeat(2800))
    assert.equal(await form.locator('.primary').isDisabled(), true)
    await page.keyboard.press('Escape')
    assert.equal(await draft.inputValue(), 'Private draft')
    await draft.fill('/tas')
    assert.ok(await page.locator('.tools [data-id=task]').isVisible())
    const prompt = 'Review <img> and summarize ' + 'x'.repeat(120)
    await draft.fill('/task ' + prompt)
    await draft.press('Enter')
    assert.equal(await form.locator('textarea').inputValue(), prompt)
    await form.locator('textarea').fill('')
    assert.ok(await form.locator('#taskDraft').isHidden())
    await form.locator('textarea').fill(prompt)
    assert.deepEqual(changes, [])
    await form.locator('[name=phases]').fill('4')
    await form.locator('.primary').click()
    await card.locator('[data-act=taskStop]').waitFor()
    assert.equal(await draft.inputValue(), '')
    assert.equal(await card.locator('img').count(), 0)
    assert.ok((await card.innerText()).includes(prompt))
    assert.equal(await card.locator('progress').getAttribute('max'), '4')
    assert.equal(await plan.count(), 0)
    assert.deepEqual(await reportPhases(), [])
    assert.ok(await fit(card))
    await draft.fill('Next question')
    await draft.press('Enter')
    assert.equal(await draft.inputValue(), 'Next question')
    await polling
    await card.locator('[data-act=taskStop]').click()
    await page.locator('.task-card[data-status=stopping]').waitFor()
    const response = page.waitForResponse(r => r.url() === base + '/api' && r.request().postDataJSON().op === 'taskStatus')
    release()
    await (await response).finished()
    assert.equal(await card.getAttribute('data-status'), 'stopping')
    model.busy = false
    rows.push({ role: 'user', taskRun: runId, phase: 1, phases: 4, content: prompt, time: Date.now() },
      { role: 'assistant', content: 'First phase saved', time: Date.now() })
    model.task = { ...model.task, status: 'stopped', completed: 1, outline, updated: Date.now() }
    await card.locator('[data-act=taskResume]').waitFor()
    await page.getByText('First phase saved').waitFor()
    assert.match(await page.locator('.task-phase').innerText(), /1 \/ 4/)
    assert.equal(await draft.inputValue(), 'Next question')
    assert.equal(await card.locator('progress').getAttribute('value'), '1')
    assert.deepEqual(await reportPhases(), ['1'])
    await checkpoint(page)
    await page.reload()
    await card.locator('[data-act=taskResume]').waitFor()
    assert.deepEqual(changes, [
      { op: 'taskStart', id, prompt, phases: 4, callLimit: 4 * Number(model.config.steps) },
      { op: 'taskStop', runId, completed: 0 },
    ])
    await page.setViewportSize({ width: 1280, height: 800 })
    await draft.fill('/task A replacement')
    await draft.press('Enter')
    await form.locator('.task-warning').waitFor()
    await page.keyboard.press('Escape')
    assert.equal(await draft.inputValue(), '/task A replacement')
    assert.equal(changes.length, 2)
    await draft.fill('After reload')
    await card.locator('[data-act=taskResume]').click()
    await card.locator('[data-act=taskStop]').waitFor()
    assert.ok((await plan.locator('summary').innerText()).includes(outline[1]))
    await page.locator('#rail [data-id=other]').click()
    await page.waitForURL('**/#/chats/other')
    await draft.fill('Other chat draft')
    assert.equal(await page.locator('[data-act=stop], [data-act=taskStop]').count(), 0)
    assert.equal(await card.count(), 0)
    const shortcut = page.locator('#top [data-act=open]')
    assert.equal((await shortcut.innerText()).trim(), '1/4')
    model.task = { ...model.task, completed: 2, updated: Date.now() }
    rows.push({ role: 'user', taskRun: runId, phase: 2, phases: 4, content: 'Phase 2 of 4', time: Date.now() },
      { role: 'assistant', content: 'Second phase saved', time: Date.now() })
    await shortcut.filter({ hasText: '2/4' }).waitFor()
    const name = ru ? 'Фоновая задача · Завершено этапов · 2/4' : 'Background task · Phases completed · 2/4'
    assert.ok(await shortcut.and(page.getByRole('button', { name, exact: true })).isVisible())
    assert.equal(await draft.inputValue(), 'Other chat draft')
    assert.ok(await draft.evaluate(el => el === document.activeElement))
    await page.setViewportSize({ width: 320, height: 640 })
    assert.equal((await shortcut.innerText()).trim(), '2/4')
    assert.ok(await fit(page.locator('#top')))
    assert.ok(await fit(shortcut))
    const count = page.locator('#top').getByText('2/4', { exact: true })
    assert.ok(await count.isVisible())
    assert.ok(await fit(count))
    // Both navigation reads start at 2/4. Keep the report in flight until
    // the worker's next poll has updated the link in the original chat.
    snapshots.push({ rows: rows.slice(), until: deliverMessages.promise })
    const [opening] = await Promise.all([
      page.waitForResponse(r => r.url() === base + '/api' && r.request().postDataJSON().op === 'state'),
      page.waitForRequest(r => r.url() === base + '/api' && r.postDataJSON().op === 'messages' && r.postDataJSON().id === id),
      shortcut.click(),
    ])
    await opening.finished()
    assert.equal((await opening.json()).data.task.completed, 2)
    model.task = { ...model.task, completed: 3, updated: Date.now() }
    rows.push({ role: 'user', taskRun: runId, phase: 3, phases: 4, content: 'Phase 3 of 4', time: Date.now() },
      { role: 'assistant', content: 'Third phase saved', time: Date.now() })
    await shortcut.filter({ hasText: '3/4' }).waitFor()
    assert.ok(await draft.evaluate(el => !!el.closest('[inert]')))
    assert.equal(await draft.inputValue(), 'Other chat draft')

    const firstView = await observeDestination(page, id, 'Third phase saved')
    deliverMessages.resolve()
    await page.waitForURL('**/#/chats/' + id)
    await card.locator('[data-act=taskStop]').waitFor()
    assert.deepEqual(await firstView.jsonValue(), { completed: 3, report: true })
    await firstView.dispose()
    assert.equal(await card.locator('progress').getAttribute('value'), '3')
    assert.match(await page.locator('.task-phase').last().innerText(), /3 \/ 4/)
    assert.ok((await plan.locator('summary').innerText()).includes(outline[3]))
    await plan.locator('summary').click()
    assert.deepEqual(await plan.locator('ol:visible > li').allTextContents(), outline)
    assert.deepEqual(await plan.locator('li[aria-current=step]').allTextContents(), [outline[3]])
    assert.equal(await plan.locator('img, a').count(), 0)
    assert.ok(await fit(plan) && await fit(card))
    assert.equal(await shortcut.count(), 0)
    await page.setViewportSize({ width: 1280, height: 800 })
    assert.equal(await draft.inputValue(), 'After reload')
    assert.equal(await page.locator('[data-act=stop]').count(), 0)
    await draft.focus()
    model.busy = false
    model.task = { ...model.task, status: 'completed', completed: 4, updated: Date.now() }
    rows.push({ role: 'user', taskRun: runId, phase: 4, phases: 4, content: 'Phase 4 of 4', time: Date.now() },
      { role: 'action', content: '{"tool":"list"}', time: Date.now() },
      { role: 'assistant', content: 'Final review', time: Date.now() })
    await page.getByText('Final review').waitFor()
    assert.equal(await card.getAttribute('data-status'), 'completed')
    assert.deepEqual(await plan.locator('ol:visible > li').allTextContents(), outline)
    assert.equal(await plan.locator('li[aria-current=step]').count(), 0)
    assert.equal(await page.locator('.msg.user').count(), 1)
    assert.match(await page.locator('.task-phase').last().innerText(), /4 \/ 4/)
    assert.equal(await card.locator('button:not([data-act=taskReport])').count(), 0)
    assert.deepEqual(await reportPhases(), ['1', '2', '3', '4'])
    assert.equal(await draft.inputValue(), 'After reload')
    assert.ok(await draft.evaluate(el => el === document.activeElement))
    assert.deepEqual(changes.slice(2), [{ op: 'taskResume', runId, completed: 1 }])
    console.log('PASS  read-only task review, outline, stale status after Stop, explicit resume, progress, reload and separate drafts')
    // The worker has resumed, but the response is still in flight. A fresh
    // state from navigation must let the admin stop that exact run now.
    model.task = { ...model.task, runId: delayedId, status: 'stopped', completed: 2, outline: [], updated: Date.now() }
    await checkpoint(page)
    await page.reload()
    await card.locator('[data-act=taskResume]').click()
    await resumed.promise
    assert.equal(await plan.count(), 0)
    await page.locator('#rail [data-id=other]').click()
    await page.waitForURL('**/#/chats/other')
    await page.locator('#top [data-act=open]').click()
    await page.waitForURL('**/#/chats/' + id)
    await card.locator('[data-act=taskStop]').click()
    await page.locator('.task-card[data-status=stopping]').waitFor()
    assert.deepEqual(changes.slice(3), [
      { op: 'taskResume', runId: delayedId, completed: 2 },
      { op: 'taskStop', runId: delayedId, completed: 2 },
    ])
    const late = page.waitForResponse(r => r.url() === base + '/api' && r.request().postDataJSON().op === 'taskResume')
    deliverResume.resolve()
    await (await late).finished()
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    assert.equal(await card.getAttribute('data-status'), 'stopping')
    assert.equal(await card.locator('button').count(), 0)
    model.busy = false
    model.task = { ...model.task, status: 'stopped', updated: Date.now() }
    await card.locator('[data-act=taskResume]').waitFor()
    assert.equal(changes.length, 5)
    console.log('PASS  Stop survives chat navigation and a delayed Resume response for the same run')

    // A result already seen on its own card needs no notification. A run
    // that finishes elsewhere should stay reachable until the card is opened.
    const other = page.locator('#rail [data-id=other]')
    await other.click()
    await page.waitForURL('**/#/chats/other')
    assert.equal(await shortcut.count(), 0)
    for (const [run, status, completed, style, label] of [
      ['e', 'completed', 4, 'task-done', ru ? 'Готово' : 'Done'],
      ['f', 'interrupted', 2, 'task-paused', ru ? 'Прервано' : 'Interrupted'],
      ['1', 'stopped', 2, 'task-paused', ru ? 'Остановлено' : 'Stopped'],
      ['2', 'failed', 2, 'task-paused', ru ? 'Задача завершилась с ошибкой' : 'Task failed with an error'],
    ]) {
      model.busy = true
      model.task = { ...model.task, runId: run.repeat(32), status: 'running', completed: 2, updated: Date.now() }
      await page.locator('#rail [data-id=task-chat]').click()
      await card.locator('[data-act=taskStop]').waitFor()
      await other.click()
      await page.waitForURL('**/#/chats/other')
      assert.equal((await shortcut.innerText()).trim(), '2/4')
      await page.setViewportSize({ width: 320, height: 640 })
      await draft.fill('Keep this draft')
      model.busy = false
      model.task = { ...model.task, status, completed, updated: Date.now() }
      if (status === 'completed') rows.push(
        { role: 'user', taskRun: model.task.runId, phase: 4, phases: 4, content: 'Phase 4 of 4', time: Date.now() },
        { role: 'assistant', content: 'Review finished while away', time: Date.now() })

      const result = page.locator('#top .task-link.' + style)
      const tally = completed + '/4'
      const title = (ru ? 'Фоновая задача' : 'Background task') + ' · ' + label + ' · ' + tally
      await result.waitFor()
      assert.ok(await result.and(page.getByRole('button', { name: title, exact: true })).isVisible())
      assert.equal((await result.innerText()).trim(), tally)
      assert.ok(await fit(page.locator('#top')))
      assert.ok(await fit(result))
      assert.ok(await fit(result.getByText(tally, { exact: true })))
      assert.equal(await draft.inputValue(), 'Keep this draft')
      assert.ok(await draft.evaluate(el => el === document.activeElement))
      assert.equal(await card.count(), 0)
      if (status === 'completed') {
        failMessages = true
        await result.click()
        await page.locator('#toast', { hasText: 'Could not load conversation' }).waitFor()
        assert.equal(new URL(page.url()).hash, '#/chats/other')
        assert.equal(await draft.inputValue(), 'Keep this draft')
        assert.equal(await card.count(), 0)
        assert.ok(await result.and(page.getByRole('button', { name: title, exact: true })).isVisible())
      }
      await result.click()
      await page.waitForURL('**/#/chats/' + id)
      assert.equal(await card.getAttribute('data-status'), status)
      if (status === 'completed') await page.getByText('Review finished while away').waitFor()
      else await card.locator('[data-act=taskResume]').waitFor()
      assert.deepEqual(await reportPhases(), status === 'completed' ? ['4'] : [])
      assert.equal(await shortcut.count(), 0)
      await page.setViewportSize({ width: 1280, height: 800 })
      await other.click()
      await page.waitForURL('**/#/chats/other')
      assert.equal(await draft.inputValue(), 'Keep this draft')
      assert.equal(await shortcut.count(), 0)
      assert.equal(changes.length, 5)
    }
    console.log('PASS  completed, interrupted, stopped and failed task links keep drafts intact until review')

    // The worker has retried phase four. Its earlier uncheckpointed
    // answer must not become a shortcut while fresh messages are in flight.
    model.busy = true
    model.task = { ...model.task, runId: 'a'.repeat(32), status: 'running', completed: 3, updated: Date.now() }
    const finalHeader = { role: 'user', taskRun: model.task.runId, phase: 4, phases: 4, content: 'Phase 4 of 4', time: Date.now() }
    rows.push({ ...finalHeader, phase: 3, content: 'Phase 3 of 4' },
      { role: 'assistant', content: 'Earlier checkpoint', time: Date.now() }, finalHeader,
      { role: 'assistant', content: 'Interrupted attempt', time: Date.now() })
    await page.locator('#rail [data-id=task-chat]').click()
    await card.locator('[data-act=taskStop]').waitFor()
    deliverMessages = Promise.withResolvers()
    rows.push({ ...finalHeader, time: Date.now() }, { role: 'assistant', content: 'Delayed final report', time: Date.now() })
    snapshots.push({ rows: rows.slice(), until: deliverMessages.promise })
    const report = page.waitForRequest(r => r.url() === base + '/api' && r.postDataJSON().op === 'messages' &&
      r.postDataJSON().id === id)
    model.busy = false
    model.task = { ...model.task, status: 'completed', completed: 4, updated: Date.now() }
    await report
    assert.deepEqual(await reportPhases(), ['3'])
    await other.click()
    await page.waitForURL('**/#/chats/other')
    deliverMessages.resolve()
    assert.ok(await page.locator('#top .task-link.task-done').isVisible())
    await shortcut.click()
    await page.getByText('Delayed final report').waitFor()
    assert.match(await page.locator('[data-task-report="4"]').innerText(), /Delayed final report/)
    await other.click()
    await page.waitForURL('**/#/chats/other')
    assert.equal(await shortcut.count(), 0)
    assert.equal(changes.length, 5)
    console.log('PASS  an interrupted attempt cannot dismiss the link to a delayed final report')

    // State sees completion before the poller. The first message read
    // contains the last phase header but predates the assistant's reply.
    model.busy = true
    model.task = { ...model.task, runId: 'b'.repeat(32), status: 'running', completed: 3, updated: Date.now() }
    await checkpoint(page)
    await page.reload()
    await shortcut.filter({ hasText: '3/4' }).waitFor()
    const answer = 'Final report from the second read'
    const destination = await observeDestination(page, id, answer)
    const before = taskReads
    pollSnapshot = model.task
    rows.push({ role: 'user', taskRun: model.task.runId, phase: 4, phases: 4, content: 'Phase 4 of 4', time: Date.now() })
    snapshots.push({ rows: rows.slice() })
    rows.push({ role: 'assistant', content: answer, time: Date.now() })
    model.busy = false
    model.task = { ...model.task, status: 'completed', completed: 4, updated: Date.now() }
    await shortcut.click()
    await page.waitForURL('**/#/chats/' + id)
    assert.equal(await card.getAttribute('data-status'), 'completed')
    assert.deepEqual(await destination.jsonValue(), { completed: 4, report: true })
    await destination.dispose()
    assert.equal(taskReads - before, 2)
    pollSnapshot = undefined
    await other.click()
    await page.waitForURL('**/#/chats/other')
    assert.equal(await shortcut.count(), 0)
    await page.locator('#rail [data-id=task-chat]').click()
    await page.getByText(answer).waitFor()
    assert.equal(taskReads - before, 3)
    assert.equal(changes.length, 5)
    console.log('PASS  completion with a stale phase header refreshes messages once before opening the chat')

    // At 2/4, the second answer is due. A third header does not mean
    // the worker has finished its next phase.
    model.busy = true
    model.task = { ...model.task, runId: '3'.repeat(32), status: 'running', completed: 2, updated: Date.now() }
    await other.click()
    await page.waitForURL('**/#/chats/other')
    assert.equal((await shortcut.innerText()).trim(), '2/4')
    const phase = n => ({ role: 'user', taskRun: model.task.runId, phase: n, phases: 4,
      content: 'Phase ' + n + ' of 4', time: Date.now() })
    // A restart can leave an earlier attempt with a reply but no checkpoint.
    rows.push(phase(1), { role: 'assistant', content: 'Before interruption', time: Date.now() },
      phase(1), { role: 'action', content: '{"tool":"list"}', time: Date.now() },
      { role: 'observation', content: 'notes.txt', time: Date.now() },
      { role: 'assistant', content: 'Earlier result', time: Date.now() }, phase(2))
    snapshots.push({ rows: rows.slice() })
    const second = 'Recovered second result'
    rows.push({ role: 'assistant', content: second, time: Date.now() })
    const running = await observeDestination(page, id, second)
    const runningReads = taskReads
    await shortcut.click()
    await page.waitForURL('**/#/chats/' + id)
    assert.equal(await card.getAttribute('data-status'), 'running')
    assert.deepEqual(await running.jsonValue(), { completed: 2, report: true })
    await running.dispose()
    assert.equal(taskReads - runningReads, 2)
    await other.click()
    await page.waitForURL('**/#/chats/other')
    rows.push(phase(3), { role: 'assistant', content: 'Not checkpointed yet', time: Date.now() })
    await shortcut.click()
    await page.getByText(second).waitFor()
    assert.match(await page.locator('.task-phase').last().innerText(), /3 \/ 4/)
    // Older runs also have a first phase. Jump to this run's answer
    // without offering the unfinished third phase or changing the draft.
    assert.deepEqual(await reportPhases(), ['1', '2'])
    await page.setViewportSize({ width: 320, height: 640 })
    await draft.fill('Draft while reviewing')
    assert.ok(await fit(card))
    for (const button of await reports.all()) assert.ok(await fit(button))
    await card.locator('button[data-act=taskReport][data-id="1"]').click()
    const target = page.locator('#feed .msg[data-task-report="1"][tabindex="-1"]')
    assert.match(await target.innerText(), /Earlier result/)
    assert.ok(await target.evaluate(el => document.activeElement === el))
    await target.locator('[data-act=taskOverview]').press('Enter')
    assert.ok(await card.evaluate(el => document.activeElement === el))
    assert.ok(await card.locator('[data-act=taskStop]').isVisible())
    assert.equal(new URL(page.url()).hash, '#/chats/' + id)
    assert.equal(await draft.inputValue(), 'Draft while reviewing')
    assert.equal(changes.length, 5)
    await page.setViewportSize({ width: 1280, height: 800 })
    assert.equal(taskReads - runningReads, 3)
    rows.pop()

    // A status poll can overtake even the recovery read. Do not revive
    // the running card after the shortcut already announced completion.
    await other.click()
    await page.waitForURL('**/#/chats/other')
    deliverMessages = Promise.withResolvers()
    snapshots.push({ rows: rows.slice(0, -2) }, { rows: rows.slice(), until: deliverMessages.promise })
    const recoveryReads = taskReads
    const finished = await observeDestination(page, id, 'Finished during recovery')
    let reads = 0
    const recovering = page.waitForRequest(r => r.url() === base + '/api' && r.postDataJSON().op === 'messages' &&
      r.postDataJSON().id === id && ++reads === 2)
    await shortcut.click()
    await recovering
    rows.push({ role: 'assistant', content: 'Phase three done', time: Date.now() }, phase(4),
      { role: 'assistant', content: 'Finished during recovery', time: Date.now() })
    model.busy = false
    model.task = { ...model.task, status: 'completed', completed: 4, updated: Date.now() }
    await page.locator('#top .task-link.task-done').waitFor()
    deliverMessages.resolve()
    await page.waitForURL('**/#/chats/' + id)
    assert.deepEqual(await finished.jsonValue(), { completed: 4, report: true })
    await finished.dispose()
    assert.equal(await card.locator('[data-act=taskStop]').count(), 0)
    assert.equal(taskReads - recoveryReads, 3)

    // A full page of later messages can legitimately omit the entire run.
    await other.click()
    await page.waitForURL('**/#/chats/other')
    rows.length = 0
    for (let i = 0; i < 256; i++)
      rows.push({ role: i % 2 ? 'assistant' : 'user', content: 'Follow-up ' + i, time: Date.now() + i })
    const historyReads = taskReads
    await page.locator('#rail [data-id=task-chat]').click()
    await page.getByText('Follow-up 255', { exact: true }).waitFor()
    assert.equal(await card.count(), 0)
    assert.equal(taskReads - historyReads, 1)
    assert.equal(changes.length, 5)
    console.log('PASS  only missing completed replies need another read, pending phases and later history do not')
  } finally {
    release()
    deliverMessages.resolve()
    deliverResume.resolve()
    await page.unroute(base + '/api', handler)
    await page.setViewportSize(size)
  }
}
