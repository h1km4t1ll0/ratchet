import assert from 'node:assert/strict'
import { base } from './fixture.mjs'

// Each line pairs one real role or verification step with its own status.
// The combined usage chart belongs to the disclosure below this list.
async function milestones(dialog, states, attempts) {
  const root = dialog.locator('#develop > [role=status]')
  const steps = root.locator('.develop-steps')
  const labels = ['Implementer', 'Reviewer', 'Rattle proof and verdict', 'Offline engine tests']
  assert.equal(await dialog.locator('.hex-roles,.develop-checks').count(), 0)
  assert.equal(await root.locator('progress').count(), 0)
  assert.doesNotMatch(await root.innerText(), /Agent phases|[01] \/ 1|Planner|researcher/)
  assert.ok(await steps.isVisible())
  assert.deepEqual(await steps.locator('li > span').allInnerTexts(), labels)
  assert.deepEqual(await steps.locator('li > b').allInnerTexts(), states)
  assert.deepEqual(await steps.locator('li > small').allInnerTexts(), attempts)
  assert.equal(await steps.locator('li > svg:visible').count(), 4)
  assert.equal(await steps.locator('[aria-current=step]').count(), states.includes('Working') ? 1 : 0)
}

export async function checkFocused(page, { open, close, dialog, fits, draft, typed, info, changes }) {
  const size = page.viewportSize()
  const [file, other] = info.files
  const id = new URL(page.url()).hash.split('/').at(-1)
  const goal = '雪ab'
  const focusBytes = { [file]: 5 }
  const scope = { run: info.token, goal, base: info.base, files: [file] }
  const start = { op: 'developStart', id, token: info.token, base: info.base, files: [file], input: goal, confirmed: true }
  const usage = { callsUsed: 2, meteredCalls: 2, reportedTokens: 1234 }
  const task = { ...usage, phases: 1, callLimit: 4, completed: 1, reviewState: 'approved',
    workerCalls: [0, 0, 0, 1, 1], phaseUsage: [usage] }
  const row = (callsUsed, meteredCalls, reportedTokens) => ({ callsUsed, meteredCalls, reportedTokens })
  const idle = row(0, 0, 0)
  const split = (impl, review) => [idle, idle, idle, impl, review]
  const costs = split(row(1, 1, 1000), row(1, 1, 234))
  const measured = { ...task, workerUsage: costs }
  const checking = { ...scope, focused: true, stage: 'verifying', checkStage: 'proof', task }
  const patchStats = [[3, 2]]
  const stats = dialog.locator('.develop-stats')
  const proof = dialog.locator('[data-check=proof] .develop-proof-step')
  const label = '<img data-fake>Untrusted patch label'
  const noPreview = async () => {
    assert.equal(await dialog.locator('.develop-pr,.develop-diff,[data-fake]').count(), 0)
    assert.doesNotMatch(await dialog.textContent(), /Untrusted patch label|Unreleased source|Unreleased PR/)
  }
  const ready = { ...scope, focused: true, task, stage: 'ready', branch: 'hex/draft-focused',
    revision: 'f'.repeat(40), pr: 'Verified change' }
  const failed = { ...checking, stage: 'stopped', reason: 'proof', canRecheck: true }
  const ordinary = { ...scope, stage: 'starting' }
  const submit = dialog.getByRole('button', { name: 'Start mission', exact: true })
  const focused = dialog.getByRole('radio', { name: 'Focused', exact: true })
  const full = dialog.getByRole('radio', { name: 'Full research', exact: true })
  const text = dialog.locator('textarea')
  const box = name => dialog.getByRole('checkbox', { name, exact: true })
  const retry = dialog.getByRole('button', { name: 'Retry verification', exact: true })
  const stop = dialog.getByRole('button', { name: 'Stop', exact: true })
  const writes = []
  let answer = ordinary, status = ordinary, current = null, limits = focusBytes
  const handler = route => {
    const req = route.request().postDataJSON()
    if (!req.op.startsWith('develop')) return route.fallback()
    const reply = data => route.fulfill({ json: { data } })
    if (req.op === 'developInfo') return reply({ ...info, focusBytes: limits, current })
    if (req.op === 'developStatus') return reply(status)
    writes.push(req)
    if (req.op === 'developStop') return route.fulfill({ status: 503, json: {} })
    return reply(answer)
  }
  const choose = async () => {
    await open()
    await text.fill('  ' + goal + '\n')
    await box(file).check()
    assert.ok(await focused.isChecked())
    assert.ok(await submit.isEnabled())
    assert.match(await dialog.innerText(), /entire selected file.*4 model calls.*independent review/s)
    assert.doesNotMatch(await dialog.innerText(), /16 model calls/)
  }
  const rejected = async () => {
    await open()
    await dialog.getByText(/Mission details changed/).waitFor()
    assert.equal(await dialog.locator('.develop-pr,.develop-steps,.develop-actions,.develop-recheck,textarea').count(), 0)
    await close()
  }
  await page.route(base + '/api', handler)
  try {
    // The checkbox that just received a click must not jump away when
    // the budget or the explanation changes. Keep both modes in place.
    for (const [width, height] of [[1280, 900], [390, 844], [320, 550]]) {
      await page.setViewportSize({ width, height })
      await open()
      await text.fill(goal)
      const source = box(file)
      await source.evaluate(async el => {
        await Promise.all(el.closest('dialog').getAnimations().map(a => a.finished))
        el.scrollIntoView({ block: 'nearest' })
      })
      const measure = () => source.evaluate(el => el.getBoundingClientRect().top)
      const before = await measure()
      await source.check()
      const after = await measure()
      assert.ok(Math.abs(after - before) <= 1, `Selecting a file moved it by ${after - before}px at ${width}px`)
      assert.ok(await focused.isChecked())
      assert.equal(await dialog.locator('#developShare [aria-hidden=false]').count(), 1)
      assert.match(await submit.getAttribute('aria-describedby'), /developConsent/)
      assert.match(await submit.ariaSnapshot(), /Start mission/)
      await focused.press('ArrowRight')
      assert.ok(await full.isChecked())
      assert.ok(Math.abs(await measure() - before) <= 1)
      await full.press('ArrowLeft')
      await source.uncheck()
      assert.ok(Math.abs(await measure() - before) <= 1)
      assert.ok(await focused.isDisabled() && await full.isDisabled())
      assert.equal(await dialog.locator('input:checked').count(), 0)
      assert.match(await dialog.innerText(), /Up to 4 calls.*Up to 16 calls.*Select files to see what Codex will receive/s)
      assert.ok(await submit.isDisabled())
      await source.press('Space')
      assert.ok(await focused.isChecked())
      await focused.press('ArrowRight')
      assert.ok(await full.isChecked())
      assert.ok(Math.abs(await measure() - before) <= 1)
      await fits()
      await close()
      assert.deepEqual(writes, [])
    }
    await page.setViewportSize({ width: 320, height: 550 })
    await choose()
    await fits()
    await text.fill(goal + '!')
    assert.ok(await focused.isChecked())
    assert.ok(await submit.isDisabled())
    assert.ok(await dialog.getByText(/Focused mode needs one file/).isVisible())
    await text.fill(goal)
    assert.ok(await submit.isEnabled())
    await box(other).check()
    assert.ok(await submit.isDisabled())
    await fits()
    await box(other).uncheck()
    await full.check()
    assert.match(await dialog.innerText(), /16 model calls/)
    await text.fill(' ' + goal)
    assert.ok(await full.isChecked())
    assert.deepEqual(writes, [])
    await submit.click()
    await stop.waitFor()
    assert.deepEqual(writes.splice(0), [start])
    await close()
    await open()
    await text.fill(goal)
    await box(other).check()
    assert.ok(await focused.isDisabled() && await full.isChecked() && await submit.isEnabled())
    await close()

    // A reply cannot silently change the approved route, even at startup.
    await choose()
    await submit.click()
    await dialog.getByText(/Start unconfirmed/).waitFor()
    assert.deepEqual(writes.splice(0), [{ ...start, focused: true }])
    await close()
    answer = status = { ...checking, stage: 'mission', elapsedSeconds: 58, patchStats,
      task: { ...task, completed: 0, reviewState: 'checking' } }
    await choose()
    await submit.click()
    await stop.waitFor()
    assert.deepEqual(writes.splice(0), [{ ...start, focused: true }])
    const header = dialog.locator('.develop-head')
    assert.match(await header.innerText(), /Focused/)
    assert.match(await header.innerText(), /2 \/ 4.*1,234/s)
    const pair = ['1 / 2', '1 / 2']
    const passed = ['Saved', 'Approved', 'Passed', 'Passed']
    await milestones(dialog, ['Saved', 'Working', 'Pending', 'Pending'], pair)
    assert.ok(await stats.isHidden())
    const activeStep = await dialog.locator('[aria-current=step]').elementHandle()
    const elapsed = dialog.locator('time')
    assert.equal(await elapsed.innerText(), '00:58')
    assert.equal(await elapsed.getAttribute('datetime'), 'PT58S')
    status = { ...status, elapsedSeconds: 61 }
    await page.waitForResponse(response => response.url() === base + '/api' &&
      response.request().postDataJSON().op === 'developStatus')
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    assert.ok(await activeStep.evaluate(el => el.isConnected), 'An unchanged poll replaced the active step')
    assert.equal(await elapsed.innerText(), '01:01')
    await fits()
    assert.ok(await dialog.locator('.develop-steps').evaluate(el =>
      el.getBoundingClientRect().bottom <= document.querySelector('#develop .develop-actions').getBoundingClientRect().top))
    const spend = dialog.locator('.hex-usage')
    await spend.locator('summary').click()
    // Older engines supply only the aggregate. Never apportion it by call count.
    assert.equal(await spend.locator('summary').innerText(), 'Usage by phase')
    assert.equal(await spend.locator('.hex-cost').count(), 1)
    assert.match(await spend.innerText(), /Implementer.*Reviewer.*1,234/s)
    await fits()
    // A worker can stop sending updates even while the bridge responds.
    // Freeze the last sample without marking a check passed or replaying a command.
    status = { ...checking, proofStep: 'gate', workerDelayed: true, elapsedSeconds: 3661 }
    await dialog.getByText('No update from the worker for 30 seconds. The mission may still be running.').waitFor()
    await milestones(dialog, ['Saved', 'Approved', 'Not confirmed', 'Not confirmed'], pair)
    assert.equal(await elapsed.innerText(), '1:01:01')
    assert.ok(await proof.isHidden())
    assert.ok(await stop.isEnabled())
    assert.ok(await spend.evaluate(el => el.open))
    await fits()
    // Display validated counts during verification. Even a parseable diff
    // and PR in the same response are private until the ready receipt.
    const preview = { ...checking, proofStep: 'gate', patchStats, label, pr: 'Unreleased PR',
      diff: 'diff --git a/' + file + ' b/' + file + '\n--- a/' + file + '\n+++ b/' + file +
        '\n@@ -1,2 +1,3 @@\n-a\n-b\n+Unreleased source\n+b\n+c\n' }
    status = { ...preview, elapsedSeconds: 3669 }
    await dialog.locator('[data-check=proof][aria-current=step]').waitFor()
    assert.equal(await elapsed.innerText(), '1:01:09')
    assert.equal(await dialog.locator('[role=alert]').innerText(), '')
    await milestones(dialog, ['Saved', 'Approved', 'Working', 'Pending'], pair)
    assert.equal(await proof.innerText(), '1 / 3 · Checking gate contracts')
    const control = await stop.elementHandle()
    assert.ok(await stats.isVisible())
    assert.match(await stats.innerText(), /Changed files · 1.*\+3.*−2/s)
    await noPreview()
    await fits()
    const counts = await stats.elementHandle()
    status = { ...preview, elapsedSeconds: 3670 }
    await dialog.getByText('1:01:10', { exact: true }).waitFor()
    assert.ok(await counts.evaluate(node => node.isConnected), 'An elapsed-time poll replaced unchanged patch counts')
    for (const [proofStep, text] of [['theorem', '2 / 3 · Proving the engine'], ['verdict', '3 / 3 · Checking the executable']]) {
      status = { ...preview, proofStep, elapsedSeconds: 3671 }
      await proof.filter({ hasText: text }).waitFor()
      assert.equal(await proof.innerText(), text)
      assert.ok(await control.evaluate(el => el.isConnected && !el.disabled))
      assert.equal(await header.locator('h3').innerText(), 'Checking the change')
      assert.doesNotMatch(await dialog.locator('.develop-steps').innerText(), /Passed/)
      await fits()
    }
    assert.ok(await spend.evaluate(el => el.open))
    status = { ...preview, checkStage: 'tests', elapsedSeconds: '<img data-fake>' }
    await dialog.locator('[data-check=tests][aria-current=step]').waitFor()
    assert.ok(await elapsed.isHidden())
    assert.equal(await dialog.locator('[data-fake]').count(), 0)
    await milestones(dialog, ['Saved', 'Approved', 'Not confirmed', 'Working'], pair)
    assert.ok(await proof.isHidden())
    assert.match(await stats.innerText(), /Changed files · 1.*\+3.*−2/s)
    await noPreview()
    status = { ...ready, elapsedSeconds: 90000, patchStats }
    await dialog.getByText('Rattle checks passed', { exact: true }).first().waitFor()
    assert.equal(await elapsed.innerText(), '25:00:00')
    await milestones(dialog, passed, pair)
    assert.ok(await stats.isHidden())
    assert.match(await header.innerText(), /2 \/ 4/)
    assert.equal(await dialog.locator('.develop-pr [role=region]').textContent(), ready.pr)
    await close()

    await page.setViewportSize({ width: 1280, height: 800 })
    current = status = preview
    await open()
    await stats.waitFor()
    await noPreview()
    status = { ...failed, proofStep: 'theorem', patchStats }
    await retry.waitFor()
    assert.ok(await proof.isHidden())
    assert.ok(await stats.isHidden())
    assert.doesNotMatch(await dialog.innerText(), /Changed files/)
    await noPreview()
    await close()

    // Stats are display-only. Invalid rows cannot disable Stop, name a
    // file, expose a preview or authorize a different mission.
    for (const extra of [
      { stage: 'applying' }, { task: undefined }, { task: { ...task, completed: 0 } },
      { task: { ...task, completed: 0, reviewState: 'checking' } },
      ...[null, [], [[1, true]], [[0, 0]], [[1, 0], [1, 0]], [[1, -1]], [[0.5, 1]],
        [[65537, 0]], [[0, 65537]], [[label, 2]], [[3, 2, label]], [{ added: 3, removed: 2, label }]]
        .map(patchStats => ({ patchStats })),
    ]) {
      current = status = { ...preview, ...extra }
      await open()
      await stop.waitFor()
      assert.ok(await stop.isEnabled())
      assert.ok(await stats.isHidden())
      assert.doesNotMatch(await dialog.innerText(), /Changed files/)
      await noPreview()
      await close()
    }
    assert.deepEqual(writes, [])
    for (const change of [{ task: undefined }, { task: { ...task, completed: 0 } }, { stage: 'applying' },
      { proofStep: label }, { proofStep: 'constructor' }, { proofStep: ['gate'] }]) {
      current = status = { ...preview, ...change }
      await open()
      await stop.waitFor()
      assert.ok(await proof.isHidden() && await stop.isEnabled())
      await noPreview()
      await close()
    }
    // A selection is not a change. Use only the affected file from the
    // original allowlist and keep the disclosure open through a phase change.
    current = status = { ...scope, stage: 'verifying', checkStage: 'proof', files: info.files,
      task: { completed: 4, callLimit: 16, reviewState: 'approved', ...row(5, 5, 111), workerCalls: [1, 1, 1, 1, 1] },
      proofStep: 'theorem', patchStats: [[0, 0], [9, 3]] }
    await open()
    await stats.locator('summary').click()
    assert.equal(await proof.innerText(), '2 / 3 · Proving the engine')
    assert.deepEqual(await stats.locator('code').allTextContents(), [info.files[1]])
    assert.match(await stats.locator('summary').innerText(), /Changed files · 1.*\+9.*−3/s)
    await fits()
    status = { ...current, checkStage: 'tests' }
    await dialog.getByRole('heading', { name: 'Offline engine tests', exact: true }).waitFor()
    assert.ok(await proof.isHidden())
    assert.ok(await stats.evaluate(el => el.open))
    await close()
    // Review can finish just before the worker publishes its one report.
    // Surface approval without issuing a verdict or inventing a second phase.
    current = status = { ...checking, stage: 'mission', task: { ...task, completed: 0 } }
    await open()
    await stop.waitFor()
    await milestones(dialog, ['Saved', 'Approved', 'Pending', 'Pending'], pair)
    assert.equal(await dialog.locator('.develop-pr,.develop-diff').count(), 0)
    await close()
    current = status = { ...checking, stage: 'mission' }
    await open()
    await stop.waitFor()
    await milestones(dialog, ['Saved', 'Approved', 'Pending', 'Pending'], pair)
    await close()
    current = status = { ...ordinary, focused: true }
    await open()
    await stop.waitFor()
    await milestones(dialog, Array(4).fill('Pending'), [])
    await close()

    // A proposed draft can await local source checks before the reviewer
    // is called. The review state alone cannot establish that call.
    const first = { callsUsed: 1, meteredCalls: 1, reportedTokens: 515 }
    const writing = { ...task, ...first, phaseUsage: [first], completed: 0,
      workerCalls: [0, 0, 0, 1, 0], reviewState: 'requested' }
    current = status = { ...ordinary, focused: true, stage: 'mission', task: writing }
    await open()
    await stop.waitFor()
    await milestones(dialog, ['Working', 'Pending', 'Pending', 'Pending'], ['1 / 2', '0 / 2'])
    await close()
    current = status = { ...current, task: { ...writing, reviewState: 'checking' } }
    await open()
    await stop.waitFor()
    await milestones(dialog, ['Saved', 'Pending', 'Pending', 'Pending'], ['1 / 2', '0 / 2'])
    assert.match(await header.innerText(), /Checking the change/)
    await close()

    // A correction returns to the implementer without inventing a new role.
    const correction = (reviewState, reviews) => {
      const spent = { ...usage, callsUsed: 2 + reviews }
      return { ...task, ...spent, completed: 0, reviewState, phaseUsage: [spent], workerCalls: [0, 0, 0, 2, reviews] }
    }
    current = status = { ...ordinary, focused: true, stage: 'mission', task: correction('repairing', 1) }
    await open()
    await stop.waitFor()
    await milestones(dialog, ['Working', 'Pending', 'Pending', 'Pending'], ['2 / 2', '1 / 2'])
    await stop.click()
    await dialog.getByText(/Stop unconfirmed/).waitFor()
    await milestones(dialog, Array(4).fill('Not confirmed'), ['2 / 2', '1 / 2'])
    assert.deepEqual(writes.splice(0), [{ op: 'developStop', id, run: scope.run }])
    await close()
    current = status = { ...ordinary, focused: true, stage: 'mission', task: correction('checking', 2) }
    await open()
    await stop.waitFor()
    await milestones(dialog, ['Saved', 'Working', 'Pending', 'Pending'], ['2 / 2', '2 / 2'])
    await close()
    current = { ...current, stage: 'stopped', reason: 'review', task: correction('rejected', 2) }
    await open()
    await dialog.getByText('The proposal did not pass review.').waitFor()
    await milestones(dialog, ['Saved', 'Rejected', 'Not confirmed', 'Not confirmed'], ['2 / 2', '2 / 2'])
    await close()
    current = { ...current, task: correction('rejected', 0) }
    await open()
    await dialog.getByText('The proposal did not pass review.').waitFor()
    await milestones(dialog, ['Error', 'Not confirmed', 'Not confirmed', 'Not confirmed'], ['2 / 2', '0 / 2'])
    await close()

    // A correction contributes to the same worker's counters. A new
    // measurement keeps the disclosure open and the summary focused.
    const showCosts = async (totals, coverage = []) => {
      assert.equal(await spend.locator('summary').innerText(), 'Reported tokens')
      assert.ok(await spend.evaluate(el => el.open))
      assert.deepEqual(await spend.locator('.hex-cost > span').allInnerTexts(), ['Implementer', 'Reviewer'])
      assert.deepEqual(await spend.locator('.hex-cost b').allInnerTexts(), totals)
      assert.deepEqual(await spend.locator('.hex-cost small').allInnerTexts(), coverage)
      assert.equal(await spend.locator('progress').count(), totals.filter(value => value !== '—').length)
    }
    const liveCorrection = (impl, review) => {
      const total = row(4, impl.meteredCalls + review.meteredCalls, impl.reportedTokens + review.reportedTokens)
      return { ...ordinary, stage: 'mission', focused: true, task: { ...correction('checking', 2),
        ...total, phaseUsage: [total], workerUsage: split(impl, review) } }
    }
    current = status = liveCorrection(row(2, 1, 1400), row(2, 0, 0))
    await open()
    await spend.locator('summary').press('Enter')
    const summary = await spend.locator('summary').elementHandle()
    await showCosts(['1,400', '—'], ['(1 / 2)', '(0 / 2)'])
    status = liveCorrection(row(2, 1, 1400), row(2, 1, 540))
    await spend.getByText('540', { exact: true }).waitFor()
    assert.ok(await summary.evaluate(el => el.isConnected && document.activeElement === el))
    await showCosts(['1,400', '540'], ['(1 / 2)', '(1 / 2)'])
    assert.match(await header.innerText(), /4 \/ 4.*1,940.*2 \/ 4/s)
    // Even an increasing overall figure cannot hide a regressing role.
    status = liveCorrection(row(2, 1, 1399), row(2, 2, 700))
    await dialog.getByText(/Mission details changed/).waitFor()
    assert.equal(await dialog.locator('.hex-usage,.develop-actions,.develop-pr').count(), 0)
    await close()
    current = status = liveCorrection(row(2, 0, 0), row(2, 0, 0))
    await open()
    await spend.locator('summary').press('Enter')
    await showCosts(['—', '—'], ['(0 / 2)', '(0 / 2)'])
    assert.doesNotMatch(await header.innerText(), /Reported tokens/)
    await close()

    // The full profile also reconciles each research phase independently,
    // even if the totals still agree after two rows are swapped.
    const research = [row(1, 1, 100), row(1, 1, 200), row(1, 1, 300)]
    const fullTask = { completed: 4, reviewState: 'approved', callLimit: 16, ...row(5, 5, 1834),
      workerCalls: [1, 1, 1, 1, 1], phaseUsage: [...research, usage], workerUsage: [...research, ...costs.slice(3)] }
    for (const change of [{ workerCalls: undefined }, { workerCalls: [1, 1, 1, 2, 0] },
      { reportedTokens: 1835 }, { phaseUsage: [research[1], research[0], research[2], usage] },
      { phaseUsage: [...research, { ...usage, extra: true }] }]) {
      current = { ...ready, focused: undefined, task: { ...fullTask, ...change } }
      await rejected()
    }
    for (const workerUsage of [null, [], costs.slice(1), [...costs, idle], [null, ...costs.slice(1)],
      [row(1, 0, 0), ...costs.slice(1)], split({ ...costs[3], unknown: true }, costs[4]),
      split(row(2, 1, 1000), costs[4]), split(row(1, 1, 999), costs[4]),
      split(row(1, 1, -1), row(1, 1, 1235)), split(row(1, 1, 0.5), row(1, 1, 1233.5)),
      split(row(1, true, 1000), costs[4]), split(row(1, 0, 1000), row(1, 2, 234)),
      split(row(1, 0, 0), row(1, 1, 1234))]) {
      current = { ...ready, task: { ...task, workerUsage } }
      await rejected()
    }
    const huge = row(2, 2, 2 ** 32)
    for (const change of [{ phaseUsage: undefined }, { ...huge, phaseUsage: [huge],
      workerUsage: split(row(1, 1, 2 ** 32), row(1, 1, 0)) }]) {
      current = { ...ready, task: { ...measured, ...change } }
      await rejected()
    }
    current = null
    for (limits of [null, [], { [other]: '5' }, { [file]: 0 }, { [file]: 1.5 },
      { [file]: 4097 }, { 'src/unlisted.rt': 5 }]) await rejected()
    limits = focusBytes
    for (const invalid of [
      { focused: 'true' }, { focused: undefined }, { files: info.files }, { task: undefined }, { proofMemory: true },
      ...[{ phases: 4 }, { completed: 0 }, { callLimit: 16 }, { callsUsed: 5 }, { reviewState: 'checking' },
        { partner: 3 }, { workerCalls: [1, 0, 0, 0, 1] }, { workerCalls: [0, 0, 0, 2, 0] },
        { phaseUsage: [{ ...usage, reportedTokens: 42 }] }].map(change => ({ task: { ...task, ...change } })),
    ]) {
      current = { ...ready, ...invalid }
      await rejected()
    }

    for (const invalid of [{ proofMemory: 1 }, { reason: 'setup' }, { checkStage: 'tests' }]) {
      current = { ...failed, proofMemory: true, ...invalid }
      await rejected()
    }
    current = { ...failed, task: measured, proofMemory: true, restored: true, restoredFrom: '5'.repeat(32) }
    const request = { op: 'developRecheck', id, run: current.run, confirmed: true }
    const retryRun = '6'.repeat(32)
    answer = { ...ordinary, run: retryRun, recheck: true }
    await open()
    await dialog.getByText(/Docker ran out of memory during the Rattle proof/).waitFor()
    assert.doesNotMatch(await dialog.innerText(), /Rattle verification failed/)
    assert.deepEqual(writes, [])
    await milestones(dialog, ['Saved', 'Approved', 'Error', 'Not confirmed'], pair)
    await retry.click()
    await dialog.getByText(/Retry unconfirmed/).waitFor()
    assert.deepEqual(writes.splice(0), [request])
    await close()
    answer = { ...ready, task: measured, run: retryRun, recheck: true }
    await open()
    await retry.waitFor()
    await milestones(dialog, ['Saved', 'Approved', 'Error', 'Not confirmed'], pair)
    await spend.locator('summary').click()
    await showCosts(['1,000', '234'])
    await retry.click()
    await dialog.getByText('Rattle checks passed', { exact: true }).first().waitFor()
    await milestones(dialog, passed, pair)
    assert.ok(await dialog.getByText('Usage is from the original mission.', { exact: true }).isVisible())
    await spend.locator('summary').click()
    await showCosts(['1,000', '234'])
    assert.match(await header.innerText(), /2 \/ 4.*1,234/s)
    assert.deepEqual(writes.splice(0), [request])
    await close()
    current = null
    await open()
    assert.equal(await text.inputValue(), typed)
    await close()
    assert.equal(await draft.inputValue(), typed)
    assert.deepEqual(changes, [])
    console.log('PASS  focused missions bind consent to the smaller budget, actual roles, verification and retry')
  } finally {
    await page.unroute(base + '/api', handler)
    await page.setViewportSize(size)
  }
}
