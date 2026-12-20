import assert from 'node:assert/strict'
import test from 'node:test'
import { countCommand, countRecord, countSkill } from '../../web/hex/counts.js'
import { feed } from '../../web/chat/feed.js'
import { state } from './fixture.mjs'

test('local count drafts validate unit, workspace path and UTF-8 byte limit', () => {
  const valid = 'α'.repeat(256)
  assert.equal(countCommand('bytes', valid), '/count bytes ' + valid)
  for (const path of ['', ' ', ' a', 'a ', 'a\nb', './dir', 'dir//name', 'dir/.hidden', '/etc',
    valid + 'a', 'name\u202e', 'a\\b', '<svg>', 'child/../a']) assert.equal(countCommand('lines', path), undefined)
  for (const unit of ['word', 'empty', 'words\n/read', 'constructor', '']) {
    assert.equal(countCommand(unit, 'one'), undefined)
  }
})

test('reuse needs read access and a receipt for the exact command', () => {
  const path = 'folder/Shift 01.log'
  const result = { path, unit: 'lines', count: 2, bytes: 42 }
  const events = [
    { role: 'user', content: '/count lines ' + path },
    { role: 'action', content: JSON.stringify({ tool: 'read', path }) },
    { role: 'observation', content: '2' },
    { role: 'count_receipt', content: JSON.stringify(result) },
    { role: 'assistant', content: '2' },
  ]
  const render = (tools, waiting = false) => feed({ ...state, config: { tools } }, events, waiting, false, 'count')
  assert.deepEqual(countRecord(events, 1), result)
  assert.match(render('read'), /data-act="reuseCount"/)
  assert.match(render('search'), /class="file-count"/)
  assert.doesNotMatch(render('search'), /reuseCount/)
  assert.doesNotMatch(render('read', true), /reuseCount/)
  for (const content of ['/count lines another', '/count blank ' + path, '/read ' + path]) {
    events[0].content = content
    assert.doesNotMatch(render('read'), /file-count|reuseCount/)
  }
})

test('a missing timestamp never produces an invalid date next to a numeric answer', () => {
  for (const time of [undefined, null, NaN, 1e17])
    assert.doesNotMatch(feed(state, [{ role: 'assistant', content: '2', time }], false, false, 'count'), /Invalid Date|1970/)
})

test('only an exact single count command can open the saved query editor', () => {
  const path = 'folder/Shift 01.log'
  const text = '/count nonblank ' + path
  assert.deepEqual(countSkill(text), { unit: 'nonblank', path })
  for (const invalid of [' ' + text, text + ' ', text + '\n', text + '\r\n/read notes', text + '\u2028next',
    text + '\0', '/count blank ../x', '/count word file', '/count words  secret', '/count words\tfile',
    '/count words .private', '/count words ' + 'α'.repeat(257), '/count bytes ']) {
    assert.equal(countSkill(invalid), undefined, invalid)
  }
})
