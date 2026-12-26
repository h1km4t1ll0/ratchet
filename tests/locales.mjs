import { modules } from './assets.mjs'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'

const web = new URL('../web/', import.meta.url)
const read = (file) => readFileSync(new URL(file, web), 'utf8')
const locales = readdirSync(new URL('locales/', web)).filter((file) => file.endsWith('.json'))
const reference = JSON.parse(read('locales/ru.json'))
const labels = new Set()
for (const file of modules) {
  for (const [, key] of read('../frontend/' + file).matchAll(/\b(?:tr|liveLabel)\(\s*'([^']+)'/g)) labels.add(key)
}
assert.ok(labels.size > 0)
for (const key of labels) assert.ok(reference[key], 'Missing label: ' + key)
// The client translates these engine responses by value at runtime.
for (const key of [
  'Enter a whole number from 0 to 4294967295.',
  'This request cannot run locally.',
  'Another tool already uses this name. No program was run.',
  'The result did not match the requested rule. Nothing was enabled.',
  'Insufficient permissions',
  'Task changed. Reopen it before saving.',
  'Previous report recovered. No new run started.',
  'Report delivery interrupted. Check run history before starting again.',
]) assert.ok(reference[key], 'Missing server message: ' + key)
const codes = Array.from(read('../frontend/i18n.ts').matchAll(/^  ([a-z]{2}): \[/gm), (match) => match[1])
assert.deepEqual(codes.sort(), ['en', ...locales.map((file) => file.slice(0, -5))].sort())
for (const file of locales) {
  const values = JSON.parse(read('locales/' + file))
  assert.deepEqual(Object.keys(values).sort(), Object.keys(reference).sort(), file)
  for (const [key, value] of Object.entries(values)) {
    assert.equal(typeof value, 'string', file + ' ' + key)
    assert.ok(value.trim() && !/[<>"\n]/.test(value), file + ' ' + key)
    if (key.includes('4294967295')) assert.ok(value.includes('4294967295'), file + ' ' + key)
    for (const token of [
      'Ratchet',
      'MLX',
      'Rattle',
      'RATCHET_PLUGIN_URL',
      'TODO.md',
      '/propose',
      'default',
    ]) {
      if (key.includes(token)) assert.ok(value.includes(token), file + ' ' + key)
    }
  }
  assert.equal(new Set(['Fast', 'Low', 'Medium', 'High'].map((key) => values[key])).size, 4)
  assert.equal(new Set(['Low', 'Medium', 'High', 'Maximum'].map((key) => values[key])).size, 4)
}
console.log(
  'PASS',
  codes.length,
  'languages,',
  labels.size,
  'interface strings and',
  Object.keys(reference).length - labels.size,
  'additional messages',
)
