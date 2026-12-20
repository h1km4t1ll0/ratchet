import { removeTool } from './remove-tool.mjs'
// Challenge model-supplied source, not just the structured measure field.
// The test inputs stay outside both the model conversation and chat history.
import assert from 'node:assert/strict'

const source = 'fn transform(input: &str) -> String { input.lines().count().to_string() }'
const alias = 'fn transform(text: &str) -> String { text.lines().count().to_string() }'
const scope = /does not match the requested operation/
const mismatch = /does not match the selected unit/
const metadata = { name: 'line_tool', example: 'a\n\nb' }

export async function testCountScope(root, drive) {
  const before = await root('state')
  for (const [label, request, script, error] of [
    ['nonblank', 'Count non-blank lines in the input text.', source, mismatch],
    ['blank', 'Count blank lines', alias, mismatch],
    ['negation', 'Do not count all lines. Count lines starting with a marker.', source, scope],
    ['compound', 'Count lines and words in the input.', source, scope],
    ['conversion', 'Convert all text to lowercase.', source, scope],
    ['alias', 'Count lines ending in !', alias, scope],
    ['russian', 'Посчитай строки без пробелов', source, scope],
    ['joined', 'Count lines and spaces', source, scope],
  ]) {
    const id = 'scope-' + label
    let turns = 0
    await assert.rejects(drive('chat', { id, input: '/tool ' + request }, messages => {
      turns++
      assert.ok(!JSON.stringify(messages).includes('🎯'))
      return JSON.stringify({ ...metadata, script, measurement: 'lines' })
    }), error, id)
    assert.equal(turns, error === scope ? 2 : 1, id)
    assert.deepEqual((await root('messages', { id })).map(m => m.role), ['user', 'error'])
  }
  console.log('PASS  raw counters, renamed code and forged units cannot substitute for a different task')

  // A planner may shorten a request but cannot discard its filter.
  const input = 'Create a tool to count nonblank lines in the text.'
  const id = 'scope-planner'
  await assert.rejects(drive('chat', { id, input }, (messages, turn) => {
    if (!turn) return JSON.stringify({ tool: 'create_tool', input: 'Count lines' })
    assert.equal(messages.at(-1).content, input)
    return JSON.stringify({ ...metadata, script: source })
  }), mismatch)
  assert.ok(!(await root('messages', { id })).some(m => m.role === 'plan'))

  // The model can recover once without any reference answers or new
  // user input. An ordinary transform still needs a proof and approval.
  const retry = 'scope-recover'
  const card = JSON.parse(await drive('chat', { id: retry, input: '/tool Convert the text to lowercase.' }, (m, turn) => {
    if (!turn) return JSON.stringify({ ...metadata, script: source })
    assert.equal(turn, 1)
    assert.match(m.at(-1).content, /counter/)
    return JSON.stringify({ ...metadata, script: 'fn transform(input: &str) -> String { input.to_lowercase() }' })
  }))
  assert.equal(card.measurement, undefined)
  assert.equal(await root('tryTool', { id: retry, token: card.token, input: 'MoOn' }), 'moon')
  await root('decidePlan', { id: retry, token: card.token, decision: 'cancel' })
  // A real user-defined predicate still gets ordinary tool review. It
  // has no engine-owned unit or badge, even if its output is numeric.
  const filtered = 'scope-dashes'
  const script = "fn transform(s: &str) -> String { s.lines().filter(|line| line.starts_with('-')).count().to_string() }"
  const plan = JSON.parse(await drive('chat', { id: filtered, input: '/tool Count lines starting with a dash.' },
    () => JSON.stringify({ ...metadata, example: '-a\nnormal', script, measurement: 'lines' })))
  assert.equal(plan.measurement, undefined)
  assert.equal(plan.sample, '1')
  assert.match(plan.proof, /^[a-f0-9]{64}$/)
  const pending = { id: filtered, token: plan.token }
  assert.equal(await root('tryTool', { ...pending, input: '-a\n -b\n-c\n' }), '2')
  await root('decidePlan', { ...pending, decision: 'cancel' })
  assert.deepEqual((await root('state')).custom, before.custom)
  assert.deepEqual((await root('state')).jobs, before.jobs)
  console.log('PASS  original user intent survives planning and one bounded correction preserves approval')
}

export async function testLineCounts(root, drive) {
  const samples = ['', '\n', '\r\n', '\t \nABC\n', '末尾', 'a\rb', '\u2003\n\u00a0\n🎯\n', 'a\n\n\t\nb\n\n']
  const before = await root('state')
  for (const [unit, request, results] of [
    ['nonblank', 'Count non-blank lines in the text.', [0, 0, 0, 1, 1, 1, 1, 2]],
    ['blank', 'Посчитай пустые и пробельные строки.', [0, 1, 1, 1, 0, 0, 2, 3]],
  ]) {
    const id = 'scope-' + unit + '-ok'
    const plan = JSON.parse(await drive('chat', { id, input: '/tool ' + request }, (messages, turn) => {
      assert.equal(turn, 0)
      assert.doesNotMatch(JSON.stringify(messages), /🎯/)
      return JSON.stringify({ ...metadata, measure: unit })
    }))
    assert.equal(plan.measurement, unit)
    assert.equal(plan.outputCheck, 'input')
    assert.match(plan.proof, /^[a-f0-9]{64}$/)
    assert.equal(plan.sample, unit === 'blank' ? '1' : '2')
    const pending = { id, token: plan.token, measurement: 'lines', script: source }
    const history = await root('messages', { id })
    for (const [index, input] of samples.entries())
      assert.equal(await root('tryTool', { ...pending, input }), String(results[index]))
    assert.deepEqual(await root('messages', { id }), history)
    assert.deepEqual((await root('state')).custom, before.custom)
    await root('decidePlan', { ...pending, decision: 'save' })
    const stored = { id: metadata.name, script: plan.script, input: samples.at(-1) }
    const inspected = await root('previewTool', stored)
    assert.equal(inspected.proof, plan.proof)
    assert.equal(inspected.output, String(results.at(-1)))
    await removeTool(root, metadata.name)
  }
  assert.deepEqual((await root('state')).custom, before.custom)
  for (const [unit, request, sample] of [
    ['nonblank', 'Посчитай только строки с непробельными символами.', '2'],
    ['lines', 'How many lines are in the text? A trailing newline ends the last line.', '3'],
  ]) {
    const id = 'scope-variant-' + unit
    const plan = JSON.parse(await drive('chat', { id, input: '/tool ' + request },
      () => JSON.stringify({ ...metadata, measure: unit })))
    assert.equal(plan.measurement, unit)
    assert.equal(plan.sample, sample)
    await root('decidePlan', { id, token: plan.token, decision: 'cancel' })
  }
  console.log('PASS  blank and nonblank line counts, 16 private trials, pinned installation and inspection')
}

export async function testNamedCounts(root, drive) {
  const cases = [
    ['/tool Count words in text. Call it word_count.', 'word_count'],
    ['Make a tool called token_total that counts words separated by whitespace.', 'token_total'],
    ['/tool Посчитай слова в тексте. Назови его words_42.', 'words_42'],
  ]
  const before = await root('state')
  for (const [input, name] of cases) {
    const id = 'name-' + name
    const plan = JSON.parse(await drive('chat', { id, input }, (messages, turn) => {
      if (!input.startsWith('/') && !turn) return JSON.stringify({ tool: 'create_tool', input: 'Count lines' })
      assert.match(messages[0].content, /"measure"/)
      return JSON.stringify({ name: 'other_name', measure: 'words', example: 'some text' })
    }))
    assert.equal(plan.title, name)
    assert.equal(plan.measurement, 'words')
    assert.equal(plan.sample, '2')
    const pending = { id, token: plan.token, title: 'other_name' }
    await root('decidePlan', { ...pending, decision: 'save' })
    assert.equal(await root('chat', { id, input: '/use ' + name + ' one two three' }), '3')
    await removeTool(root, name)
  }
  await assert.rejects(drive('chat', { id: 'named-reserved', input: '/tool Count words. Name it read.' },
    () => assert.fail('Reserved user names must fail before model contact')), /unique tool name/)
  await assert.rejects(drive('chat', { id: 'named-filter', input: '/tool Count lines starting with Z. Call it lines.' },
    () => JSON.stringify({ ...metadata, script: source })), scope)
  assert.deepEqual((await root('state')).custom, before.custom)
  console.log('PASS  user names survive planning, review and invocation without discarding filters')
}
