import { removeTool } from './remove-tool.mjs'
import assert from 'node:assert/strict'
import { restart } from './tool-restart.mjs'

const prompt = (size, count) => `How many boxes of ${size} do I need for ${count} items? Answer with just the number.`

export async function testPacking(root, other, operator, cfg, url, reconnect) {
  const id = 'shipping'
  const ask = input => root('chat', { id, input })
  const history = () => root('messages', { id })
  const before = (await root('state')).custom
  const calls = (await root('stats')).usage.count
  const name = 'packs_of_24'
  assert.ok(!before.includes(name))
  await root('config', { ...cfg, provider: 'offline' })
  try {
    for (const input of [
      prompt('0', 13), prompt('0.5', 44), prompt('24 kg', 56), prompt(24, '-2'),
      prompt(24, '1.25'), prompt(4294967296, 40), prompt(24, 4294967296),
      'How many boxes of 11 do I need for 30 dollars?', 'How many boxes of 5 for 8 items and 2 spares?',
      'How many cartons of 4 for 13 pieces? Ship them now.', 'How many bags of 8 for 17 items: urgent',
      'Сколько ящиков по 2 кг нужно для 6 предметов?', 'Сколько коробок по 10 нужно для 13 предметов без брака?',
    ]) {
      assert.equal(await root('localTask', { input }), false, input)
      await assert.rejects(root('chat', { id, input, localOnly: true }), /cannot run locally/)
    }
    await assert.rejects(operator('chat', { id, input: prompt(24, 437) }), /Insufficient/)
    await assert.rejects(root('chat', { id, input: prompt(24, 437), access: 'read' }), /Insufficient/)
    assert.deepEqual(await history(), [])
    assert.equal(await ask(prompt(24, 437)), '19')
    const rows = await history()
    assert.deepEqual(rows.slice(-5).map(row => row.role), ['user', 'action', 'observation', 'plan', 'assistant'])
    assert.equal(rows.at(-5).local, true)
    assert.equal(rows.at(-3).content, '19')
    const plan = JSON.parse(rows.at(-2).content)
    assert.equal(plan.title, name)
    assert.equal(plan.example, '437')
    assert.deepEqual(plan.packing, { capacity: 24, items: 437 })
    assert.equal(plan.sample, '19')
    assert.equal(plan.outputCheck, 'input')
    assert.match(plan.script, /ensures \{ result ≡ \(\(n \+ 23\) \/ 24\) \}/)
    assert.doesNotMatch(plan.script, /437/)
    assert.match(plan.proof, /^[0-9a-f]{64}$/)
    assert.deepEqual((await root('state')).custom, before)
    await assert.rejects(other('tryTool', { id, token: plan.token, input: '24' }))
    for (const input of ['', '0.5', '12x', '+1', '-1', '4294967296', '１２']) {
      await assert.rejects(root('tryTool', { id, token: plan.token, input }), /whole number/)
    }
    for (const [input, expected] of [['1', '1'], ['23', '1'], ['24', '1'], ['25', '2']]) {
      assert.equal(await root('tryTool', { id, token: plan.token, input }), expected)
    }
    await root('decidePlan', { id, token: plan.token, decision: 'save' })
    assert.ok((await root('state')).custom.includes(name))
    assert.ok(!(await other('state')).custom.includes(name))
    await restart(root, url, reconnect)
    for (const [query, expected, items] of [
      ['Сколько коробок по 24 штуки нужно для 432 предметов? Ответь только числом.', '18', 432],
      [prompt(24, 433), '19', 433], [prompt(24, 0), '0', 0], [prompt(24, 4294967295), '178956971', 4294967295],
    ]) {
      assert.equal(await ask(query), expected)
      const turn = (await history()).slice(-4)
      assert.deepEqual(turn.map(row => row.role), ['user', 'action', 'observation', 'assistant'])
      const action = JSON.parse(turn[1].content)
      assert.equal(action.tool, 'run_tool')
      assert.equal(action.path, name)
      assert.equal(action.proof, plan.proof)
      assert.deepEqual(action.packing, { capacity: 24, items })
      assert.equal(turn[2].content, expected)
    }
    assert.equal(await ask('How many trays of 13 are needed for 39 pieces?'), '3 (13 each)')
    const changed = JSON.parse((await history()).at(-2).content)
    assert.equal(changed.title, 'packs_of_13')
    assert.notEqual(changed.proof, plan.proof)
    assert.ok(!(await root('state')).custom.includes(changed.title))
    await root('decidePlan', { id, token: changed.token, decision: 'cancel' })
    for (const [size, count, packs] of [[1, 4294967295, '4294967295'], [4294967295, 4294967295, '1']]) {
      assert.equal(await ask(prompt(size, count)), packs)
      const boundary = JSON.parse((await history()).at(-2).content)
      assert.deepEqual(boundary.packing, { capacity: size, items: count })
      assert.notEqual(boundary.proof, plan.proof)
      await root('decidePlan', { id, token: boundary.token, decision: 'cancel' })
    }
    await removeTool(root, name)
    assert.deepEqual((await root('state')).custom, before)
    assert.equal(await ask('How many bags of 24 for 48 units?'), '2 (24 each)')
    assert.equal((await history()).at(-2).role, 'plan')
    assert.equal((await root('stats')).usage.count, calls)
    console.log('PASS  whole packs, proof, restart, four offline reruns, changed capacity and revocation', plan.proof)
  } finally {
    await root('config', cfg)
  }
}
