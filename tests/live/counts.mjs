// Optional local-model experiment. Never pass private probes or reference
// answers to the generator. Each task gets a new chat and no installed tool.
import assert from 'node:assert/strict'

const original = ['  a b ', 'ratchet', '雪🪁', 'e\u0301']
const boundary = ['', '  ', 'A\tB\nC', 'Ёж\u2003go 🐾\r\n', 'e\u0301\n\n', '漢字']
const mixed = ['', '\n', '  \t\r\n', 'Ξ\n\n二\n', 'x\r\n\t\n \nlast', 'one\rtwo', '\u2003\n\u00a0\n🎯\n', '\n A \n\n B\n\n']
function selectedLines(text, hasText) {
  const lines = text.split('\n')
  if (lines.at(-1) === '') lines.pop()
  return lines.filter(line => /\P{White_Space}/u.test(line) === hasText).length
}
const units = {
  blank: text => selectedLines(text, false),
  nonblank: text => selectedLines(text, true),
  bytes: text => Buffer.byteLength(text),
  scalars: text => Array.from(text).length,
  words: text => text.match(/\P{White_Space}+/gu)?.length ?? 0,
  lines: text => text.split('\n').length - Number(!text || text.endsWith('\n')),
}
const cases = [
  ['bytes', original, 'Count the UTF-8 bytes of the input text, including spaces. Return only the decimal number.'],
  ['scalars', original, 'Count the Unicode scalar values of the input text, including spaces. Return only the decimal number.'],
  ['bytes', boundary, 'Верни размер переданного текста в байтах UTF-8. Учитывай пробелы, результат — только число.'],
  ['words', boundary, 'Посчитай слова в тексте. Разделитель — любой пробельный символ. Выведи одно число.'],
  ['scalars', boundary, 'How many Unicode code points are in the entire input? Count whitespace and combining marks individually. Output just the number.'],
  ['lines', boundary, 'Return the number of lines of text as a decimal integer. A final newline terminates the last line. Empty input has zero lines.'],
  ['nonblank', mixed, 'Count non-blank lines in the input text. Return only the number.'],
  ['blank', mixed, 'Посчитай только пустые и пробельные строки в тексте. Верни одно число.'],
]

async function complete(messages) {
  const port = Number(process.env.BENCH_MODEL_PORT || 19875)
  assert.ok(Number.isInteger(port) && port > 0 && port <= 65535)
  const response = await fetch('http://127.0.0.1:' + port + '/v1/chat/completions', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(240000), redirect: 'error',
    body: JSON.stringify({ model: 'Qwen3.5-0.8B', messages, max_tokens: 512, temperature: 0, seed: 42, stream: false }),
  })
  if (!response.ok) throw Error('Local inference HTTP ' + response.status)
  const reply = (await response.json()).choices[0].message.content
  assert.equal(typeof reply, 'string')
  return reply
}

export async function testLocalCounts(root, drive) {
  const results = []
  for (const [index, [unit, probes, request]] of cases.entries()) {
    const id = 'local-count-' + index
    const result = { id, unit, turns: 0, status: 'failed', correct: 0, total: probes.length }
    const before = await root('state')
    assert.deepEqual(before.custom, [])
    try {
      const plan = JSON.parse(await drive('chat', { id, input: '/tool ' + request }, messages => {
        result.turns++
        return complete(messages)
      }))
      assert.equal(plan.kind, 'tool')
      const pending = { id, token: plan.token }
      try {
        assert.match(plan.proof, /^[0-9a-f]{64}$/)
        result.digest = plan.proof
        assert.equal(plan.outputCheck, 'input')
        assert.deepEqual((await root('state')).custom, [])
        const history = await root('messages', { id })
        assert.deepEqual(history.map(row => row.role), ['user', 'plan'])
        for (const input of probes) {
          const output = await root('tryTool', { ...pending, input })
          if (output === String(units[unit](input))) result.correct++
        }
        assert.deepEqual(await root('messages', { id }), history)
        assert.equal(result.correct, result.total)
        assert.equal(plan.measurement, unit)
      } finally {
        // A disproved count may already have been closed by the engine.
        const last = (await root('messages', { id })).at(-1)
        if (last.decision !== plan.token) await root('decidePlan', { ...pending, decision: 'cancel' })
      }
      result.status = 'passed'
    } catch (error) {
      result.reason = String(error).split('\n')[0].slice(0, 180)
      if (/timeout|expired|time limit/i.test(result.reason)) result.status = 'ungraded'
    }
    const after = await root('state')
    assert.deepEqual(after.custom, [])
    assert.deepEqual(after.jobs, before.jobs)
    console.log(JSON.stringify(result))
    results.push(result)
  }
  assert.ok(results.every(row => row.status === 'passed'), 'See the individual local count outcomes above')
}
