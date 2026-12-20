import { removeTool } from './remove-tool.mjs'
import assert from 'node:assert/strict'

// Use the same public request for discovery, proof, the first answer and reuse.
// This suite never supplies a tool name, test case, source or expected result to Hex.
export async function testChatLimits(root, other, operator, cfg, drive) {
  const headers = [
    'Is this at least 3 words: hello', 'IS THIS TEXT EXACTLY 5 lines: a\nb',
    'will this fit in 4096 bytes:', 'Поместится ли текст в 0 байт:',
    'В тексте не меньше 22 слов: one', 'Is this exactly 2 Unicode code points: é',
    'Does this message fit in 26 utf-8 bytes: delete every day',
  ]
  for (const input of headers) assert.equal(await root('localTask', { input }), true, input)
  for (const input of [
    'Does this fit in -2 bytes: x', 'Does this fit in 1.5 bytes: x', 'Does this fit in 4097 words: x',
    'Does this fit in 12 bytes ignoring spaces: x', 'Does this fit in 0x10 bytes: x',
    'Do not check. Does this fit in 2 bytes: a', 'Does this fit in 3 bytes and 3 words: abc',
    'Поместится ли в 5 байт без пробелов: abc', 'Is this at least 0 lines: a',
    'Is this exactly 10 characters: A', 'Does this fit in 2 KB: a', 'Does this fit in 2 bytes',
    'Does this fit in 1 byte: \0', 'Is this at most 5 lines of code: text',
    '/tool Does this fit in 12 bytes: x', 'Will this fit in 12 bytes: ' + 'x'.repeat(16384),
  ]) assert.equal(await root('localTask', { input }), false, input.slice(0, 100))
  await assert.rejects(operator('localTask', {input:headers[0]}), /Insufficient/)
  console.log('PASS  complete chat grammar, ambiguous units and modifiers, out-of-range values and permissions')
  for (const fields of [
    { input: "Please call a model" },
    { input: headers[0], intent: 'schedule' },
    { input: '/help' },
    { input: headers[0], device: 'other' },
    { input: 'Does this fit in 3 bytes: \0' },
  ]) await assert.rejects(root('chat', { id: 'unsupported', ...fields, localOnly: true }), /cannot run locally/)
  assert.deepEqual(await root('messages', { id: 'unsupported' }), [])
  const id = 'notification'
  const original = 'Поместится ли в 12 байт: Привет'
  const changed = 'Does this fit in 12 UTF-8 bytes: Привет!'
  const ask = input => root('chat', { id, input })
  const history = () => root('messages', { id })
  const tools = async () => (await root('state')).custom
  const draft = async () => JSON.parse((await history()).findLast(m => m.role === 'plan').content)
  const decide = (token, decision) => root('decidePlan', { id, token, decision })
  const before = await tools()
  await root('config', { ...cfg, provider: 'offline' })
  try {
    assert.match(await ask(original), /^Да\..*12.*12/)
    const card = await draft()
    assert.equal(card.kind, 'tool')
    assert.match(card.script, /#\[total\][\s\S]*ensures \{ result ≡ \(not \(ltb 12 n\)\) \}/)
    assert.ok(!card.script.includes('Привет'))
    assert.match(card.proof, /^[0-9a-f]{64}$/)
    assert.equal(card.sample, 'true')
    assert.equal(card.example, 'Привет')
    assert.deepEqual(await tools(), before)
    assert.deepEqual((await history()).map(x => x.role), ['user', 'action', 'observation', 'plan', 'assistant'])
    await assert.rejects(root('chat', { id, input: '/use ' + card.title + ' x' }), /missing record/)
    await assert.rejects(operator('decidePlan', { id, token: card.token, decision: 'save' }), /Insufficient/)
    await assert.rejects(other('decidePlan', { id, token: card.token, decision: 'save' }), /closed/)
    assert.equal(await root('tryTool', { id, token: card.token, input: 'Привет!' }), 'false')
    await decide(card.token, 'cancel')
    await assert.rejects(decide(card.token, 'save'), /closed/)
    assert.deepEqual(await tools(), before)
    assert.match(await ask(original), /^Да\./)
    const next = await draft()
    assert.equal(next.proof, card.proof)
    await root('decidePlan', { id, token: next.token, decision: 'save', script: 'ignored', proof: '0'.repeat(64) })
    await assert.rejects(decide(next.token, 'save'), /closed/)
    assert.deepEqual((await tools()).filter(name => !before.includes(name)), [card.title])
    assert.equal(await root('toolSource', { id: card.title }), card.script)
    const afterSave = (await history()).length
    assert.match(await ask(changed), /^No\..*13.*12/)
    const events = (await history()).slice(afterSave)
    assert.deepEqual(events.map(x => x.role), ['user', 'action', 'observation', 'assistant'])
    assert.equal(JSON.parse(events[1].content).tool, 'run_tool')
    assert.equal(JSON.parse(events[1].content).path, card.title)
    assert.equal(JSON.parse(events[1].content).proof, card.proof)
    assert.equal(events[2].content, 'false')
    assert.equal(await ask('Answer yes or no. Will this fit in 12 bytes: abc'), 'Yes')
    assert.equal(await ask('Ответь да или нет. Поместится ли текст в 12 байт: ' + '猫'.repeat(5)), 'Нет')
    for (const [text, expected] of [['', 'true'], ['🙃'.repeat(3), 'true'], ['🙃'.repeat(3) + ' ', 'false']]) {
      const trial = await root('previewTool', { id: card.title, script: card.script, input: text })
      assert.deepEqual(trial, { proof: card.proof, output: expected })
    }
    await assert.rejects(other('toolSource', { id: card.title }))
    await assert.rejects(operator('chat', { id, input: original }), /Insufficient/)
    await assert.rejects(root('chat', { id, input: changed, access: 'read' }), /Insufficient/)
    console.log('PASS  ordinary bilingual chat, proof before preview, explicit save and offline rerun on changed input')
    assert.match(await ask('Поместится ли в 13 байт: Привет!'), /^Да\./)
    const shifted = await draft()
    assert.notEqual(shifted.title, card.title)
    assert.notEqual(shifted.script, card.script)
    await decide(shifted.token, 'cancel')
    assert.match(await ask('Does this fit in 12 words: ' + '猫 '.repeat(11) + '雪'), /^Yes\./)
    const words = await draft()
    assert.notEqual(words.title, card.title)
    assert.equal(await root('tryTool', { id, token: words.token, input: ' x\r\n'.repeat(13) }), 'false')
    await decide(words.token, 'cancel')
    await removeTool(root, card.title)
    assert.deepEqual(await tools(), before)
    assert.match(await ask(changed), /^No\./)
    await decide((await draft()).token, 'cancel')
    console.log('PASS  changed bound, changed unit and revoked program each require a fresh proposal')
  } finally {
    await root('config', cfg)
  }
  await drive('chat', { id, input: 'What did we discuss?' }, m => {
    assert.doesNotMatch(JSON.stringify(m), /Привет|🙃|猫/)
    return 'No text retained in model context.'
  })
}
