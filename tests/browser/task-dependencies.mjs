import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { base, state, checkpoint } from './fixture.mjs'

async function checkReportReceipts(page) {
  const failures = await page.evaluate(async () => {
    const { taskReports, taskResultLoaded, taskMessagesBehind } = await import('/chat/tasks.js')
    const runId = 'c'.repeat(32)
    const task = { runId, prompt: 'Check the release', phases: 2, completed: 2, status: 'completed' }
    const header = { role: 'user', taskRun: runId, phase: 2, phases: 2, content: 'Phase 2 of 2' }
    const plain = { role: 'assistant', content: 'Result' }
    const reply = { ...plain, taskReport: runId, base: 1, attempt: 'first' }
    const retry = { ...header, taskAttempt: 'retry' }
    const final = { ...reply, attempt: 'retry' }
    const trace = { role: 'observation', content: 'Evidence' }
    const failures = []
    function check(name, rows, index) {
      const links = taskReports(task, rows)
      const found = index !== undefined
      if (links.size !== Number(found) || (found && links.get(index) !== 2) ||
          taskResultLoaded(task, rows) !== found || taskMessagesBehind(task, rows) === found) failures.push(name)
    }
    check('legacy', [{ ...header, content: 'Review' }, plain], 1)
    check('parallel', [header, trace, reply], 2)
    check('latest attempt', [header, reply, retry, trace, final], 4)
    check('unanswered retry', [header, reply, retry])
    check('stale attempt', [retry, reply])
    check('missing receipt', [retry, plain])
    check('partial receipt', [header, { ...plain, taskReport: runId }])
    check('changed phase label', [{ ...header, content: 'Phase 1 of 2' }, reply])
    check('foreign run', [header, { ...reply, taskReport: 'other' }])
    check('wrong phase', [header, { ...reply, base: 0 }])
    check('invalid attempt', [header, { ...reply, attempt: '../first' }])
    check('scheduled reply', [header, { ...reply, job: 'daily' }])
    check('local reply', [header, { ...reply, local: true }])
    check('foreign trace', [header, { ...trace, taskRun: 'other' }, reply])
    check('duplicate reply', [header, reply, plain])
    check('replayed receipt', [header, reply, { role: 'user', content: 'Later' }, reply])
    return failures
  })
  assert.deepEqual(failures, [], 'Report links and final result availability must agree')
}

async function checkMissionChat(page) {
  const id = 'mission', runId = 'c'.repeat(32)
  const headline = 'Fix the <img data-untrusted> counter'
  const goal = headline + '\n\nPreserve the contract. Check empty input and a single item.'
  const path = 'src/main.rt'
  const old = '// <img data-untrusted>\nfn before() {}'
  const input = '// </pre><button data-untrusted>change</button> ' + 'x'.repeat(180) + '\nfn after() {}'
  // Use the host's actual envelope, without starting a session or running a model.
  const prompt = execFileSync('python3', ['-I', '-B', '-c', [
    'import json, sys', 'sys.path.insert(0, "runtime/develop")', 'from develop import request',
    'sys.stdout.write(request(*json.load(sys.stdin), mission=True))',
  ].join('\n')], { input: JSON.stringify([goal, { [path]: old }]), encoding: 'utf8' })
  const title = 'Replace <img data-untrusted>'
  const summary = 'Keep <b data-untrusted>the original</b> contract.'
  const answer = JSON.stringify({ title, summary, edits: [{ path, old, input }] })
  const task = { id, runId, prompt, phases: 4, completed: 4, status: 'completed', parallelism: 2,
    callLimit: 16, callsUsed: 5, workerCalls: [1, 1, 1, 1, 1], updated: 1, error: '',
    reviewState: 'approved', reviewKey: 'a'.repeat(32), repairs: 0, reviewNote: 'Matches the source.',
    outline: ['Plan', 'Inspect', 'Review', 'Propose'], dependencies: [[], [1], [1], [1, 2, 3]] }
  const generated = prompt.slice(0, 64)
  const model = { ...state, busy: false, jobs: [], sessions: [{ id, title: generated }], task }
  const rows = ['Plan', 'Inspect', 'Review', answer].flatMap((content, index) => [
    { role: 'user', taskRun: runId, phase: index + 1, phases: 4, time: index * 2 + 1,
      content: index ? 'Phase ' + (index + 1) + ' of 4' : prompt },
    { role: 'assistant', taskReport: runId, base: index, attempt: String(index + 1).repeat(32),
      time: index * 2 + 2, content },
  ])
  const handler = route => {
    const req = route.request().postDataJSON()
    const reply = data => route.fulfill({ json: { data } })
    if (req.op === 'state') return reply(model)
    if (req.op === 'taskStatus') return reply(model.task)
    if (req.op === 'messages' && req.id === id) return reply(rows)
    return route.fallback()
  }
  const size = page.viewportSize()
  const card = page.locator('#feed .task-card')
  const report = page.locator('#feed .msg[data-task-report="4"]')
  const patch = report.locator('.mission-patch')
  const original = page.locator('#feed details.mission-input')
  const edit = patch.locator('details.mission-edit')
  const raw = report.locator('details.mission-json')
  const roles = card.locator('.task-usage .mission-roles li')
  const headers = page.locator('#feed .task-phase .mission-role')
  const checkTitle = async expected => {
    assert.deepEqual(await page.locator('#top > .clip').allTextContents(), [expected])
    assert.deepEqual(await page.locator('#rail .recent [data-id=mission] .clip').allTextContents(), [expected])
    assert.equal(await page.locator('#top [data-untrusted], #rail [data-untrusted]').count(), 0)
  }
  const checkRoles = async counts => {
    const names = await page.evaluate(async () => {
      const { tr } = await import('/i18n.js')
      return ['Planner', 'Source researcher', 'Boundary researcher', 'Implementer', 'Reviewer'].map(tr)
    })
    const usage = await roles.allTextContents()
    assert.equal(usage.length, names.length)
    for (const [i, name] of names.entries()) {
      assert.ok(usage[i].includes(name), usage[i])
      assert.deepEqual(usage[i].match(/\d+ \/ \d+/g), [counts[i] + ' / ' + (i < 3 ? 4 : 2)])
    }
    assert.deepEqual((await headers.allTextContents()).map(text => text.trim()), names.slice(0, 4))
  }
  const reload = async () => {
    await checkpoint(page)
    await page.reload()
    await report.waitFor()
  }
  const checkDraftLink = async (expected, finalLinked = true) => {
    const panel = page.locator('#taskPanel[open]')
    await page.locator('#top [data-act=taskPanel]').click()
    await panel.locator('[data-jump="3"]').waitFor()
    assert.equal(await panel.locator('[data-jump="4"]').count(), Number(finalLinked))
    assert.equal(await panel.locator('[data-untrusted]').count(), 0)
    const links = panel.locator('[data-edit]')
    assert.equal(await links.count(), expected ? 1 : 0)
    if (expected) {
      assert.equal((await links.textContent()).trim(), path)
      assert.equal(await edit.evaluate(el => el.open), false)
      await links.click()
      assert.ok(await edit.locator(':scope > summary').evaluate(el => el === document.activeElement))
      assert.equal(await edit.locator('.added').innerText(), input)
      assert.ok(await edit.locator('.added').isVisible())
    }
    await panel.locator('[data-close]').click()
    await panel.waitFor({ state: 'detached' })
  }
  await page.route(base + '/api', handler)
  try {
    await page.goto(base + '/#/chats/mission')
    await reload()
    await checkTitle(headline)
    await checkRoles(task.workerCalls)
    assert.equal(await page.locator('#feed .msg.user > span').textContent(), goal)
    assert.equal(await card.locator('.task-goal').textContent(), headline)
    assert.equal(await patch.locator('strong').textContent(), title)
    assert.ok((await patch.innerText()).includes(summary))
    for (const [disclosure, expected] of [[original, prompt], [raw, answer]]) {
      const pre = disclosure.locator(':scope > pre')
      assert.equal(await pre.isVisible(), false)
      await disclosure.locator(':scope > summary').press('Enter')
      assert.equal(await pre.isVisible(), true)
      assert.equal(await pre.textContent(), expected)
    }
    assert.ok((await edit.locator(':scope > summary').innerText()).includes(path))
    await edit.locator(':scope > summary').click()
    assert.equal(await edit.locator('.removed').innerText(), old)
    assert.equal(await edit.locator('.added').innerText(), input)
    assert.equal(await page.locator('#feed [data-untrusted]').count(), 0)
    await page.setViewportSize({ width: 1280, height: 800 })
    await edit.locator(':scope > summary').press('Enter')
    await checkDraftLink(true)
    for (const viewport of [{ width: 320, height: 640 }, { width: 1280, height: 800 }]) {
      await page.setViewportSize(viewport)
      assert.ok(await page.locator('#feed, .mission-patch, .mission-input, .mission-edit, .mission-json, .mission-roles, .task-phase')
        .evaluateAll(nodes => nodes.every(el => el.scrollWidth <= el.clientWidth + 1 &&
          el.getBoundingClientRect().right <= innerWidth + 1)))
      await card.locator('.task-reports [data-id="4"]').press('Enter')
      assert.ok(await report.evaluate(el => el === document.activeElement))
      await report.locator('[data-act=taskOverview]').press('Enter')
      assert.ok(await card.evaluate(el => el === document.activeElement))
    }
    // User-assigned chat names survive a fresh read of a valid mission.
    model.sessions[0].title = 'Manual <img data-untrusted> title'
    model.task = { ...task, callsUsed: 8, workerCalls: [1, 3, 2, 1, 1] }
    await reload()
    await checkTitle(model.sessions[0].title)
    await checkRoles(model.task.workerCalls)
    model.sessions[0].title = generated
    // An ordinary task can reuse the chat ID, copy the exact prompt and reply with proposal JSON.
    for (const workerCalls of [undefined, [1, 1, 1, 2, 1]]) {
      model.task = { ...task, workerCalls }
      await reload()
      await checkTitle(generated)
      assert.equal(await roles.count(), 0)
      assert.equal(await headers.count(), 0)
      assert.equal(await card.locator('.task-goal').textContent(), prompt)
      assert.equal(await original.count(), 0)
      assert.equal(await patch.count(), 0)
      assert.ok((await report.innerText()).includes('"edits"'))
      await checkDraftLink(false)
    }
    model.task = task
    rows[0].content = 'Different goal'
    await reload()
    assert.equal(await card.locator('[data-act=taskReport][data-id="1"]').count(), 0)
    assert.equal(await original.count(), 0)
    assert.equal(await patch.count(), 0)
    rows[0].content = prompt
    // A real proposal with the wrong attempt stays readable but cannot become a linked draft.
    rows.at(-2).taskAttempt = 'other-attempt'
    await checkpoint(page)
    await page.reload()
    await card.locator('.task-reports [data-id="3"]').waitFor()
    assert.equal(await report.count(), 0)
    assert.equal(await card.locator('[data-act=taskReport][data-id="4"]').count(), 0)
    assert.equal(await page.locator('#feed .mission-patch').count(), 0)
    assert.ok((await page.locator('#feed').innerText()).includes('"edits"'))
    await checkDraftLink(false, false)
    delete rows.at(-2).taskAttempt
    rows.at(-1).content = '{"title":"Spoof",' + answer.slice(1)
    await reload()
    assert.equal(await patch.count(), 0)
    assert.ok((await report.innerText()).includes('Spoof'))
    await checkDraftLink(false)
    assert.equal(await page.locator('#feed [data-untrusted]').count(), 0)
    console.log('PASS  mission chat preserves the exact prompt and diff, ordinary tasks cannot impersonate it')
  } finally {
    await page.unroute(base + '/api', handler)
    await page.setViewportSize(size)
  }
}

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
    // Measure both updates against the settled page. Its entrance moves
    // the whole feed by six pixels without scrolling the focused row.
    const top = await reading.evaluate(async el => {
      await Promise.all(el.closest('#feed').getAnimations().map(animation => animation.finished))
      el.scrollIntoView({ block: 'center' })
      el.focus({ preventScroll: true })
      return el.getBoundingClientRect().top
    })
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
  await checkReportReceipts(page)
  await checkMissionChat(page)
}
