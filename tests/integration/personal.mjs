import assert from 'node:assert/strict'

// Use three independent authenticated sessions and the real PostgreSQL RPC.
export async function testPersonal(root, other, operator, anonymous) {
  const expected = { tenant: 'default', username: 'root' }
  const read = (client, account = expected) => client('personal', { action: 'read', expected: account })
  const team = { ...expected, tenant: 'team' }
  const member = { ...expected, username: 'operator' }
  const empty = [[0, 0], [0, 0], [0, 0], [0, 0]]
  await assert.rejects(read(anonymous), /AUTH/)
  const initial = await read(root)
  assert.equal(initial.profile.enabled, false)
  assert.deepEqual(initial.profile.counts, empty)
  assert.deepEqual(initial.order, [])
  const second = await read(other, team)
  const teammate = await read(operator, member)
  // A stale tab still shows the original account after a cookie switch.
  await assert.rejects(read(other), /AUTH/)
  await assert.rejects(read(operator), /AUTH/)
  await assert.rejects(root('personal', { action: 'read' }))
  const enable = { action: 'enable', revision: initial.profile.revision, expected }
  await assert.rejects(root('personal', { ...enable, username: 'operator' }))
  await assert.rejects(other('personal', enable))
  const start = await root('personal', enable)
  assert.equal(start.profile.enabled, true)
  assert.deepEqual(start.order, [0, 1, 2, 3])
  const vote = { action: 'vote', revision: start.profile.revision, item: 2, useful: true, expected }
  await assert.rejects(root('personal', { ...vote, expected: member }), /AUTH/)
  for (const change of [{ item: 4 }, { item: -1 }, { useful: 'false' }, { tenant: 'team' }, { counts: empty }])
    await assert.rejects(root('personal', { ...vote, ...change }))
  const attempts = await Promise.allSettled([root('personal', vote), root('personal', vote)])
  assert.equal(attempts.filter(x => x.status === 'fulfilled').length, 1)
  const positive = await read(root)
  assert.deepEqual(positive.order, [2, 0, 1, 3])
  assert.deepEqual(positive.profile.counts[2], [1, 0])
  const negative = await root('personal', { ...vote, revision: positive.profile.revision, useful: false, item: 0 })
  assert.deepEqual(negative.order, [2, 1, 3, 0])
  assert.deepEqual(await read(other, team), second)
  assert.deepEqual(await read(operator, member), teammate)
  assert.ok(!JSON.stringify(await root('state')).includes(negative.profile.revision))
  const cleared = await root('personal', { action: 'reset', revision: negative.profile.revision, expected })
  assert.deepEqual(cleared.order, [])
  assert.deepEqual(cleared.profile.counts, empty)
  assert.equal(cleared.profile.enabled, false)
  await assert.rejects(root('personal', { ...vote, revision: cleared.profile.revision }))
  assert.deepEqual(await read(root), cleared)
  console.log('PASS  personal ranking needs consent and isolates votes across sessions, users and tenants')
}
