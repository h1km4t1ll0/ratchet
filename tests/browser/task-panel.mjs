import assert from 'node:assert/strict'
import { base, checkpoint, state } from './fixture.mjs'
import { checkTaskWatch } from './task-watch.mjs'

export async function checkTaskPanel(page) {
  await checkTaskWatch(page)
  const size = page.viewportSize()
  const id = 'panel-sample', runId = 'c'.repeat(32), prompt = 'Compare queue depth before and after the change'
  const outline = ['Read the original sample', 'Measure <b data-fake>queue</b>', 'Read retry policy', 'Write the recommendation']
  const counts = (n, used) => ({
    callsUsed: n, meteredCalls: n, reportedTokens: n * 13, phaseUsage: used.map(callsUsed =>
      ({ callsUsed, meteredCalls: callsUsed, reportedTokens: callsUsed * 13 })),
  })
  const task = { id, runId, prompt, outline, status: 'running', phases: 4, completed: 1, updated: 1, error: '',
    parallelism: 2, partner: 3, dependencies: [[], [1], [1], [1, 2, 3]], callLimit: 6, ...counts(2, [1, 1, 0, 0]) }
  const model = { ...state, busy: true, task, jobs: [],
    sessions: [{ id, title: 'Inspect the queue' }, { id: 'outside', title: 'Other conversation' }] }
  const rows = phase => [{ role: 'user', taskRun: runId, phase, phases: 4, content: prompt, time: phase },
    { role: 'assistant', content: 'Validated sample ' + phase, time: phase + 1 }]
  let failure = false, delivered = 1
  const changes = []
  const handler = route => {
    const req = route.request().postDataJSON()
    const reply = data => route.fulfill({ json: { data } })
    if (req.op === 'state') return reply(model)
    if (req.op === 'messages') return reply(req.id === id ? Array.from({ length: delivered }, (_, n) => rows(n + 1)).flat() : [])
    if (req.op === 'taskStatus') return failure ? route.fulfill({ status: 503, json: { data: null } }) : reply(model.task)
    if (['taskStop', 'taskResume', 'taskStart', 'chat'].includes(req.op)) changes.push(req.op)
    return route.fallback()
  }
  const toggle = page.locator('#top [data-act=taskPanel]')
  const panel = page.locator('#taskPanel[open]')
  const phases = panel.locator('.panel-step')
  const draft = page.locator('#compose textarea')
  const typed = 'Leave this question in the composer'
  const fits = async () => assert.ok(await panel.evaluate(el =>
    el.getBoundingClientRect().right <= innerWidth && el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().left >= 0))
  await page.route(base + '/api', handler)
  try {
    await page.setViewportSize({ width: 1280, height: 800 })
    await checkpoint(page)
    await page.goto(base + '/#/chats/' + id)
    await page.reload()
    await draft.fill(typed)
    await toggle.waitFor({ timeout: 3500 })
    assert.equal(await panel.count(), 0)
    await toggle.press('Enter')
    await panel.waitFor()
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true')
    assert.ok(await panel.evaluate(el => !el.matches(':modal')))
    assert.ok(await page.locator('#feed').evaluate(el =>
      el.getBoundingClientRect().right <= document.querySelector('#taskPanel').getBoundingClientRect().left + 1))
    assert.ok(await draft.isEditable())
    assert.ok(await page.locator('#feed [data-act=taskStop]').isVisible())
    assert.ok(await page.locator('#feed .task-usage').isHidden())
    assert.match(await panel.locator('.panel-remaining').innerText(), /3/)
    assert.equal(await phases.count(), 4)
    assert.equal(await panel.locator('[data-state=active]').count(), 2)
    assert.equal(await panel.locator('[data-fake]').count(), 0)
    assert.equal(await panel.locator('[data-jump]').count(), 1)
    assert.match(await panel.innerText(), /26/)
    await fits()
    const first = panel.locator('[data-jump="1"]')
    await first.focus()
    model.task = { ...task, ...counts(3, [1, 1, 1, 0]), updated: 2 }
    await panel.locator('.panel-usage', { hasText: '39' }).waitFor()
    assert.ok(await first.evaluate(el => el === document.activeElement))
    failure = true
    await panel.locator('.panel-warning:not(:empty)').waitFor()
    const unconfirmed = await page.evaluate(async () => (await import('/i18n.js')).tr('Not confirmed'))
    assert.equal(await panel.locator('.panel-current b').innerText(), unconfirmed)
    assert.equal(await panel.locator('[data-jump]').count(), 1)
    failure = false
    model.task = { ...model.task, partner: undefined, staged: 3, updated: 3 }
    await panel.locator('[data-state=staged]').waitFor()
    assert.equal(await panel.locator('.panel-warning:not(:empty)').count(), 0)
    assert.equal(await panel.locator('[data-jump="3"]').count(), 0)
    await first.press('Enter')
    await page.locator('[data-task-report="1"]:focus').waitFor()
    assert.ok(await panel.isVisible())
    await panel.locator('[data-card]').click()
    await page.locator('#feed .task-card:focus').waitFor()
    assert.ok(await page.locator('#feed .task-usage').isVisible())
    assert.equal(await draft.inputValue(), typed)
    await toggle.click()
    await page.setViewportSize({ width: 900, height: 650 })
    await page.locator('#taskPanel:modal').waitFor()
    await page.mouse.click(100, 215)
    await panel.waitFor({ state: 'detached' })
    assert.ok(await toggle.evaluate(el => document.activeElement === el))
    await toggle.click()
    await page.setViewportSize({ width: 320, height: 640 })
    await page.locator('#taskPanel:modal').waitFor()
    await fits()
    await page.keyboard.press('Escape')
    await panel.waitFor({ state: 'detached' })
    assert.ok(await toggle.evaluate(el => document.activeElement === el))
    assert.equal(await draft.inputValue(), typed)
    await toggle.click()
    await first.click()
    await panel.waitFor({ state: 'detached' })
    await page.locator('[data-task-report="1"]:focus').waitFor()
    await toggle.click()
    delivered = 4
    model.busy = false
    model.task = { ...task, ...counts(4, [1, 1, 1, 1]), completed: 4, partner: undefined, updated: 4, status: 'completed' }
    await panel.locator('[data-jump="4"]').waitFor()
    assert.equal(await panel.locator('.panel-remaining').count(), 0)
    assert.equal(await panel.locator('[data-state=saved]').count(), 4)
    await fits()
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.locator('#taskPanel[open]:not(:modal)').waitFor()
    await page.locator('#rail .recent [data-act=open][data-id=outside]').click()
    await page.waitForURL('**/#/chats/outside')
    assert.equal(await page.locator('#taskPanel').count(), 0)
    assert.equal(await toggle.count(), 0)
    assert.deepEqual(changes, [])
    console.log('PASS  live task panel follows budgets and reports, preserves chat drafts, closes on route changes and handles mobile focus')
  } finally {
    await page.unroute(base + '/api', handler)
    await page.setViewportSize(size)
  }
}
