import test from 'node:test'
import assert from 'node:assert/strict'
import { readExamples, writeExamples, captureIndex, checkInspection, compareCases, firstDifference } from '../../web/hex/toolcases.js'
import { proof } from './fixture.mjs'

test('installed tools pin one binary and compare exact outputs independently of its proof', async () => {
  const instance = { name: 'echo', script: 'source' }
  const active = () => true
  const examples = [{ input: '雪', expected: '雪' }, { input: 'A\n', expected: 'A' }]
  const preview = async input => ({ proof, output: input })
  checkInspection({ proof, output: '' }, false, instance)
  assert.equal(instance.proof, proof)
  assert.deepEqual(await compareCases(examples, instance, preview, active), [
    { output: '雪', match: true }, { output: 'A\n', match: false },
  ])
  const other = { proof: 'a'.repeat(64), output: 'wrong executable' }
  await assert.rejects(compareCases(examples, instance, async () => other, active), /executable changed/)
  assert.equal(instance.proof, proof)
  assert.throws(() => checkInspection({ proof, output: 'unexpected' }, false, instance))
  assert.throws(() => checkInspection({ proof: 'bad', output: '' }, true, instance))
  assert.throws(() => checkInspection(null, false))
})

test('tool cases stop if the editor closes and reject invalid batches before execution', async () => {
  const instance = { name: 'echo', script: 'source' }
  const sample = { input: 'A', expected: 'A' }
  let calls = 0
  const preview = async input => { calls++; return { proof, output: input } }
  for (const invalid of [[], [sample, { input: 'a', expected: '' }], [{ input: 'a', expected: ' \n\t\u00a0' }], Array(7).fill(sample)]) {
    assert.equal(await compareCases(invalid, instance, preview, () => true), undefined)
  }
  await assert.rejects(compareCases([sample, { input: '雪'.repeat(5500), expected: 'x' }], instance, preview, () => true), /16 KB/)
  assert.equal(calls, 0)
  assert.equal(await compareCases([sample, sample], instance, preview, () => calls === 0), undefined)
  assert.equal(calls, 1)
  assert.equal(instance.proof, undefined)
})

test('capturing a tool result preserves unfinished rows and exact line endings', () => {
  const empty = { input: '', expected: '' }
  const typed = { input: 'keep', expected: '' }
  const sample = { input: 'hello', expected: 'hello\n' }
  assert.equal(captureIndex([empty], sample), 0)
  assert.equal(captureIndex([typed], sample), 1)
  assert.equal(captureIndex([typed, empty, typed], sample), 1)
  assert.equal(captureIndex([typed, empty], { input: '', expected: '0' }), 1)
  assert.equal(captureIndex([typed, empty], { input: 'keep', expected: 'answer' }), -1)
  assert.equal(captureIndex([sample], sample), -1)
  assert.equal(captureIndex(Array(6).fill(typed), sample), -1)
  assert.equal(captureIndex([empty], { input: 'hello', expected: 'hello\r\n' }), -1)
  assert.equal(captureIndex([empty], empty), -1)
})

test('first difference locates invisible edits and selects complete Unicode code points', () => {
  assert.equal(firstDifference('🍓\n', '🍓\n'), undefined)
  assert.deepEqual(firstDifference('a\n🪴😆', 'a\n🪴😅'), {
    index: 4, line: 2, column: 2, expected: '😆', actual: '😅',
  })
  assert.deepEqual(firstDifference('雪\n', '雪\r\n'), {
    index: 1, line: 1, column: 2, expected: '\n', actual: '\r',
  })
  assert.deepEqual(firstDifference('a\n', 'a\n '), {
    index: 2, line: 2, column: 1, expected: '', actual: ' ',
  })
  assert.deepEqual(firstDifference('a\n', 'a'), {
    index: 1, line: 1, column: 2, expected: '\n', actual: '',
  })
  assert.equal(firstDifference('a'.repeat(16000) + 'b', 'a'.repeat(16000)).index, 16000)
})

test('portable tool examples contain only bounded editable text for the named tool', () => {
  const name = 'invoice'
  const sample = { input: '🍎\n🍎\n', expected: ' 2\n' }
  const tests = [sample, { input: '', expected: '0' }]
  const pack = examples => JSON.stringify({ format: 'ratchet.examples.v1', tool: name, examples })
  const file = writeExamples(name, [{ ...sample, proof, script: 'hidden' }, tests[1]])
  assert.equal(file.includes('hidden'), false)
  assert.equal(file.includes(proof), false)
  assert.deepEqual(readExamples(name, file), tests)
  assert.equal(readExamples('another_name', file), undefined)
  assert.equal(readExamples(name, file + ' '.repeat(1024 * 1024)), undefined)
  for (const invalid of ['null', '[]', '{}', '{', null, JSON.stringify({ ...JSON.parse(file), proof }),
    pack([]), pack([null]), pack([{}]), pack(Array(7).fill(sample)), pack([{ ...sample, proof }]),
    pack([{ ...sample, expected: '  \t ' }]), pack([{ ...sample, input: 'changed\r\n' }]),
    pack([{ ...sample, input: 1 }]), pack([{ ...sample, input: '\ud800' }]),
    pack([{ ...sample, expected: '\x00' }]), pack([{ ...sample, input: '雪'.repeat(5462) }])])
    assert.equal(readExamples(name, invalid), undefined)
  assert.deepEqual(readExamples(name, pack(Array(6).fill(sample))), Array(6).fill(sample))
  assert.equal(writeExamples(name, [{ input: '', expected: ' ' }]), undefined)
})
