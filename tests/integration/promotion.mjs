import assert from 'node:assert/strict'

export async function testPromotion(root, other, operator, drive, cfg) {
  await assert.rejects(root('chat', { input: '/propose memory optimize' }), /disabled/)
  await root('config', { ...cfg, tools: cfg.tools + ',propose' })
  assert.match(await root('chat', { input: '/help' }), /\/propose/)
  assert.doesNotMatch(await operator('chat', { input: '/help' }), /propose|remember|write/)
  await assert.rejects(operator('chat', { input: '/propose memory optimize' }), /Permission denied/)
  await assert.rejects(root('chat', { input: '/propose auth change' }))
  await assert.rejects(operator('patches'))
  for (const allow of [false, true]) {
    const result = await drive(
      'chat',
      { id: 'review', input: 'Improve Ratchet', access: 'full' },
      (m, i) => {
        if (!i) return JSON.stringify({ tool: 'propose', path: 'memory', input: 'Revise a comment' })
        if (allow && i === 1) {
          assert.match(m.at(-1).content, /File memory.rt/)
          return JSON.stringify({
            old: 'Signed-free character trigram counts',
            input: 'Character trigram counts',
            test: 'Compare recall results',
          })
        }
        assert.match(m.at(-1).content, allow ? /saved/ : /rejected/)
        return 'done'
      },
      allow,
      'propose',
    )
    assert.equal(result, 'done')
    assert.equal((await root('patches')).length, Number(allow))
  }
  const [patch] = await root('patches')
  assert.equal(patch.status, 'ready')
  assert.equal((await root('patch', { id: patch.id })).task, 'Revise a comment')
  assert.equal((await root('patch', { id: patch.id })).base, undefined)
  await assert.rejects(operator('patch', { id: patch.id }))
  assert.deepEqual(await other('patches'), [])
  await assert.rejects(other('patch', { id: patch.id }))
  await root('config', cfg)
  console.log('PASS  code proposals, approval, role checks and tenant separation')
  await root('teach', { input: 'convert blue', expected: 'Blue' })
  const original = (await root('state')).cases[0]
  const edit = { id: '0', original, input: 'convert blue', expected: 'BLUE' }
  await assert.rejects(operator('editCase', edit), /Insufficient/)
  await root('editCase', edit)
  await assert.rejects(root('deleteCase', { id: '0', original }), /list changed/)
  await assert.rejects(root('editCase', edit), /list changed/)
  await assert.rejects(root('holdout', { input: ' convert blue ', expected: 'BLUE' }), /already exists/)
  await root('holdout', { input: 'keep green', expected: 'GREEN' })
  function respond(m) {
    const system = m[0].content
    if (system.includes('Improve the workspace')) {
      assert.ok(!JSON.stringify(m).includes('GREEN'))
      return 'Capitalize the result'
    }
    if (m.at(-1).content === 'keep green') return system.includes('regress') ? 'wrong' : 'GREEN'
    return system.includes('Capitalize') || system.includes('regress') ? 'BLUE' : 'blue'
  }
  assert.equal(await drive('try', { input: 'regress' }, respond), false)
  const early = await root('state')
  assert.equal(early.policy, '')
  assert.equal(early.evaluations.at(-1).reason, 'regression')
  assert.ok(early.report[0].results.every(x => x.repeat === null))
  assert.equal(await drive('evolve', {}, respond), true)
  const accepted = await root('state')
  assert.equal(accepted.policy, 'Capitalize the result')
  assert.equal(accepted.evaluations.at(-1).repeat.confirmed, 1)
  assert.equal(accepted.evaluations.at(-1).reason, 'confirmed_gain')
  assert.deepEqual(accepted.report[0].results.map(x => x.repeat), [
    { ok: false, trialOk: true, confirmed: true, regression: false },
    { ok: true, trialOk: true, confirmed: false, regression: false },
  ])
  assert.equal(accepted.report[0].time, accepted.evaluations.at(-1).time)
  assert.deepEqual(
    accepted.report[0].results.map((x) => [x.holdout, x.actual, x.trial, x.trialOk]),
    [
      [false, 'blue', 'BLUE', true],
      [true, 'GREEN', 'GREEN', true],
    ],
  )
  assert.equal(await drive('eval', {}, respond), true)
  await root('rollback')
  assert.equal((await root('state')).policy, '')
  assert.equal((await root('state')).evaluations.length, 2)
  // Both runs go from 0/2 to 1/2, but the passing case changes.
  const alternating = ['miss', 'miss', 'BLUE', 'miss', 'miss', 'miss', 'GREEN', 'miss']
  assert.equal(await drive('try', { input: 'Unstable rule' }, (_, i) => alternating[i]), false)
  const unstable = await root('state')
  assert.equal(unstable.policy, '')
  assert.equal(unstable.evaluations.at(-1).verdict, 'reject')
  assert.equal(unstable.evaluations.at(-1).reason, 'unconfirmed_gain')
  assert.deepEqual(unstable.report[0].results.map(x => [x.trialOk, x.repeat.trialOk]), [[true, false], [false, true]])
  assert.deepEqual(unstable.evaluations.at(-1).repeat, { before: 0, after: 1, lost: 0, confirmed: 0 })
  // A repeatable gain on the first case cannot hide a new failure on the holdout.
  const lateLoss = ['miss', 'GREEN', 'BLUE', 'GREEN', 'BLUE', 'miss', 'miss', 'GREEN']
  assert.equal(await drive('try', { input: 'Late failure' }, (_, i) => lateLoss[i]), false)
  const late = await root('state')
  assert.equal(late.policy, '')
  assert.equal(late.evaluations.at(-1).reason, 'regression')
  assert.deepEqual(late.evaluations.at(-1).repeat, { before: 1, after: 1, lost: 1, confirmed: 1 })
  assert.deepEqual(late.report[0].results[1].repeat, { ok: true, trialOk: false, confirmed: false, regression: true })
  assert.equal(await drive('try', { input: 'Unchanged scores' }, respond), false)
  assert.equal((await root('state')).evaluations.at(-1).reason, 'no_gain')
  console.log('PASS  promotion requires the same gain in both rounds')
  assert.ok((await root('stats')).runs > 0)
  return accepted.cases
}
