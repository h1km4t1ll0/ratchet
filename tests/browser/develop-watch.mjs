import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { checkMissionView } from './mission-view.mjs'

const origin = 'http://127.0.0.1:51387'
const assets = new Map([
  ['/', 'runtime/develop/watch.html'],
  ['/watch.js', 'runtime/develop/watch.js'],
  ['/share.js', 'runtime/develop/share.js'],
  ['/watch.css', 'runtime/develop/watch.css'],
  ['/mark.svg', 'web/mark.svg'],
  ['/hex.webp', 'web/hex.webp'],
])
const key = 'private-test_fragment-123'
const now = Date.UTC(2026, 11, 19, 12)
const injection = '<img src="/probe" onerror="window.injected = true">'
const run = {
  branch: 'hex/draft-watch', base: 'a'.repeat(40), mode: 'full', stage: 'mission',
  goal: 'Review ' + injection, files: ['src/tasks/' + 'a'.repeat(70) + '.rt'], started: now - 90000, updated: now,
  task: { completed: 1, partner: 3, callsUsed: 4, callLimit: 16, meteredCalls: 3, reportedTokens: 5124,
    outline: ['Identify the input', 'Check the source', injection, 'Propose the change'] },
}
const workers = {
  ...run.task, workerCalls: [2, 1, 1, 0, 0], dependencies: [[], [1], [1], [1, 2, 3]],
}
const patch = {
  ...run, updated: now + 22000, stage: 'verifying', title: 'Validate the results', summary: injection, reviewNote: 'Checked ' + injection,
  diff: 'diff --git a/src/lib.rt b/src/lib.rt\n@@ -1 +1 @@\n-previous\n+' + injection + 'x'.repeat(180) + '\n',
  task: { ...workers, completed: 4, partner: undefined, callsUsed: 8, workerCalls: [2, 1, 1, 2, 2],
    repairs: 1, reviewState: 'approved' },
}

async function checkSavedChat(page, poll, visible, fits) {
  const chat = page.locator('#chat')
  const reports = chat.locator('#chatMessages article.report')
  const first = reports.first()
  const disclosure = first.locator('details.report-more')
  const summary = disclosure.locator(':scope > summary')
  const report = first.locator('.report-text')
  const cleared = async () => {
    assert.ok(await chat.isHidden())
    for (const id of ['chatGoal', 'chatMessages', 'chatActivity'])
      assert.equal(await page.textContent('#' + id), '', 'Private content remained in #' + id)
  }
  await cleared()
  const plan = 'Review the boundary.\n' + 'x'.repeat(650) + '\n' + injection + '\n</details><button>Accept</button>'
  const source = 'Source report unique to the previous branch'
  const initial = { ...run, branch: 'hex/draft-reports', updated: now + 60000, task: workers, chat: [plan] }
  await poll(initial)
  await visible('#branch', initial.branch)
  assert.ok(await chat.isVisible())
  assert.equal(await chat.locator('#chatGoal').textContent(), initial.goal)
  assert.equal(await reports.count(), 1)
  assert.equal(await first.locator('.report-role').textContent(), 'Planner')
  assert.ok(await report.isHidden())
  await summary.press('Enter')
  assert.ok(await report.isVisible())
  assert.equal(await report.textContent(), plan)
  assert.equal(await chat.locator('img, script, [onerror], button').count(), 0)
  assert.ok(await fits(), 'An expanded report must fit the 320px viewer')
  assert.ok(await summary.evaluate(el => el === document.activeElement))

  // Publishing the next report must not rebuild an open disclosure under the reader.
  await poll({ ...initial, updated: now + 62000, chat: [plan, source], task: {
    ...workers, partner: undefined, completed: 2, callsUsed: 5, workerCalls: [2, 2, 1, 0, 0],
  } })
  await visible('#progress', '2 of 4 saved')
  assert.deepEqual(await reports.locator('.report-role').allTextContents(), ['Planner', 'Source researcher'])
  assert.equal(await reports.last().locator('.report-text').textContent(), source)
  assert.ok(await summary.evaluate(el => el === document.activeElement), 'Polling lost disclosure focus')
  assert.ok(await report.isVisible())
  assert.ok(await fits())

  // Identical report text on a different branch still belongs to a different mission.
  await page.setViewportSize({ width: 1280, height: 800 })
  await poll({ ...initial, branch: 'hex/draft-next', goal: 'Another goal', updated: now + 64000 })
  await visible('#branch', 'hex/draft-next')
  assert.equal(await chat.locator('#chatGoal').textContent(), 'Another goal')
  assert.equal(await reports.count(), 1)
  assert.ok(await report.isHidden())
  assert.ok(!(await page.textContent('body')).includes(source))
  assert.ok(await fits())
  await summary.press('Enter')
  assert.ok(await report.isVisible())
  await poll(null, 403)
  await visible('#status', 'Access denied')
  await cleared()
  assert.ok(!(await page.textContent('body')).includes(plan))
  await poll({ ...initial, updated: now + 66000 })
  await visible('#branch', initial.branch)
  assert.ok(await chat.isVisible())
  await poll({ ...run, task: { ...workers, partner: undefined, staged: 3 }, updated: now + 68000 })
  await visible('#branch', run.branch)
  await cleared()
  assert.equal(await page.evaluate(() => window.injected), undefined)
}

async function checkRecheck(page, poll, visible, fits) {
  const original = 'draft-A_9-' + 'x'.repeat(60)
  const retry = { ...patch, recheckOf: original, updated: now + 90000, chat: ['Saved plan'] }
  const cleared = async () => {
    assert.ok(await page.locator('#recheck').isHidden())
    assert.equal(await page.textContent('#recheckOf'), '')
    assert.equal(await page.textContent('#callsTitle'), 'Codex calls')
    assert.ok(!(await page.textContent('body')).includes(original))
  }
  await cleared()
  await page.setViewportSize({ width: 320, height: 640 })
  await poll({ ...retry, stage: 'starting', task: undefined, chat: [] })
  await visible('#recheck', original)
  await visible('#recheck', 'No new model calls')
  await visible('#recheck', 'Verification must still pass')
  assert.ok(await fits(), 'The longest allowed draft ID must wrap on mobile')

  // A saved task cannot establish fresh provider activity, even during the mission stage.
  await poll({ ...retry, stage: 'mission', task: workers })
  await visible('#stage', 'Loading saved reports')
  assert.equal(await page.locator('#plan [data-state=active], #chatActivity:visible').count(), 0)
  await poll(retry)
  await visible('#stage', 'Checking the patch')
  await visible('#recheck', 'saved reports, review and usage')
  await visible('#callsTitle', 'Saved Codex calls')
  await visible('#calls', '8 / 16')
  await visible('#tokens', '5,124')
  await visible('#review', 'Approved after correction')
  await visible('#chatMessages', 'Saved plan')
  assert.equal(await page.textContent('#chatActivity'), '')
  assert.equal(await page.locator('#proof[data-passed]').count(), 0)
  assert.ok(await fits())
  await page.setViewportSize({ width: 1280, height: 800 })
  await poll({ ...retry, stage: 'ready' })
  await visible('#proof[data-passed]', 'passed')
  await visible('#recheck', original)
  assert.doesNotMatch(await page.innerText('#recheck'), /must still pass/)
  assert.ok(await fits())

  // Even with matching checkout metadata, changing the source must reset private evidence.
  await poll({ ...run, updated: retry.updated, task: workers, chat: [] })
  await visible('#stage', 'Parallel research')
  await cleared()
  await visible('#chatActivity', 'Working in parallel')
  assert.equal(await page.textContent('#chatMessages'), '')
  assert.equal(await page.textContent('#note'), '')
  assert.equal(await page.textContent('#diff'), '')
  assert.equal(await page.locator('#proof[data-passed], #review[data-approved]').count(), 0)
  for (const recheckOf of ['draft-', original + 'x', 'draft-../bad', ['draft-A'], null]) {
    await poll({ ...retry, recheckOf })
    await visible('#status', 'Disconnected')
    await cleared()
  }
  await poll({ ...retry, stage: 'stopped', recheckOf: 'draft-A' })
  await visible('#recheck', 'draft-A')
  await visible('#proof', 'Stopped without a verified draft')
  await poll(null, 401)
  await visible('#status', 'Access denied')
  await cleared()
  assert.ok(!(await page.textContent('body')).includes('Saved plan'))
}

async function checkVerification(page, poll, visible, fits) {
  const retryDraft = 'draft-watch'
  const current = { ...patch, updated: now + 150000, retryDraft, proofStep: 'theorem' }
  const stopped = { ...current, stage: 'stopped', checkStage: 'proof' }
  const command = page.locator('#retryCommand')
  const hidden = async () => {
    assert.ok(await page.locator('#retry').isHidden())
    assert.equal(await command.textContent(), '')
  }
  const shown = async id => {
    await visible('#retry', 'No new Codex calls')
    assert.equal(await command.textContent(), './ratchet develop --recheck ' + id)
    assert.ok(await fits())
  }
  for (const [checkStage, name] of [
    ['setup', 'Rattle inputs'], ['interface', 'Interface export'],
    ['proof', 'Rattle proofs and verdict'], ['tests', 'Offline engine tests'],
  ]) {
    await poll({ ...current, checkStage, mode: checkStage === 'interface' ? 'interface' : 'full' })
    await visible('#stage', 'Verifying · ' + name)
    if (checkStage === 'proof') await visible('#proof', '2 / 3 · Proving the engine')
    else await visible('#proof', name + ' in progress.')
    await hidden()
    assert.equal(await page.locator('#proof[data-passed]').count(), 0)
  }
  await poll({ ...current, checkStage: 'tests', updated: now - 30000 })
  await visible('#status', 'No heartbeat')
  assert.doesNotMatch(await page.innerText('#mission'), /Offline engine tests/)
  await hidden()
  await poll(stopped)
  await visible('#stage', 'Stopped · Rattle proofs and verdict')
  await visible('#proof', 'Stopped without a verified draft')
  assert.equal(await page.locator('#proof[data-passed], #retry :is(button,input,form,a)').count(), 0)
  await shown(retryDraft)
  await command.click()
  assert.equal(await page.evaluate(() => getSelection().toString()), await command.textContent())
  await poll(null, 503)
  await visible('#status', 'Disconnected')
  await hidden()
  await poll({ ...current, stage: 'ready', mode: 'interface', checkStage: null })
  await visible('#stage', 'Unverified draft')
  await shown(retryDraft)
  await poll({ ...current, stage: 'ready', checkStage: 'tests' })
  await visible('#proof[data-passed]', 'passed')
  await hidden()

  await page.setViewportSize({ width: 320, height: 640 })
  const source = 'draft-' + 'Z'.repeat(64)
  const recheck = { ...stopped, recheckOf: source, retryDraft: source }
  await poll(recheck)
  await visible('#recheck', source)
  await shown(source)
  // A retry must use the original draft, even when the new branch matches a different ID.
  await poll({ ...recheck, retryDraft, checkStage: 'tests' })
  await visible('#stage', 'Stopped · Offline engine tests')
  await hidden()
  for (const [index, fields] of [
    { checkStage: undefined }, { checkStage: injection }, { retryDraft: undefined },
    { retryDraft: 'draft-other' }, { retryDraft: [retryDraft] },
    ...[source + 'x', 'draft-a;echo unsafe', 'draft-z\nls', 'draft-../bad', 'draft-' + injection]
      .map(value => ({ retryDraft: value, branch: 'hex/' + value })),
  ].entries()) {
    const goal = 'Invalid retry ' + index
    await poll({ ...stopped, ...fields, goal })
    await visible('#goal', goal)
    await hidden()
    assert.equal(await page.locator('#mission img, #mission [onerror]').count(), 0)
  }
  await poll(stopped)
  await shown(retryDraft)
  await poll({ ...run, branch: 'hex/draft-new', updated: current.updated })
  await visible('#branch', 'hex/draft-new')
  await hidden()
  await poll(stopped)
  await shown(retryDraft)
  await poll(null, 403)
  await visible('#status', 'Access denied')
  await hidden()
}

async function checkPreparation(page, poll, visible, fits) {
  const applying = { ...run, updated: now + 240000, task: patch.task, chat: ['Saved plan'],
    stage: 'applying', checkStage: 'prepare' }
  const stopped = { ...applying, stage: 'stopped' }
  const retry = page.locator('#retry')
  const unavailable = async () => {
    assert.ok(await retry.isHidden())
    assert.equal(await page.textContent('#retryCommand'), '')
    assert.doesNotMatch(await retry.textContent(), /approved Codex patch/)
  }
  const available = async id => {
    await visible('#stage', 'Stopped · Local patch preparation')
    await visible('#retry', 'Ratchet saved the approved Codex patch')
    await visible('#retry', 'Local preparation stopped before verification')
    await visible('#retry', 'No new Codex calls')
    assert.equal(await page.textContent('#retryCommand'), './ratchet develop --recheck ' + id)
    assert.equal(await page.locator('#proof[data-passed], #chatActivity:visible, #proposal:visible').count(), 0)
    assert.ok(await fits())
  }
  await page.setViewportSize({ width: 1280, height: 800 })
  await poll(applying)
  await visible('#stage', 'Preparing the patch locally')
  await visible('#chatActivity', 'Preparing the patch locally')
  await unavailable()
  // Model approval alone is insufficient without a saved, matching checkpoint.
  await poll(stopped)
  await visible('#stage', 'Mission stopped')
  await unavailable()
  await poll({ ...stopped, retryDraft: 'draft-watch' })
  await available('draft-watch')
  await poll({ ...stopped, retryDraft: 'draft-other' })
  await visible('#stage', 'Mission stopped')
  await unavailable()

  await page.setViewportSize({ width: 320, height: 640 })
  const replay = { ...stopped, recheckOf: 'draft-original', retryDraft: 'draft-original' }
  await poll(replay)
  await available('draft-original')
  await poll({ ...replay, retryDraft: 'draft-watch' })
  await visible('#stage', 'Mission stopped')
  await unavailable()
  await poll(replay)
  await available('draft-original')
  await poll({ ...replay, checkStage: 'proof' })
  await visible('#stage', 'Stopped · Rattle proofs and verdict')
  await visible('#retry', 'Run full verification')
  assert.doesNotMatch(await retry.textContent(), /Local preparation/)
}

async function checkPhaseUsage(page, poll, visible, fits) {
  const rows = page.locator('#plan .phase-tokens')
  const phaseUsage = [[2, 1, 100], [1, 1, 0], [1, 0, 0], [4, 1, 5024]]
    .map(([callsUsed, meteredCalls, reportedTokens]) => ({ callsUsed, meteredCalls, reportedTokens }))
  const task = { ...patch.task, phaseUsage }
  const saved = { ...patch, task, updated: now + 360000, recheckOf: 'draft-example' }
  await poll(saved)
  await visible('#plan .phase-tokens', '5,024 tokens')
  assert.deepEqual(await rows.allTextContents(), ['100 tokens · 1 of 2 calls metered', '0 tokens',
    'Tokens unreported', 'Implementation + review · 5,024 tokens · 1 of 4 calls metered'])
  assert.equal(await page.locator('#plan .worker-calls').last().innerText(), '2 / 2 calls')
  assert.equal(await page.innerText('#reviewCalls'), '2 / 2 calls')
  assert.ok(await fits())
  await page.setViewportSize({ width: 1280, height: 800 })
  assert.ok(await fits())
  const changed = fields => [{ ...phaseUsage[0], ...fields }, ...phaseUsage.slice(1)]
  for (const [i, invalid] of [
    { phaseUsage: undefined }, { phaseUsage: null }, { phaseUsage: phaseUsage.slice(1) },
    { workerCalls: undefined }, { workerCalls: [1, 2, 1, 2, 2] }, { reportedTokens: 5125 },
    { phaseUsage: changed({ extra: injection }) }, { phaseUsage: changed({ meteredCalls: true }) },
    { phaseUsage: changed({ meteredCalls: 3 }), meteredCalls: 5 },
    { phaseUsage: changed({ reportedTokens: 2 ** 32 }), reportedTokens: 2 ** 32 + 5024 },
  ].entries()) {
    const goal = 'Check invalid counters ' + i
    await poll({ ...saved, goal, task: { ...task, ...invalid } })
    await visible('#goal', goal)
    assert.deepEqual(await rows.allTextContents(), ['', '', '', ''])
  }
}

// Use a different context from the signed-in chat. Every request stays in the fixture.
export async function checkDevelopWatch(browser) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' })
  try {
    const page = await context.newPage()
    page.setDefaultTimeout(7500)
    const errors = [], requests = []
    let payload = null, status = 403
    page.on('pageerror', e => errors.push(e.message))
    await context.route('**/*', route => {
      const req = route.request()
      const headers = req.headers()
      const url = new URL(req.url())
      if (req.method() !== 'GET' || url.origin !== origin || url.search || headers.cookie || headers.referer?.includes(key))
        errors.push('Unexpected viewer request ' + req.url())
      if (url.pathname === '/progress') {
        requests.push(headers.authorization)
        return route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(payload) })
      }
      const asset = assets.get(url.pathname)
      if (!asset || headers.authorization) {
        errors.push('Unexpected asset or authorization ' + req.url())
        return route.abort()
      }
      return route.fulfill({ path: fileURLToPath(new URL('../../' + asset, import.meta.url)), headers: {
        'Content-Security-Policy': "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; object-src 'none'",
        'Cache-Control': 'no-store',
      } })
    })
    await page.clock.install({ time: now - 60000 })
    await page.clock.pauseAt(now)
    const visible = (selector, label) => page.locator(selector).filter({ hasText: label }).waitFor()
    const poll = async (value, code = 200) => {
      payload = value
      status = code
      const count = requests.length
      const [response] = await Promise.all([
        page.waitForResponse(origin + '/progress'),
        page.clock.fastForward(2000),
      ])
      await response.finished()
      assert.equal(requests.length, count + 1)
    }
    const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth &&
      [...document.querySelectorAll('.plan, #plan, aside, #proposal, pre, #chat, .report, .report-text')]
        .every(el => el.getBoundingClientRect().right <= innerWidth))
    const inert = async () => {
      assert.equal(await page.locator('body[data-live], #plan [data-state=active], #proof[data-passed]').count(), 0)
      assert.doesNotMatch(await page.innerText('#proof'), /passed/)
    }

    await page.goto(origin)
    await visible('#status', 'Private link required')
    assert.ok(await page.locator('#shareStatus').isHidden())
    assert.deepEqual(requests, [])
    await page.goto(origin + '/#' + key)
    await page.reload()
    await visible('#status', 'Access denied')
    assert.ok(await page.locator('#mission').isHidden())
    await poll(null)
    await visible('#emptyTitle', 'Waiting for a mission')
    assert.ok(await page.locator('#shareStatus').isHidden())
    await poll(run)
    await visible('#stage', 'Parallel research')
    await visible('#shareStatus:enabled', 'Show in Ratchet')
    assert.equal(context.pages().length, 1, 'Only the user can open a Ratchet tab')
    assert.equal(await page.innerText('#status'), 'Live')
    assert.equal(await page.innerText('#goal'), run.goal)
    assert.equal(await page.innerText('#progress'), '1 of 4 saved')
    assert.deepEqual(await page.locator('#plan li').evaluateAll(rows => rows.map(r => r.dataset.state)),
      ['saved', 'active', 'active', 'pending'])
    assert.equal(await page.innerText('#calls'), '4 / 16')
    assert.equal(await page.innerText('#tokens'), '5,124')
    assert.equal(await page.innerText('#coverage'), '3 of 4 calls metered')
    assert.equal(await page.locator('meter').evaluate(el => el.value), 4)
    const breakdown = page.locator('#plan .worker:visible, #reviewCalls:visible')
    assert.equal(await breakdown.count(), 0, 'Legacy totals give no per-worker usage')
    assert.ok(await fits())
    await poll({ ...run, task: workers })
    await visible('#plan .worker', 'Planner')
    assert.deepEqual(await page.locator('#plan .worker').allTextContents(),
      ['Planner', 'Source researcher', 'Boundary researcher', 'Implementer'])
    assert.deepEqual(await page.locator('#plan .worker-calls').allTextContents(),
      ['2 / 4 calls', '1 / 4 calls', '1 / 4 calls', '0 / 2 calls'])
    assert.equal(await page.innerText('#reviewCalls'), '0 / 2 calls')
    assert.deepEqual(await page.locator('#plan .inputs:visible').allTextContents(),
      ['Uses report 1', 'Uses report 1', 'Uses reports 1, 2, 3'])
    assert.equal(await page.locator('#plan [data-state=active]').count(), 2)
    assert.ok(await fits())
    await page.setViewportSize({ width: 320, height: 640 })
    assert.ok(await fits())
    await poll({ ...run, task: { ...workers, partner: undefined, staged: 3 } })
    await visible('#plan li[data-state=staged]', 'Awaiting publication')
    assert.equal(await page.locator('#plan [data-state=active]').count(), 1)
    assert.ok(await fits())
    await poll({ ...run, task: { ...workers, partner: undefined, callsUsed: 5, completed: 2,
      workerCalls: [2, 2, 1, 0, 0], dependencies: [[], [1], [2], [1, 2, 3]] } })
    await visible('#plan .inputs', 'Uses report 2')
    assert.equal(await page.locator('#plan [data-state=active]').count(), 1)
    await poll({ ...run, task: { ...workers, callsUsed: 6, workerCalls: [2, 3, 1, 0, 0],
      dependencies: [[], [1], [injection], [1, 2, 3]] } })
    await visible('#calls', '6 / 16')
    assert.equal(await breakdown.count(), 5)
    assert.equal(await page.locator('#plan .inputs:visible, #plan img').count(), 0)
    await poll({ ...run, task: { ...workers, callsUsed: 7 } })
    await visible('#calls', '7 / 16')
    assert.equal(await breakdown.count(), 0, 'An inconsistent total must not be attributed to workers')
    await poll(null, 503)
    await visible('#status', 'Disconnected')
    assert.ok(await page.locator('#shareStatus').isDisabled())
    await inert()
    assert.ok(await page.locator('#warning').isVisible())
    assert.equal(await page.innerText('#branch'), run.branch)
    await poll({ ...run, updated: now - 30000 })
    await visible('#status', 'No heartbeat')
    assert.ok(await page.locator('#shareStatus').isDisabled())
    await inert()

    await poll({ ...run, updated: now + 20000, task: { ...workers, completed: 3, partner: undefined,
      callsUsed: 6, workerCalls: [2, 1, 1, 1, 1], reviewState: 'checking' } })
    await visible('#review', 'Checking proposal')
    assert.equal(await page.innerText('#reviewCalls'), '1 / 2 calls')
    assert.equal(await page.locator('#plan [data-state=active]').count(), 0, 'The reviewer is checking the draft')
    await poll(patch)
    await visible('#stage', 'Checking the patch')
    assert.equal(await page.innerText('#review'), 'Approved after correction')
    assert.equal(await page.innerText('#reviewCalls'), '2 / 2 calls')
    assert.equal(await page.locator('#plan .worker-calls').last().innerText(), '2 / 2 calls')
    assert.equal(await page.innerText('#note'), patch.reviewNote)
    assert.equal(await page.textContent('#diff'), patch.diff)
    assert.equal(await page.locator('#diff .added').count(), 1)
    assert.equal(await page.locator('#diff .removed').count(), 1)
    assert.equal(await page.locator('#mission img, #mission script, #mission [onerror]').count(), 0)
    assert.equal(await page.evaluate(() => window.injected), undefined)
    assert.ok(await fits(), 'Wide source lines must scroll inside the patch on mobile')
    const selection = () => page.evaluate(() => [window.getSelection().toString(), document.querySelector('pre').scrollLeft])
    await page.evaluate(() => {
      window.getSelection().selectAllChildren(document.querySelector('#diff .removed'))
      document.querySelector('pre').scrollLeft = 64
    })
    const before = await selection()
    assert.match(before[0], /previous/)
    assert.ok(before[1] > 0)

    await poll({ ...patch, stage: 'stopped', stopReason: 'Codex timed out.' })
    await visible('#stage', 'Mission stopped')
    await visible('#warning', 'Codex timed out.')
    await inert()
    assert.deepEqual(await selection(), before, 'Refreshing an unchanged patch must preserve selection and scroll')
    await poll({ ...patch, stage: 'ready', mode: 'interface', revision: 'd'.repeat(40) })
    await visible('#stage', 'Unverified draft')
    assert.ok(await page.locator('#warning').isHidden())
    await inert()
    assert.match(await page.innerText('#proof'), /proof.*pending/)
    await poll({ ...patch, stage: 'ready', revision: 'e'.repeat(40) })
    await visible('#stage', 'Ready for review')
    assert.match(await page.innerText('#proof[data-passed]'), /proof.*passed/)
    assert.ok(await fits())
    await poll({ ...run, branch: 'hex/draft-another', stage: 'starting', task: undefined, updated: now + 30000 })
    await visible('#branch', 'hex/draft-another')
    assert.ok(await page.locator('#proposal').isHidden())
    for (const selector of ['#title', '#summary', '#diff', '#note', '#revision'])
      assert.equal(await page.textContent(selector), '', 'Previous mission remained in ' + selector)
    assert.equal(await page.innerText('#calls'), '— / 16')
    assert.equal(await page.innerText('#tokens'), '—')
    assert.equal(await breakdown.count(), 0)
    assert.equal(await page.locator('#plan .inputs:visible').count(), 0)
    assert.equal(await page.locator('#proof[data-passed], #review[data-approved]').count(), 0)
    await checkSavedChat(page, poll, visible, fits)
    await checkRecheck(page, poll, visible, fits)
    await checkVerification(page, poll, visible, fits)
    await checkPreparation(page, poll, visible, fits)
    await checkPhaseUsage(page, poll, visible, fits)
    await checkMissionView(page, poll, visible, fits, { patch, key })
    assert.ok(requests.every(auth => auth === 'Bearer ' + key))
    assert.ok(!(await page.content()).includes(key))
    assert.deepEqual(errors, [])
    console.log('PASS  the private mission viewer distinguishes fresh progress, verification and isolated drafts at 320px')
  } finally {
    await context.close()
  }
}
