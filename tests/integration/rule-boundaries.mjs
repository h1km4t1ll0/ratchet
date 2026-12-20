import assert from 'node:assert/strict'

// Exercise each kind of generated predicate with the real compiler. These
// examples distinguish bytes, scalar values, whitespace and logical lines.
export async function testRuleBoundaries(root, cfg) {
  const cases = [
    ['Is this exactly 2 Unicode code points: e\u0301', /^Yes\./, 'true', 'é', 'false'],
    ['Is this at least 3 lines: first\r\n\r\nlast\r\n', /^Yes\./, 'true', 'first\nlast\n', 'false'],
    ['Will this fit in 0 bytes:', /^Yes\./, 'true', ' ', 'false'],
    ['В сообщении не больше 4096 слов: ' + 'x\u00a0'.repeat(4096), /^Да\./, 'true', 'a '.repeat(4097), 'false'],
    ['How many seconds are in 4294967295 weeks?', /^2597596220016000 seconds$/, '2597596220016000', '1', '604800'],
  ]
  await root('config', { ...cfg, provider: 'offline' })
  const before = await root('state')
  try {
    for (const [index, [input, answer, sample, trial, output]] of cases.entries()) {
      const id = 'edge' + index
      const result = await root('chat', { id, input, localOnly: true })
      assert.match(result, answer)
      const rows = await root('messages', { id })
      const plan = JSON.parse(rows.findLast(row => row.role === 'plan').content)
      assert.equal(plan.sample, sample)
      assert.match(plan.proof, /^[0-9a-f]{64}$/)
      assert.equal(await root('tryTool', { id, token: plan.token, input: trial }), output)
      await root('decidePlan', { id, token: plan.token, decision: 'cancel' })
      console.log('PASS  draft and opposite trial', plan.title, result)
    }
    assert.deepEqual((await root('state')).custom, before.custom)
  } finally {
    await root('config', cfg)
  }
}
