import assert from 'node:assert/strict'
import { base } from './fixture.mjs'
import { assertChecks } from './develop-recheck.mjs'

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
  const checking = { ...scope, focused: true, stage: 'verifying', checkStage: 'proof', task }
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
    assert.equal(await dialog.locator('.develop-pr,.develop-checks,.develop-actions,.develop-recheck,textarea').count(), 0)
    await close()
  }
  await page.route(base + '/api', handler)
  try {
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
    answer = status = { ...checking, stage: 'mission', task: { ...task, completed: 0, reviewState: 'checking' } }
    await choose()
    await submit.click()
    await stop.waitFor()
    assert.deepEqual(writes.splice(0), [{ ...start, focused: true }])
    const header = dialog.locator('.develop-head')
    assert.match(await header.innerText(), /Focused/)
    assert.match(await header.innerText(), /0 \/ 1.*2 \/ 4.*1,234/s)
    assert.equal(await dialog.locator('.develop-checks').count(), 0)
    const roles = dialog.locator('.hex-roles')
    await roles.locator('summary').click()
    assert.equal(await roles.locator('li').count(), 2)
    assert.match(await roles.innerText(), /Implementer.*1 \/ 2.*Reviewer.*Working.*1 \/ 2/s)
    assert.doesNotMatch(await roles.innerText(), /Planner|researcher/)
    const spend = dialog.locator('.hex-usage')
    await spend.locator('summary').click()
    assert.equal(await spend.locator('.hex-cost').count(), 1)
    assert.match(await spend.innerText(), /Implementer.*Reviewer.*1,234/s)
    await fits()
    status = checking
    await dialog.locator('.develop-checks').waitFor()
    await assertChecks(dialog, 'verifying')
    status = ready
    await dialog.getByText('Rattle checks passed', { exact: true }).first().waitFor()
    await assertChecks(dialog, 'ready')
    assert.match(await header.innerText(), /1 \/ 1.*2 \/ 4/s)
    assert.equal(await dialog.locator('.develop-pr [role=region]').textContent(), ready.pr)
    await close()

    await page.setViewportSize({ width: 1280, height: 800 })
    // Review can finish just before the worker publishes its one report.
    // Surface approval without issuing a verdict or inventing a second phase.
    current = { ...checking, stage: 'mission', task: { ...task, completed: 0 } }
    await open()
    await stop.waitFor()
    await roles.locator('summary').click()
    assert.match(await roles.innerText(), /Reviewer.*Approved/s)
    assert.match(await header.innerText(), /0 \/ 1/)
    assert.equal(await dialog.locator('.develop-checks,.develop-pr,.develop-diff').count(), 0)
    await close()
    current = null
    for (limits of [null, [], { [other]: '5' }, { [file]: 0 }, { [file]: 1.5 },
      { [file]: 4097 }, { 'src/unlisted.rt': 5 }]) await rejected()
    limits = focusBytes
    for (const invalid of [
      { focused: 'true' }, { focused: undefined }, { files: info.files }, { task: undefined },
      ...[{ phases: 4 }, { completed: 0 }, { callLimit: 16 }, { callsUsed: 5 }, { reviewState: 'checking' },
        { partner: 3 }, { workerCalls: [1, 0, 0, 0, 1] }, { workerCalls: [0, 0, 0, 2, 0] },
        { phaseUsage: [{ ...usage, reportedTokens: 42 }] }].map(change => ({ task: { ...task, ...change } })),
    ]) {
      current = { ...ready, ...invalid }
      await rejected()
    }

    current = { ...failed, restored: true, restoredFrom: '5'.repeat(32) }
    const request = { op: 'developRecheck', id, run: current.run, confirmed: true }
    const retryRun = '6'.repeat(32)
    answer = { ...ordinary, run: retryRun, recheck: true }
    await open()
    await retry.click()
    await dialog.getByText(/Retry unconfirmed/).waitFor()
    assert.deepEqual(writes.splice(0), [request])
    await close()
    answer = { ...ready, run: retryRun, recheck: true }
    await open()
    await retry.waitFor()
    await assertChecks(dialog, 'stopped')
    await retry.click()
    await dialog.getByText('Rattle checks passed', { exact: true }).first().waitFor()
    await assertChecks(dialog, 'ready')
    assert.ok(await dialog.getByText('Usage is from the original mission.', { exact: true }).isVisible())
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
