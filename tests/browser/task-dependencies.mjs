import assert from 'node:assert/strict'
import { base, state, checkpoint } from './fixture.mjs'

export async function checkTaskDependencies(page) {
  const id = 'task-dependencies', runId = '8'.repeat(32), phases = 12
  const outline = Array.from({ length: phases }, (_, i) => 'Review item ' + (i + 1))
  outline[2] = 'Inspect <img src=x> "evidence"'
  outline[3] = 'x'.repeat(160)
  const dependencies = outline.map((_, i) => Array.from({ length: i }, (_, j) => j + 1))
  dependencies[3] = [1, 3]
  const model = { ...state, busy: true, jobs: [], sessions: [{ id, title: 'Review' }],
    task: { id, runId, phases, outline, dependencies, completed: 3, prompt: 'Check the release',
      status: 'running', updated: 1, error: '' } }
  const report = (phase, content, taskRun = runId) => [
    { role: 'user', phase, phases, taskRun, content: 'Review', time: 1 },
    { role: 'assistant', content, time: 2 },
  ]
  const rows = [
    ...report(1, 'Another run', '9'.repeat(32)), ...report(2, 'Second result'),
    ...report(3, 'Third result'), ...report(4, 'Uncommitted reply'),
  ]
  const release = Promise.withResolvers()
  const mutations = []
  let reads = 0
  const handler = async route => {
    const req = route.request().postDataJSON()
    const reply = data => route.fulfill({ json: { data } })
    if (req.op === 'state') return reply(model)
    if (req.op === 'taskStatus') return reply(model.task)
    if (req.op === 'messages' && req.id === id) {
      reads++
      if (model.task.completed === 4) await release.promise
      return reply(rows)
    }
    if (['taskStart', 'taskResume', 'taskStop', 'stop', 'chat'].includes(req.op)) mutations.push(req)
    return route.fallback()
  }
  const card = page.locator('#feed .task-card')
  const plan = card.locator('.task-outline')
  const items = plan.locator('ol > li')
  const inputs = i => items.nth(i - 1).locator('.task-dependencies')
  const available = i => inputs(i).locator('[data-act=taskReport]').evaluateAll(nodes => nodes.map(n => +n.dataset.id))
  const draft = page.locator('#compose textarea')
  const size = page.viewportSize()
  await page.route(base + '/api', handler)
  try {
    await checkpoint(page)
    await page.setViewportSize({ width: 320, height: 640 })
    await page.goto(base + '/#/chats/' + id)
    await page.reload()
    await draft.fill('Question for later')
    const initialReads = reads
    await plan.locator('summary').click()
    assert.equal(await inputs(1).count(), 0)
    assert.equal(await plan.locator('img, a').count(), 0)
    assert.ok((await items.nth(2).innerText()).includes(outline[2]))
    assert.equal(await items.nth(3).getAttribute('aria-current'), 'step')
    for (let phase = 2; phase <= phases; phase++) {
      const numbers = (await inputs(phase).locator(':scope > *').allTextContents()).map(Number)
      assert.deepEqual(numbers, dependencies[phase - 1])
    }
    assert.deepEqual(await available(4), [3])
    assert.deepEqual(await available(12), [2, 3])
    assert.ok(await card.locator('ol, li, .task-dependencies, button').evaluateAll(nodes =>
      nodes.every(el => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth)))
    const jump = inputs(4).locator('button')
    const stale = await jump.elementHandle()
    await jump.press('Enter')
    const target = page.locator('.msg[data-task-report="3"]:focus')
    assert.match(await target.innerText(), /Third result/)
    await target.locator('[data-act=taskOverview]').press('Enter')
    assert.ok(await card.evaluate(el => document.activeElement === el))
    assert.equal(reads, initialReads)

    // Report 3 appears in several rows and in the footer. Follow the same
    // button through both the status render and an insert above the card.
    const reading = inputs(12).locator('button[data-id="3"]')
    await reading.evaluate(el => {
      el.scrollIntoView({ block: 'center' })
      el.focus({ preventScroll: true })
    })
    const top = await reading.evaluate(el => el.getBoundingClientRect().top)
    const checkPosition = async () => {
      assert.ok(await reading.evaluate(el => el === document.activeElement), 'phase 12 lost report 3')
      assert.ok(Math.abs(await reading.evaluate(el => el.getBoundingClientRect().top) - top) <= 1,
        'refreshed reports moved the focused button')
    }

    // The poll can announce the next checkpoint before the new phase header arrives.
    model.busy = false
    model.task = { ...model.task, status: 'stopped', completed: 4, updated: 2 }
    await card.locator('[data-act=taskResume]').waitFor()
    await checkPosition()
    assert.deepEqual(await available(12), [2, 3])
    rows.push(...report(4, 'Saved fourth reply'))
    release.resolve()
    await inputs(12).locator('[data-id="4"]').waitFor()
    await checkPosition()
    await draft.focus()
    await stale.evaluate(el => el.click())
    assert.ok(await draft.evaluate(el => el === document.activeElement))
    await stale.dispose()
    await page.setViewportSize({ width: 1280, height: 800 })
    await inputs(12).locator('[data-id="4"]').click()
    assert.match(await page.locator('.msg[data-task-report="4"]:focus').innerText(), /Saved fourth reply/)
    assert.equal(new URL(page.url()).hash, '#/chats/' + id)
    assert.equal(await draft.inputValue(), 'Question for later')
    assert.equal(reads, initialReads + 1)

    // Reject the whole graph. Keep the saved titles and ordinary report navigation.
    const replace = (i, row) => dependencies.map((list, j) => i === j ? row : list)
    for (const [i, graph] of [undefined, 'invalid', dependencies.slice(1), replace(0, [1]),
      replace(1, []), replace(2, null), replace(3, [0]), replace(3, [1, 1]), replace(3, [3, 1]),
      replace(3, [1.5]), replace(3, ['1']), replace(3, [4]), replace(11, [1, 2])].entries()) {
      const prompt = 'Plan ' + i
      model.task = { ...model.task, dependencies: graph, prompt }
      await page.locator('#rail [data-id="task-dependencies"]').click()
      await card.locator('.task-goal', { hasText: new RegExp('^' + prompt + '$') }).waitFor()
      await plan.locator('summary').click()
      assert.equal(await plan.locator('.task-dependencies').count(), 0)
      assert.deepEqual(await items.allTextContents(), outline)
      assert.equal(await card.locator('[data-act=taskReport]').count(), 3)
    }
    assert.deepEqual(mutations, [])
    console.log('PASS  phase prerequisites link only to saved replies and invalid plans retain the original outline')
  } finally {
    release.resolve()
    await page.unroute(base + '/api', handler)
    await page.setViewportSize(size)
  }
}
