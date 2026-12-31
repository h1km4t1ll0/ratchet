import assert from 'node:assert/strict'

// Exercise rendering on the live card, independently of polling's stale receipt protection.
export async function checkTaskMeasurements(card, task) {
  const update = patch => card.evaluate(async (el, snapshot) => {
    const { refreshTaskUsage } = await import('/chat/mission.js')
    refreshTaskUsage(el, snapshot)
  }, { ...task, ...patch })
  const totals = card.locator('.task-usage')
  const details = card.locator('.phase-usage')
  const report = card.locator('.task-reports [data-act=taskReport]')
  await report.focus()
  for (const patch of [{ meteredCalls: task.callsUsed + 1 }, { reportedTokens: -1 },
    { reportedTokens: '<img data-invalid>' }, { reportedTokens: { toLocaleString: null } }]) {
    await update(patch)
    assert.equal(await totals.locator(':scope > span').count(), 1)
    assert.match(await totals.innerText(), /4 \/ 12/)
    assert.equal(await card.locator('.phase-usage, [data-invalid]').count(), 0)
  }

  await update({ reportedTokens: 0, phaseUsage: task.phaseUsage.map(row => ({ ...row, reportedTokens: 0 })) })
  assert.match(await totals.innerText(), /0 \(2 \/ 4\)/)
  assert.equal(await details.locator('tbody td').nth(1).textContent(), '0 (1 / 2)')
  assert.ok(await report.evaluate(el => el === document.activeElement))
  await details.locator('summary').focus()
  await update({ callLimit: undefined, callsUsed: undefined })
  assert.equal(await card.locator('.task-usage, .phase-usage').count(), 0)
  assert.ok(await card.evaluate(el => el === document.activeElement))

  await report.focus()
  await update({})
  await update({})
  assert.equal(await card.locator('.task-reports + .task-usage + .phase-usage + .task-review').count(), 1)
  assert.equal(await card.locator('.task-usage, .phase-usage').count(), 2)
  assert.ok(await report.evaluate(el => el === document.activeElement))
}
