import test from 'node:test'
import assert from 'node:assert/strict'
import { commandMatches, skillDraft } from '../../web/chat/composer.js'
import { markdown, preview } from '../../web/chat/markdown.js'
import { fieldCommand } from '../../web/chat/mcp.js'
import { route, locationFor } from '../../web/inside.js'
import { readReasoning, reasoningSlot } from '../../web/chat/reasoning.js'
import { workflow } from '../../web/hex/plans.js'
import { memoryHistory } from '../../web/ui.js'
import { access, login } from '../../web/access.js'
import { feed } from '../../web/chat/feed.js'
import { numericDraft, reportOperand } from '../../web/chat/local.js'
import { state, render } from './fixture.mjs'

test('verification is discoverable offline, without exposing admin actions to observers', () => {
  assert.match(render([]), /Verify Rattle code/)
  assert.match(render([]), /limitExample/)
  assert.doesNotMatch(render([], false), /writeScript|limitExample/)
  assert.match(workflow(state, 'clock'), /writeScript/)
})

test('only the final answer of this local question can anchor a fixed report', () => {
  const input = 'Convert 17 hours to minutes'
  const id = 'hours_to_minutes'
  const action = { tool: 'run_tool', path: id, proof: 'a'.repeat(64), receipt: 'b'.repeat(64) }
  const rows = [
    { role: 'user', local: true, content: input },
    { role: 'action', content: JSON.stringify(action) },
    { role: 'observation', content: '1020' },
  ]
  const valid = { role: 'assistant', content: '1020 minutes' }
  const controls = messages => feed({ ...state, custom: [id] }, messages, false, true, 'chat')
  const complete = [...rows, valid]
  assert.deepEqual(reportOperand(complete, 1), { sourceKind: 'question', input, expected: valid.content })
  assert.match(controls(complete), /scheduleAnswer/)
  for (const extra of [[], [{ ...valid, role: 'user' }, valid], [{ ...valid, content: '  ' }],
    [{ ...valid, job: 'later' }], [{ ...valid, status: 'failed' }], [{ ...valid, runId: 'other' }]]) {
    const messages = [...rows, ...extra]
    assert.equal(reportOperand(messages, 1), undefined)
    const html = controls(messages)
    assert.doesNotMatch(html, /scheduleAnswer/)
    assert.match(html, /deleteSavedTool/)
    assert.match(html, /inspectTool/)
  }
})

test('internal links accept bounded item keys and reject traversal and unknown pages', () => {
  assert.deepEqual(route(locationFor('chat', 't-1')), { page: 'chat', key: 't-1' })
  assert.equal(route('#/scripts/' + 'a'.repeat(64)).page, 'clock')
  for (const hash of ['#/scripts/' + 'b'.repeat(65), '#/tools/../x', '#/skills/%2f', '#/stats/key', '#/constructor', 'https://example.org'])
    assert.equal(route(hash), null)
})

test('markdown, approvals, history and failed tool observations never execute HTML', () => {
  const html = markdown('## Report\n- **ok** [task](#/scripts/one) [bad](javascript:x)\n`<img>`\n```rt\n<script>\n```')
  assert.match(html, /href="#\/scripts\/one"/)
  assert.match(html, /<strong>ok<\/strong>/)
  assert.match(html, /<code>&lt;img&gt;<\/code>/)
  assert.doesNotMatch(html, /<img>|<script>|href="javascript/)
  assert.doesNotMatch(preview({ tool: 'edit', old: '<b>', path: '<a>', input: '<img>' }), /<img>|<b>|<a>/)
  assert.doesNotMatch(memoryHistory([{ id: '1', time: 1, text: '<img>' }]), /<img>/)
  const error = render([{ role: 'tool', content: '{"tool":"read","path":"/tmp"}' },
    { role: 'observation', content: 'error: <img>' }])
  assert.match(error, /danger pre.*&lt;img&gt;/)
})

test('login, initial setup and tenant access expose distinct controls', () => {
  assert.match(login(true), /id="bootstrap"/)
  assert.match(login(false), /id="login"/)
  const user = { role: 'viewer', username: 'test', tenant: 'default' }
  assert.doesNotMatch(access(user, {}), /addMember|createTenant/)
  assert.match(access({ ...user, role: 'admin' }, { members: [] }), /createTenant/)
})

test('stream reader handles UTF-8 and JSON split at every byte', async () => {
  const encoded = new TextEncoder().encode('{"turn":42,"reasoning":"∑ 🌐"}\n{"reasoningDone":true}\n{"data":"ok"}\n')
  const response = new Response(new ReadableStream({
    start(controller) {
      for (const byte of encoded) controller.enqueue(Uint8Array.of(byte))
      controller.close()
    },
  }))
  const question = {}
  let draws = 0
  assert.deepEqual(await readReasoning(response, 's', question, () => draws++), { data: 'ok' })
  assert.equal(question.time, 42)
  assert.equal(draws, 1)
  assert.equal(reasoningSlot('another', 42), '')
  assert.match(reasoningSlot('s', 42), /data-thought="42"/)
  assert.equal(response.body.locked, false)
})

test('truncated, malformed and empty model streams fail and release the reader', async () => {
  for (const body of [null, '', '{"data":1}', 'not-json\n', '{"turn":2,"reasoning":"x"}\n']) {
    const response = new Response(body)
    await assert.rejects(readReasoning(response, 'bad', {}, () => {}))
    if (response.body) assert.equal(response.body.locked, false)
  }
})

test('command search handles slash commands, localized names and all search terms', () => {
  assert.ok(commandMatches('word_count use word_count Rattle tools', ' /ＵＳＥ   WORD_count '))
  assert.ok(commandMatches('Сумма по столбцу sum_csv', 'столб СУМ'))
  assert.ok(commandMatches('/help', ' / '))
  assert.ok(commandMatches('Café', 'cafe\u0301'))
  assert.equal(commandMatches('word_count use word_count', 'count skill'), false)
  assert.equal(commandMatches('Help /help', '[.*]'), false)
})

function mcpCommand(fields, ...values) {
  const data = new FormData()
  values.forEach((value, i) => data.set('field' + i, value))
  return fieldCommand('docs/find', fields, data)
}

test('MCP drafts preserve numeric spelling, escaped strings and explicit false while omitting unset fields', () => {
  const fields = [
    { name: '__proto__', type: 'string', required: true },
    { name: 'id', type: 'integer', required: true },
    { name: 'price', type: 'number', required: true },
    { name: 'scale', type: 'number', required: true },
    { name: 'exact', type: 'boolean', required: false },
    { name: 'archived', type: 'boolean', required: false },
  ]
  const query = '  "雪"\\a\nnext line  '
  const result = mcpCommand(fields, query, '9007199254740993', '-1.2500', '6.02E+23', 'false', '')
  assert.equal(result.text, '/mcp docs/find {"__proto__":' + JSON.stringify(query) +
    ',"id":9007199254740993,"price":-1.2500,"scale":6.02E+23,"exact":false}')
})

test('MCP drafts reject missing values, malformed numbers and fractional integers', () => {
  const fields = [{ name: 'limit', type: 'number', required: true }]
  assert.ok(mcpCommand(fields).error)
  for (const value of ['', '+1', '01', '.5', '1.', '1e', 'NaN', 'Infinity'])
    assert.ok(mcpCommand(fields, value).error, JSON.stringify(value))
  assert.ok(mcpCommand([{ ...fields[0], type: 'integer' }], '1.5').error)
})

test('MCP drafts fit the composer and UTF-8 limits after JSON escaping and engine re-encoding', () => {
  const fields = [{ name: 'query', type: 'string', required: true }]
  const room = 16000 - '/mcp docs/find {"query":""}'.length
  assert.equal(mcpCommand(fields, 'a'.repeat(room)).text.length, 16000)
  assert.ok(mcpCommand(fields, '"'.repeat(Math.floor(room / 2) + 1)).error)
  assert.ok(mcpCommand(fields, '雪'.repeat(5500)).error)
  // The engine spells each backspace as six ASCII bytes when preparing approval.
  assert.ok(mcpCommand(fields, '\b'.repeat(2800)).error)
})

test('skills keep the full chat draft and cannot become direct slash commands', () => {
  const draft = skillDraft('review', '/write unsafe.txt do not run', '  my draft\nnext')
  assert.equal(draft, 'Skill · review\n/write unsafe.txt do not run\n\n  my draft\nnext')
  assert.equal(skillDraft('review', '/tool make one', '').startsWith('/'), false)
})

test('only administrators can turn ordinary user prompts into editable skills', () => {
  const prompt = [{ role: 'user', content: '<svg>Check the invoice', time: 23 }]
  assert.match(render(prompt), /&lt;svg&gt;Check the invoice/)
  assert.match(render(prompt), /data-act="skillFromMessage"/)
  assert.doesNotMatch(render(prompt, false), /skillFromMessage/)
  assert.doesNotMatch(render([{ ...prompt[0], content: ' /read orders.csv' }]), /skillFromMessage/)
  assert.doesNotMatch(render([{ ...prompt[0], role: 'assistant' }]), /skillFromMessage/)
})

test('a pinned local execution needs a server-marked request and a settled observation', () => {
  const proof = 'a4'.repeat(32)
  const user = { role: 'user', local: true, content: 'Is this exactly 2 words: one two' }
  const action = { role: 'action', content: JSON.stringify({ tool: 'run_tool', path: 'exact_words_2', proof }) }
  const success = { role: 'observation', content: 'true' }
  const label = /Ran the saved tool without a model/
  assert.match(render([user, action, success]), label)
  const current = { ...action, content: JSON.stringify({ ...JSON.parse(action.content), receipt: 'ab'.repeat(32) }) }
  const link = (custom, admin, row = current) => feed({ ...state, custom }, [user, row, success], false, admin, "chat")
  assert.doesNotMatch(link(["exact_words_2"], true, action), /data-act="inspectTool"/)
  assert.match(link(["exact_words_2"], true, action), /Verified by Rattle/)
  assert.match(link(["exact_words_2"], true), /data-act="inspectTool"/)
  assert.doesNotMatch(link([], true), /data-act="inspectTool"/)
  assert.doesNotMatch(link(["exact_words_2"], false), /data-act="inspectTool"/)
  assert.match(render([user, action, success]), /Verified by Rattle/)
  for (const events of [
    [{ ...user, local: false }, action, success], [user, action], [user, action, { ...success, content: 'error: false' }],
    [user, { ...action, content: action.content.replace(proof, 'invalid') }, success],
    [user, action, { role: 'assistant', content: 'true' }],
  ]) assert.doesNotMatch(render(events), label)
})

test('inline numeric reuse preserves the approved capacity and drops only the variable operand', () => {
  function turn(content, tool, path, packing) {
    return [
      { role: 'user', local: true, content },
      { role: 'action', content: JSON.stringify({ tool, path, packing: tool === 'run_tool' ? packing : undefined }) },
      { role: 'observation', content: '1' },
      { role: 'plan', content: JSON.stringify({ kind: 'tool', local: true, title: path, packing }) },
    ]
  }
  for (const kind of ['preview_tool', 'run_tool']) {
    const row = turn('How many packs of 12 for 12 items?', kind, 'packs_of_12', { capacity: 12, items: 12 })
    assert.deepEqual(numericDraft(row, 0), { prefix: 'How many packs of 12 for ', suffix: ' items?' })
    const rus = turn('Сколько ящиков по 12 нужно для 0010 предметов?', kind, 'packs_of_12', { capacity: 12, items: 10 })
    assert.deepEqual(numericDraft(rus, 0), { prefix: 'Сколько ящиков по 12 нужно для ', suffix: ' предметов?' })
    const duration = turn('Convert 7 hours to seconds', kind, 'hours_to_seconds')
    assert.deepEqual(numericDraft(duration, 0), { prefix: 'Convert ', suffix: ' hours to seconds' })
    for (const data of [undefined, { capacity: 2, items: 12 }, { capacity: 12, items: 13 }]) {
      assert.equal(numericDraft(turn(row[0].content, kind, 'packs_of_12', data), 0), undefined)
    }
    for (const bad of [
      [row[0]], [{ ...row[0], local: false }, ...row.slice(1)],
      [row[0], { role: 'action', content: '{' }], [row[0], { role: 'observation', content: row[1].content }],
      turn('Convert 7 hours to minutes', 'read', 'hours_to_minutes'),
      turn('How many boxes of 11 for 7 items?', kind, 'packs_of_12', { capacity: 11, items: 7 }),
      turn('Convert 1 hour to seconds: 123 private', kind, 'hours_to_seconds'),
      turn('Convert 4294967296 days to minutes', kind, 'days_to_minutes'),
      turn('How many boxes of 11 for 7 or 8 items?', kind, 'packs_of_11', { capacity: 11, items: 8 }),
    ]) assert.equal(numericDraft(bad, 0), undefined)
  }
})
