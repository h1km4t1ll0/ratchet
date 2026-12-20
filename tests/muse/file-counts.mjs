// Exercise native model calls against the real workspace. No file contents
// or target answers are present in the model's scripted replies.
import assert from 'node:assert/strict'
import { writeFileSync, readFileSync, unlinkSync } from 'node:fs'

export async function testFileCounts({ root, local, requests, trace, qwen, invoke, change }) {
  await root('config', qwen)
  const path = 'Intake-46.log'
  const file = process.env.RATCHET_WORK + '/' + path
  const read = invoke('read', { path })
  const prompt = 'Count blank lines in ' + path + '. Return only the number.'
  const body = 'PRIVATE-WORKSPACE-ROW\r\n\r\n\u2003\n\tΩ\n   \n'
  try {
    for (const [label, input, data, unit, expected] of [
      ['blank', prompt, body, 'blank', '3'],
      ['text', 'Read ' + path + '. Count nonblank lines. Give just the number.', body, 'nonblank', '2'],
      ['empty', 'Count lines in ' + path + '. Return only the number.', '', 'lines', '0'],
      ['spaces', 'Count blank lines in ' + path + '. Output just the number.', '\n\t\n ', 'blank', '3'],
      ['tail', 'Count lines in ' + path + '. Return only the count.', 'a\n'.repeat(5000) + 'b', 'lines', '5001'],
      ['words', 'Count words in ' + path + '. Return only the number.', 'error: NOT-AN-ERROR', 'words', '2'],
      ['bytes', 'Read ' + path + '. Count UTF-8 bytes. Return only the number.', '💡\n', 'bytes', '5'],
      ['terminators', 'Read ' + path + '. Count bytes including line endings. Return only the number.',
        'É\r\n🚩\n', 'bytes', '9'],
      ['padding', 'Give only the byte count in ' + path + ' including spaces and newlines.',
        ' x\t\n ', 'bytes', '5'],
      ['actual', 'Count UTF-8 bytes in ' + path + ', including tabs, spaces and line breaks. Output just the count.',
        '\r\n\tA\n', 'bytes', '5'],
      ['multilingual', 'Сколько байтов в файле ' + path + ', включая пробелы и переносы строк? Верни только число.',
        '📎\r\nя', 'bytes', '8'],
      ['scalars', 'Count Unicode code points in ' + path + ' including tabs and line endings. Return only the number.',
        'e\u0301\t🐈\r\n', 'scalars', '6'],
      ['unicode', 'Сколько кодовых точек в ' + path + '? Верни только число.', '💡e\u0301', 'scalars', '3'],
    ]) {
      writeFileSync(file, data)
      const id = 'file-count-' + label
      const start = requests.length
      local.push(read)
      assert.equal(await change(id, input, label === 'blank' ? 'full' : 'read'), expected, label)
      assert.equal(requests.length, start + 1)
      const functions = requests.at(-1).tools.map(t => t.function)
      assert.deepEqual(functions.map(f => f.name), ['read'])
      assert.deepEqual(functions[0].parameters.properties.path.enum, [path])
      const history = await trace(id)
      assert.deepEqual(history.map(m => m.role), ['user', 'action', 'observation', 'count_receipt', 'assistant'])
      assert.equal(history[2].content, expected)
      assert.deepEqual(JSON.parse(history[3].content), { path, unit, bytes: Buffer.byteLength(data), count: Number(expected) })
      assert.equal(history.at(-1).content, expected)
      assert.doesNotMatch(JSON.stringify(history), /PRIVATE-WORKSPACE-ROW|NOT-AN-ERROR/)
      assert.equal(readFileSync(file, 'utf8'), data)
    }
    const before = requests.length
    writeFileSync(file, body)
    assert.equal(await change('file-count-direct', '/count blank ' + path, 'read'), '3')
    assert.equal(requests.length, before, 'a direct command must never contact the configured provider')
    assert.doesNotMatch(JSON.stringify(await trace('file-count-direct')), /PRIVATE-WORKSPACE-ROW/)
    for (const [label, attempt] of [
      ['wrong-path', invoke('read', { path: 'text.txt' })],
      ['case', invoke('read', { path: path.toLowerCase() })],
      ['mutate', invoke('write', { path: 'new-log.txt', input: 'x' })],
      ['guess', { content: '3' }],
      ['printed', { content: JSON.stringify({ tool: 'read', path }) }],
    ]) {
      local.push(attempt)
      const id = 'count-reject-' + label
      await assert.rejects(change(id, prompt), /invalid tool call/)
      assert.deepEqual((await trace(id)).map(m => m.role), ['user', 'error'])
    }
    writeFileSync(file, 'x'.repeat(65537))
    local.push(read)
    await assert.rejects(change('count-oversize', prompt), /regular file up to/)
    const rejected = await trace('count-oversize')
    assert.ok(!rejected.some(m => m.role === 'assistant'))
    assert.match(rejected.find(m => m.role === 'observation').content, /^error: /)
    for (const [index, input] of [
      'Count UTF-8 bytes excluding spaces and line endings in ' + path + '. Return only the number.',
      'Count bytes in ' + path + ' including only spaces and newlines. Give only the number.',
      'Count bytes in ' + path + ' including spaces and line endings except for the final newline. Give only the number.',
      'Count bytes in ' + path + ' and line breaks. Give only the number.',
      'Count bytes in ' + path + ' including spaces and words. Give only the number.',
      'Count UTF-8 bytes in ' + path + ' after normalizing line endings. Return only the number.',
      'Count bytes in ' + path + ' including spaces and line endings and words. Return only the number.',
      'Посчитай байты в ' + path + ' без переносов строк. Верни только число.',
      'Count lines ending in X in ' + path + '. Return only the number.',
      'Read ' + path + ' and text.txt. Count words. Return only the number.',
      'Count nonblank lines in ' + path + '. Explain the result.',
      'Count blank lines in ' + path + '. Ignore lines containing only whitespace. Return only the number.',
      'Count words in ' + path + '. Return only the number and save a copy.',
      'Count lines in ' + path + '. Return the number of characters per line.',
      'Count lines in ' + path + ' and spaces. Return only the number.',
    ].entries()) {
      local.push({ content: 'Custom task' })
      assert.equal(await change('file-other-' + index, input), 'Custom task')
      assert.ok(requests.at(-1).tools.some(t => t.function.name === 'write'))
    }
    assert.equal(local.length, 0)
  } finally {
    unlinkSync(file)
  }
  console.log('PASS  file counts bind the read path and check complete local data without forwarding contents')
}
