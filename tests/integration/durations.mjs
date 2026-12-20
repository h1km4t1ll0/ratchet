import { removeTool } from './remove-tool.mjs'
import assert from 'node:assert/strict'

export async function testDurations(root, cfg) {
  const id = 'minutes'
  const ask = input => root('chat', { id, input })
  const before = (await root('state')).custom
  await root('config', { ...cfg, provider: 'offline' })
  try {
    for (const input of [
      'How many minutes in 1.5 hours?', 'How many minutes in 1 month?', 'How many minutes in -4 hours?',
      'Convert 5000000000 hours to minutes', 'Convert 1 minute to hours', 'Convert 42 hours into minutes and send it',
      'Переведи 5 часов в минуты без перерывов', 'Сколько минут в часах?', 'How many minutes in 15 hours next week?',
    ]) assert.equal(await root('localTask', { input }), false, input)
    assert.equal(await ask('Сколько минут в 7 часах?'), '420 мин')
    const messages = await root('messages', { id })
    const plan = JSON.parse(messages.findLast(m => m.role === 'plan').content)
    assert.equal(plan.example, '7')
    assert.equal(plan.sample, '420')
    assert.match(plan.script, /ensures \{ result ≡ \(n \* 60\) \}/)
    assert.match(plan.proof, /^[0-9a-f]{64}$/)
    assert.deepEqual((await root('state')).custom, before)
    for (const [input, expected] of [['0','0'],['01','60'],['4294967295','257698037700']]) {
      assert.equal(await root('tryTool', { id, token: plan.token, input }), expected)
    }
    await root('decidePlan', { id, token: plan.token, decision: 'save' })
    assert.equal(await ask('Convert 23 hours to minutes'), '1380 minutes')
    const trace = (await root('messages', { id })).slice(-4)
    assert.deepEqual(trace.map(m => m.role), ['user','action','observation','assistant'])
    assert.equal(JSON.parse(trace[1].content).proof, plan.proof)
    for (const invalid of ['', 'NaN', '-1', '+3', '2h', '3\n', '4294967296']) {
      await assert.rejects(root('previewTool', { id: plan.title, script: plan.script, input: invalid }), /whole number/)
    }
    assert.equal(await ask('/use ' + plan.title + ' 11'), '660')
    await removeTool(root, plan.title)
    console.log('PASS  whole durations in chat, full numeric range, explicit approval and offline conversion')
  } finally {
    await root('config', cfg)
  }
}
