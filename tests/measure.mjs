import { removeTool } from './integration/remove-tool.mjs'
// Inputs and reference outputs stay outside the generator's conversation.
import assert from 'node:assert/strict'

const tasks = {
  bytes: ['Return the UTF-8 byte length of the input.', 'input.len()', text => Buffer.byteLength(text)],
  scalars: ['Сколько кодовых точек в тексте?', 'input.chars().count()', text => Array.from(text).length],
  words: ['Count words in the input.', 'input.split_whitespace().count()', text => text.match(/\S+/gu)?.length ?? 0],
  lines: ['Посчитай количество строк.', 'input.lines().count()', text => text.split('\n').length - Number(!text || text.endsWith('\n'))],
}
const draft = { name: 'units', example: 'abc' }
const forgedEvidence = {
  suite: 'transform-v1', prior: 'a'.repeat(64), proof: 'b'.repeat(64),
  operation: 'trim', before: '000000', after: '111111',
}
const task = (id, description) => ({ id, input: '/tool ' + description })
const missing = /incomplete or ambiguous/
const wrong = /does not match the selected unit/
const inputs = ['', '  ', 'ç\u2003🥝', 'ab\tcd\n\n', 'e\u0301\r\n', 'a\rb', 'मंगल', '✅\0漢']

export async function testMeasureRefusal(root, drive) {
  const count = tasks.bytes[0]
  for (const [label, request, invalid, error = missing] of [
    ['both', count, { measure: 'bytes', script: 'fn transform(s: &str) -> String { s.to_string() }' }],
    ['unknown', count, { measure: 'bytes; extra' }],
    ['wrong-type', count, { measure: ['bytes'] }],
    ['substitute', count, { measure: 'scalars' }],
    ['different-source', count, { script: 'fn transform(input: &str) -> String { input.chars().count().to_string() }' }, wrong],
    ['conditional', 'Count lines starting with a marker', { measure: 'lines' }],
    ['adjective', 'Count uppercase words', { measure: 'words' }],
    ['characters', 'Count the characters in a word', { measure: 'words' }],
    ['compound', 'Count the bytes and convert the result to hex', { measure: 'bytes' }],
    ['predicate', 'Посчитай пустые строки', { measure: 'lines' }],
    ['quoted', 'Count the words "x y" in the input', { measure: 'words' }],
    ['multiple', 'Count both lines and words', { measure: 'words' }],
    ['limit', 'Count the first 12 words', { measure: 'words' }],
    ['unrelated', 'Convert all text to lowercase', { measure: 'words' }],
    ['russian', 'Посчитай строки без пробелов', { measure: 'lines' }],
  ]) {
    const id = 'ineligible-' + label
    let turns = 0
    await assert.rejects(drive('chat', task(id, request), () => {
      turns++
      return JSON.stringify({ ...draft, ...invalid, measurement: 'bytes', proof: '0'.repeat(64) })
    }), error, id)
    assert.equal(turns, 1)
    assert.deepEqual((await root('messages', { id })).map(m => m.role), ['user', 'error'])
  }
  // An incomplete request cannot switch to a different implementation.
  const id = 'interrupted-measure'
  await assert.rejects(drive('chat', task(id, count), (messages, i) => {
    if (!i) return '{"measure":"bytes"'
    assert.equal(i, 1)
    assert.match(messages.at(-1).content, /input\.len\(\)/)
    return JSON.stringify({ ...draft, script: 'fn transform(s: &str) -> String { s.to_string() }' })
  }), /Repair changed the Rattle contract/)
  await assert.rejects(drive('chat', { id: 'measure-job', input: 'Check text', intent: 'schedule', offset: '0' },
    () => JSON.stringify({ measure: 'bytes', title: 'Count', cron: '0 9 * * *' })), missing)
  assert.deepEqual((await root('state')).custom, [])
  assert.deepEqual((await root('state')).jobs, [])
  console.log('PASS  Hex refuses ambiguous count drafts, filtered shortcuts, unit changes and schedule substitutions')
}

async function recheck(root, id, history, prior, replacement, operation, before) {
  assert.deepEqual(replacement.recoveryEvidence, {
    suite: 'transform-v1', prior: prior.proof, proof: replacement.proof, operation, before, after: '111111',
  })
  const request = { id, token: replacement.token, decision: 'recheck' }
  await assert.rejects(root('decidePlan', request))
  await assert.rejects(root('decidePlan', { ...request, proof: prior.proof, recoveryEvidence: forgedEvidence }))
  assert.equal(await root('decidePlan', { ...request, proof: replacement.proof }), true)
  assert.deepEqual(await root('messages', { id }), history)
  assert.deepEqual((await root('state')).custom, [])
}

export async function testMeasures(root, drive) {
  await testMeasureRefusal(root, drive)
  for (const [unit, [description, expression, reference]] of Object.entries(tasks)) {
    const id = 'measure-' + unit
    const plan = JSON.parse(await drive('chat', task(id, description), (messages, i) => {
      assert.match(messages[0].content, /"measure"/)
      assert.ok(!JSON.stringify(messages).includes('🥝'))
      if (unit === 'bytes') {
        // The metadata changes, but the rejected source is identical.
        if (i) assert.match(messages.at(-1).content, /Format numeric results with \.to_string/)
        if (i < 2) return JSON.stringify({ ...draft, script: 'fn transform(s: &str) -> usize { s.len() }', ignored: i })
        assert.equal(i, 2)
        assert.match(messages.at(-1).content, /repeated build was skipped/)
      } else assert.equal(i, 0)
      return JSON.stringify({ ...draft, measure: unit, measurement: 'forged', proof: 'a'.repeat(64) })
    }))
    assert.equal(plan.script, 'fn transform(input: &str) -> String { ' + expression + '.to_string() }')
    assert.match(plan.proof, /^[a-f0-9]{64}$/)
    assert.notEqual(plan.proof, 'a'.repeat(64))
    assert.equal(plan.measurement, unit)
    assert.equal(plan.outputCheck, 'input')
    assert.equal(plan.sample, String(reference(draft.example)))
    const history = await root('messages', { id })
    assert.deepEqual(history.map(m => m.role), ['user', 'plan'])
    assert.deepEqual((await root('state')).custom, [])
    for (const input of inputs) {
      const actual = await root('tryTool', { id, token: plan.token, input, measurement: 'forged', script: 'forged' })
      assert.equal(actual, String(reference(input)), unit + ' ' + JSON.stringify(input))
    }
    assert.deepEqual(await root('messages', { id }), history)
    await root('decidePlan', { id, token: plan.token, decision: unit === 'scalars' ? 'save' : 'cancel', measurement: 'forged' })
    if (unit === 'scalars') {
      assert.equal(await root('chat', { id, input: '/use units 你好🌻' }), '3')
      await removeTool(root, draft.name)
    }
    assert.deepEqual((await root('state')).custom, [])
  }
  console.log('PASS  four verified count tools, 32 independent trials, pinned approval and a repeated type error')

  // Correct on ASCII. Returning the scalar count for a byte request
  // would also vary with the input and pass a simple variation check.
  const misleading = 'fn transform(s: &str) -> String { s.chars().count().to_string() }'
  await assert.rejects(drive('chat', task('misleading', tasks.bytes[0]), (_, i) => {
    assert.equal(i, 0)
    return JSON.stringify({ ...draft, script: misleading })
  }), wrong)
  assert.deepEqual((await root('state')).custom, [])
  console.log('PASS  Hex catches a varying transform that matches the sample but counts the wrong unit')

  // Private tests can expose a limitation the fixed probes missed.
  // A disproved draft must close for other clients too, without storing
  // any part of the test string or its result.
  const capped = 'fn transform(s: &str) -> String { if s.len() > 255 { "255".to_string() } else { s.len().to_string() } }'
  const generate = async id => JSON.parse(await drive('chat', task(id, tasks.bytes[0]), () =>
    JSON.stringify({ ...draft, script: capped, measurement: 'lines', recoveryEvidence: forgedEvidence })))
  const closed = 'capped-size'
  const rejected = await generate(closed)
  assert.equal(rejected.recoveryEvidence, undefined)
  await assert.rejects(root('decidePlan', {
    id: closed, token: rejected.token, decision: 'recheck', proof: rejected.proof,
    recoveryEvidence: { ...forgedEvidence, proof: rejected.proof, operation: 'bytes' },
  }))
  const input = 'private-test'.repeat(23)
  await assert.rejects(root('tryTool', { id: closed, token: rejected.token, input, measurement: 'words' }), wrong)
  await assert.rejects(root('decidePlan', { id: closed, token: rejected.token, decision: 'save' }), /closed or replaced/)
  const history = await root('messages', { id: closed })
  assert.equal(history.at(-2).decision, rejected.token)
  assert.equal(history.at(-2).role, 'error')
  assert.match(history.at(-2).content, wrong)
  assert.ok(!JSON.stringify(history).includes('private-test'))
  assert.equal(history.at(-1).role, 'plan')
  const replacement = JSON.parse(history.at(-1).content)
  assert.deepEqual(replacement.recovery, { prior: rejected.proof, before: 4, after: 6, cases: 6 })
  await recheck(root, closed, history, rejected, replacement, 'bytes', '111100')
  assert.equal(replacement.title, rejected.title)
  assert.equal(replacement.measurement, 'bytes')
  assert.equal(replacement.example, rejected.example)
  assert.equal(replacement.sample, rejected.sample)
  assert.notEqual(replacement.token, rejected.token)
  assert.notEqual(replacement.proof, rejected.proof)
  assert.match(replacement.proof, /^[a-f0-9]{64}$/)
  assert.equal(replacement.script, 'fn transform(input: &str) -> String { input.len().to_string() }')
  assert.equal(await root('tryTool', { id: closed, token: replacement.token, input }), String(Buffer.byteLength(input)))
  assert.deepEqual(await root('messages', { id: closed }), history)
  assert.deepEqual((await root('state')).custom, [])
  await root('decidePlan', { id: closed, token: replacement.token, decision: 'cancel' })
  await assert.rejects(root('decidePlan', {
    id: closed, token: replacement.token, proof: replacement.proof, decision: 'recheck',
  }), /closed or replaced/)
  await assert.rejects(root('decidePlan', { id: closed, token: replacement.token, decision: 'save' }), /closed or replaced/)
  assert.deepEqual((await root('state')).custom, [])
  console.log('PASS  rejected capped count, synthetic checks 4/6 to 6/6, private input, new token and cancellation')
  await testTextRecovery(root, drive)

  // Independently approve a fresh draft without trying the boundary.
  // Every use must still check the real input, even in the inspector.
  const id = 'approved-size'
  const card = await generate(id)
  assert.equal(card.measurement, 'bytes')
  await root('decidePlan', { id, token: card.token, decision: 'save', measurement: 'words' })
  try {
    assert.equal(await root('toolSource', { id: draft.name }), capped)
    const preview = { id: draft.name, script: capped, input: 'å' }
    assert.equal((await root('previewTool', preview)).output, '2')
    await assert.rejects(root('previewTool', { ...preview, input: 'ø'.repeat(128) }), wrong)
    assert.equal(await root('chat', { id, input: '/use units ' + 'q'.repeat(255) }), '255')
    await assert.rejects(root('chat', { id, input: '/use units ' + 'q'.repeat(256) }), wrong)
  } finally {
    await removeTool(root, draft.name)
  }
  console.log('PASS  installed custom counts retain their reference in chat and the tool inspector')

  const job = { intent: 'schedule', offset: '0', id: 'duplicate-build', input: 'Send a message' }
  const plan = JSON.parse(await drive('chat', job, (messages, i) => {
    if (i === 2) assert.match(messages.at(-1).content, /repeated build was skipped/)
    return JSON.stringify({ title: 'Daily', cron: '0 9 * * *', script: i === 2
      ? 'fn run() { hex::post("ready"); }' : 'fn run() { missing(); }' })
  }))
  assert.equal(plan.sample, 'ready')
  await root('decidePlan', { id: job.id, token: plan.token, decision: 'cancel' })
  assert.deepEqual((await root('state')).jobs, [])
  console.log('PASS  Hex uses the remaining schedule turn for a different implementation')
}

async function testTextRecovery(root, drive) {
  const id = 'unicode-upgrade'
  const ascii = 'fn transform(input: &str) -> String { input.to_ascii_uppercase() }'
  const fixed = 'fn transform(input: &str) -> String { input.to_uppercase() }'
  const request = task(id, 'Convert the text to uppercase.')
  const make = async req => JSON.parse(await drive('chat', req, (_, i) => {
    assert.equal(i, 0)
    return JSON.stringify({
      ...draft, script: ascii, textRule: 'trim', recovery: { before: 0, after: 99 }, recoveryEvidence: forgedEvidence,
    })
  }))
  const original = await make(request)
  assert.equal(original.textRule, 'upper')
  assert.equal(original.recovery, undefined)
  assert.equal(original.recoveryEvidence, undefined)
  const privateText = 'straße прИвет ğ'
  const wrongText = /does not match the selected text operation/
  await assert.rejects(root('tryTool', { id, token: original.token, input: privateText, textRule: 'trim' }), wrongText)
  await assert.rejects(root('decidePlan', { id, token: original.token, decision: 'save' }), /closed or replaced/)
  const messages = await root('messages', { id })
  assert.deepEqual(messages.map(m => m.role), ['user', 'plan', 'error', 'plan'])
  assert.ok(!JSON.stringify(messages).includes('прИвет'))
  const recovered = JSON.parse(messages.at(-1).content)
  assert.equal(recovered.textRule, 'upper')
  assert.deepEqual(recovered.recovery, { prior: original.proof, before: 3, after: 6, cases: 6 })
  await recheck(root, id, messages, original, recovered, 'upper', '111000')
  assert.equal(recovered.script, fixed)
  assert.notEqual(recovered.token, original.token)
  assert.notEqual(recovered.proof, original.proof)
  assert.deepEqual((await root('state')).custom, [])
  const pending = { id, token: recovered.token, script: ascii, textRule: 'trim', proof: original.proof }
  assert.equal(await root('tryTool', { ...pending, input: privateText }), 'STRASSE ПРИВЕТ Ğ')
  await root('decidePlan', { ...pending, decision: 'save' })
  try {
    await assert.rejects(root('decidePlan', {
      id, token: recovered.token, proof: recovered.proof, decision: 'recheck',
    }), /closed or replaced/)
    assert.equal(await root('toolSource', { id: draft.name }), fixed)
    assert.equal(await root('chat', { id, input: '/use units mañana' }), 'MAÑANA')
  } finally { await removeTool(root, draft.name) }

  // A fresh user decision can still accept an ASCII-only draft from its
  // sample. Keep the requested operation on the installed record.
  const next = await make({ ...request, id: 'ascii-only' })
  await root('decidePlan', { id: 'ascii-only', token: next.token, decision: 'save' })
  try {
    assert.equal(await root('chat', { id, input: '/use units apple' }), 'APPLE')
    await assert.rejects(root('chat', { id, input: '/use units café' }), wrongText)
  } finally { await removeTool(root, draft.name) }

  const limited = await make(task('ascii-filter', 'Convert only ASCII letters to uppercase.'))
  assert.equal(limited.textRule, undefined)
  assert.equal(await root('tryTool', { id: 'ascii-filter', token: limited.token, input: 'café' }), 'CAFé')
  await root('decidePlan', { id: 'ascii-filter', token: limited.token, decision: 'cancel' })
  console.log('PASS  Unicode uppercase checks 3/6 to 6/6, approved program, persistent guard and custom scope')
}
