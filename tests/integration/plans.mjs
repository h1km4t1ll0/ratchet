import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'

export async function testPlans(root, other, operator, drive, scripts) {
  const { contract, verified, broken, nextJob } = scripts
  // The scheduled script generator must enforce the same repair boundary as tools.
  const scheduleRequest = { input: 'Check the condition at nine', offset: '0' }
  const scheduleReply = script => JSON.stringify({ title: 'Check', cron: '0 9 * * *', script })
  await assert.rejects(drive('plan', scheduleRequest, (m, i) => {
    if (i) assert.match(m.at(-1).content, /has goals/)
    return scheduleReply(i ? contract.replace('#[total]', '') : broken)
  }), /Repair changed the Rattle contract/)
  const restored = JSON.parse(await drive('chat', { id: 'preserve-contract', intent: 'schedule', ...scheduleRequest }, (m, i) => {
    if (i) assert.match(m.at(-1).content, /has goals/)
    return scheduleReply(i ? contract : broken)
  }))
  assert.equal(restored.script, contract)
  assert.equal(restored.sample, 'ok')
  assert.equal(restored.proof, verified.proof)
  await root('decidePlan', { id: 'preserve-contract', token: restored.token, decision: 'cancel' })
  console.log('PASS  scheduled repairs preserve totality and accept the corrected implementation')
  const planId = 'in-chat'
  const planCommand = { id: planId, input: 'Set a reminder', offset: '420' }
  const replyPlan = () =>
    JSON.stringify({ title: 'Tea', cron: '0 9 * * *', script: 'fn run() { hex::post("Tea time"); }' })
  await assert.rejects(operator('chat', { ...planCommand, intent: 'schedule' }))
  await assert.rejects(root('chat', { ...planCommand, intent: 'schedule', access: 'read' }))
  const proposed = JSON.parse(
    await drive('chat', planCommand, (m, i) =>
      i ? replyPlan() : JSON.stringify({ tool: 'schedule', input: 'Drink tea daily at 9' }),
    ),
  )
  assert.equal(proposed.offset, '420')
  assert.equal(proposed.checked, 'post')
  assert.equal(proposed.sample, 'Tea time')
  assert.match(proposed.proof, /^[a-f0-9]{64}$/)
  assert.equal((await root('verifyScript', { script: proposed.script })).proof, proposed.proof)
  assert.equal((await root('state')).jobs.length, 0)
  const updated = JSON.parse(
    await drive('chat', { ...planCommand, intent: 'schedule', revision: proposed.token }, (m, i) => {
      if (!i) return JSON.stringify({ ...JSON.parse(replyPlan()), script: 'fn run() { missing(); }' })
      assert.match(m.at(-1).content, /rattle build/)
      return replyPlan()
    }),
  )
  const save = { ...updated, id: planId, decision: 'save', proof: '0'.repeat(64) }
  await assert.rejects(root('decidePlan', { ...save, token: proposed.token }))
  await assert.rejects(other('decidePlan', save))
  await assert.rejects(operator('decidePlan', save))
  await assert.rejects(root('decidePlan', { ...save, script: 'fn run() { missing(); }' }), /rattle build/)
  assert.equal((await root('state')).jobs.length, 0)
  await root('decidePlan', save)
  await assert.rejects(root('decidePlan', save))
  assert.equal((await root('state')).jobs.length, 1)
  assert.ok((await root('messages', { id: planId })).at(-1).content.includes('#/scripts/' + updated.token))
  await drive('chat', { id: planId, input: 'Did the schedule change?' }, m => {
    assert.match(m.at(-4).content, /Replaced by a newer draft/)
    assert.match(m.at(-2).content, /Task enabled/)
    assert.ok(m.at(-2).content.includes('#/scripts/' + updated.token))
    assert.doesNotMatch(JSON.stringify(m), /Awaiting user confirmation/)
    return 'The revised schedule is active'
  })
  assert.equal(
    await root('chat', { id: planId, intent: 'links', input: 'Give me a link to the knowledge base' }),
    '[Knowledge base](#/knowledge)',
  )
  // Reuse the actual plan and the two distinct verified executables from
  // this suite. No request field may substitute a digest during a save.
  const attached = { ...updated, id: updated.token, executable: verified.proof, proof: verified.proof }
  const firstView = await nextJob()
  assert.equal(firstView.executable, updated.proof)
  await root('pauseJob', attached)
  await root('editJob', { ...attached, base: firstView, title: 'Later', cron: '0 11 * * *' })
  await assert.rejects(root('editJob', { ...attached, base: firstView }), /Task changed/)
  assert.equal((await nextJob()).next, 0)
  assert.equal((await nextJob()).executable, updated.proof)
  assert.equal((await root('previewScript', attached)).proof, updated.proof)
  assert.deepEqual(await root('runJob', { ...attached, receipt: 'status' }), { id: attached.id, ok: true })
  assert.equal((await root('state')).history.at(-1).result, 'Tea time')
  assert.equal((await nextJob()).next, 0)
  assert.notEqual(verified.proof, updated.proof)
  const edited = { ...attached, script: contract, executable: updated.proof, proof: updated.proof }
  const oldView = await nextJob()
  await root('editJob', { ...edited, base: oldView })
  await assert.rejects(root('editJob', { ...attached, base: oldView, title: 'Stale' }), /Task changed/)
  await root('resumeJob', edited)
  assert.equal((await nextJob()).executable, verified.proof)
  assert.equal((await root('verifyScript', edited)).proof, verified.proof)
  assert.equal(await root('runJob', edited), true)
  assert.equal((await root('state')).history.at(-1).result, 'ok')
  console.log('PASS  saved schedule keeps the reviewed executable until a checked source replacement')
  await root('unschedule', { id: updated.token })
  if (process.env.RATCHET_TEST_CRON === '1') {
    const script = 'fn run() { let mut n = 0; for i in 1..=10 { n += i; } println!("{n}"); }'
    const draft = JSON.parse(await drive('chat', { id: 'clock', input: '/cron Every minute add the numbers 1 to 10' },
      () => JSON.stringify({ title: 'Sum', cron: '* * * * *', script })))
    assert.equal(draft.sample, '55')
    assert.match(draft.proof, /^[a-f0-9]{64}$/)
    await root('decidePlan', { ...draft, id: 'clock', decision: 'save' })
    const opened = await nextJob()
    const due = opened.next
    const report = { id: 'job-' + draft.token }
    let rows = []
    while (!rows.length && Date.now() < due + 30000) {
      await delay(1500)
      rows = await root('messages', report)
    }
    assert.equal(rows.at(-1)?.content, '55')
    assert.ok((await nextJob()).next > due)
    assert.equal((await nextJob()).executable, draft.proof)
    await root('editJob', { ...opened, base: opened, title: 'After tick' })
    const renamed = await nextJob()
    assert.ok(renamed.next > due)
    assert.equal(renamed.title, 'After tick')
    assert.equal(renamed.executable, draft.proof)
    await root('unschedule', { id: draft.token })
    console.log('PASS  /cron → chat approval → actual scheduler tick → report 55')
  }
  console.log('PASS  model-created plan, revision, explicit approval, replay protection, internal links')
}
