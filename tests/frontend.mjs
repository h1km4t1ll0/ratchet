import test from 'node:test'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { readExamples, writeExamples, captureIndex, checkInspection, compareCases, firstDifference } from '../web/toolcases.js'
import { editableConditions, unsigned } from '../web/filters.js'
import { commandMatches, skillDraft } from '../web/composer.js'
import { editPreview, markdown, preview, reviewable, settingPreview } from '../web/chat.js'
import { route, locationFor } from '../web/inside.js'
import { proofBadge, proofError, alternateExample, exampleGuide, repairExamples, repairComparison } from '../web/proof.js'
import { readReasoning, reasoningSlot } from '../web/reasoning.js'
import { reviewResult, workflow } from '../web/learning.js'
import { feed, memoryHistory, pendingExample, matchesPendingSource, csvAction, csvSkill, csvReadback, exportRecord } from '../web/ui.js'
import { access, login } from '../web/access.js'

const proof = 'abcdef01'.repeat(8)
const state = { config: { provider: 'offline', tools: 'list' }, jobs: [], history: [] }
const render = (messages, admin = true) => feed(state, messages, false, admin, 'chat')
const tool = { kind: 'tool', token: 't', title: 'uppercase', script: '<script>', example: '</textarea>', sample: 'A' }
const plan = value => ({ role: 'plan', content: JSON.stringify(value) })

test('only admins can open a complete Rattle code block for inspection', () => {
  const assistant = content => ({ role: 'assistant', content, time: 1 })
  const code = '```rt\nfn run() {}\n```'
  assert.match(render([assistant(code)]), /check-snippet/)
  assert.match(markdown(code.replace('rt', 'Rattle'), true), /check-snippet/)
  assert.doesNotMatch(render([assistant(code)], false), /check-snippet/)
  assert.doesNotMatch(render([{ role: 'user', content: code, time: 1 }]), /check-snippet/)
  for (const block of [code.slice(0, -3), code.replace('rt', 'rust'), '```rt\n\n```'])
    assert.doesNotMatch(markdown(block, true), /check-snippet/)
})

test('proof display rejects absent, truncated and untrusted markup', () => {
  for (const digest of [null, 1, [], {}, '', proof.slice(1), proof + 'a', 'g'.repeat(64), '<img src=x>', proof + '\n'])
    assert.equal(proofBadge(digest), '')
  assert.match(proofBadge(proof), /theorem.*verdict/s)
  assert.ok(proofBadge(proof).includes(proof))
})

test('count evidence needs a tested tool, a known unit and a decimal result', () => {
  const count = { ...tool, proof, outputCheck: 'input', measurement: 'bytes', sample: '0' }
  const card = changes => render([plan({ ...count, ...changes })])
  for (const [measurement, unit] of Object.entries({
    bytes: 'UTF-8 bytes', scalars: 'Unicode code points', words: 'Whitespace-separated words', lines: 'Lines',
  })) {
    const html = card({ measurement })
    assert.ok(html.includes('Actual output · ' + unit))
    assert.ok(html.includes('Count checked on empty and multilingual text.'))
  }
  for (const changes of [{ proof: 'bad' }, { sample: '03' }, { sample: '2 ' }, { outputCheck: 'report' },
    { measurement: 'constructor' }, { measurement: '<img>' }, { measurement: ['words'] }])
    assert.doesNotMatch(card(changes), /count-check|Actual output ·|<img>/)
  const closed = { role: 'error', content: 'Rejected', decision: count.token }
  assert.doesNotMatch(render([plan(count), closed]), /count-check|id="toolPlan"|class="proof"/)
  assert.equal(pendingExample([plan(count), closed], count.token), undefined)
})

test('proof errors distinguish open goals, timeouts and untrusted plain messages', () => {
  const failed = proofError('Task not enabled. rattle build: theorem error: `deny` has goals <svg>')
  assert.match(failed, /Contract not proved/)
  assert.match(failed, /<code>deny<\/code>/)
  assert.match(failed, /&lt;svg&gt;/)
  assert.doesNotMatch(failed, /build-ok|<svg>/)
  assert.doesNotMatch(proofError('rattle build: verdict time limit'), /Contract not proved/)
  assert.equal(proofError('failed <script>'), 'failed &lt;script&gt;')
  assert.equal(exampleGuide('my own program'), '')
  assert.equal(alternateExample('my own program'), undefined)
})

test('repair comparison changes one line at a time and never issues a verdict', () => {
  const script = '#[total]\nfn empty(n: usize) -> bool\n    ensures { result ≡ eqb n 0 }\n{ n == 0 || n == 7 }\n\nfn run() {\n    println!("{}", empty(0));\n}'
  assert.equal(repairExamples('my own program'), undefined)
  assert.equal(repairExamples(alternateExample(script)), undefined)
  const [fix, weakened] = repairExamples(script)
  const fixture = name => readFileSync(new URL(`../examples/repair/${name}.rt`, import.meta.url), 'utf8')
  assert.equal(fixture('original'), script + '\n')
  assert.equal(fixture('fixed'), fix.script + '\n')
  assert.equal(fixture('weakened'), weakened.script + '\n')
  assert.equal(fix.base, script)
  assert.equal(weakened.base, script)
  assert.equal(fix.script, alternateExample(script))
  assert.equal(weakened.script, script.replace('result ≡ eqb n 0', 'result ≡ result'))
  for (const [change, status] of [[fix, 'body'], [weakened, 'blocked']]) {
    const row = repairComparison(change.base, change.script, status)
    assert.match(row, /<del>.*<ins>/)
    assert.doesNotMatch(row, /Verified by Rattle|build-ok|data-act=/)
  }
  for (const value of ['unchanged', 'unconstrained', 'true', {}, null])
    assert.throws(() => repairComparison(script, fix.script, value))
  for (const candidate of [script, script + '\n', 'x\ny', fix.script.replace('run', 'go')])
    assert.throws(() => repairComparison(script, candidate, 'body'))
  assert.match(repairComparison('<svg>', '<img>', 'blocked'), /&lt;img&gt;/)
  assert.doesNotMatch(repairComparison('<svg>', '<img>', 'blocked'), /<svg>|<img>/)
})

test('legacy SDK traces and legacy tool drafts have no proof badge', () => {
  const legacy = reviewResult({ checked: 'files,diff,files,post' })
  assert.match(legacy, /List files → Find changes → Message/)
  assert.doesNotMatch(legacy, /build-ok/)
  assert.doesNotMatch(render([plan(tool)]), /build-ok/)
  assert.match(reviewResult({ proof, sample: '<img>', checked: '' }), /&lt;img&gt;/)
})

test('automatic checks belong only to complete matching previews', () => {
  const report = { proof, checked: 'post', sample: 'ok', outputCheck: 'report' }
  const card = changes => render([plan({ ...tool, proof, outputCheck: 'input', ...changes })])
  assert.match(card({}), /another input/)
  assert.match(reviewResult(report), /report to the function result/)
  for (const change of [{ outputCheck: 'report' }, { outputCheck: '<img>' }, { outputCheck: true },
    { proof: 'bad' }, { sample: '' }, { example: null }])
    assert.doesNotMatch(card(change), /output-check|<img>/)
  for (const change of [{ outputCheck: 'input' }, { proof: 'bad' }, { sample: ' ' }, { checked: null }])
    assert.doesNotMatch(reviewResult({ ...report, ...change }), /output-check/)
  for (const mode of ['preview', 'verify']) assert.doesNotMatch(proofBadge(proof, mode, 'input'), /output-check/)
})

test('private reports keep the automatic check without displaying workspace output', () => {
  const draft = { proof, sample: '', outputCheck: 'report' }
  for (const read of ['files', 'load', 'memory', 'diff']) {
    const html = reviewResult({ ...draft, checked: read + ',post' })
    assert.match(html, /output-check/)
    assert.match(html, /→ Message/)
    assert.doesNotMatch(html, /Actual output/)
  }
  for (const checked of ['post', 'reload', 'unknown', '', 'agent', 'ask'])
    assert.doesNotMatch(reviewResult({ ...draft, checked }), /output-check/)
})

test('schedule cards hide earlier proof and output if HTML changes the source', () => {
  const draft = { token: 't', title: 'Daily', cron: '0 9 * * *', offset: '0', proof, checked: 'post', sample: 'Sample', outputCheck: 'report' }
  const card = script => render([plan({ ...draft, script })])
  assert.match(card('\nfn run() {}'), /build-ok/)
  for (const script of ['fn run() {\r\n}', 'fn run() {\r}', 'fn run() {\0}'])
    assert.doesNotMatch(card(script), /build-ok|build-preview|output-check/)
})

test('a refused edit cannot retire a different pending schedule', () => {
  const script = 'fn run() { println!("hello"); }'
  const first = plan({ token: 't', script })
  assert.ok(matchesPendingSource([first], 't', script))
  for (const change of [null, undefined, [script], script + ' ', script + '\n'])
    assert.equal(matchesPendingSource([first], 't', change), false)
  for (const next of [plan({ token: 'u', script }), { decision: 't' }, { role: 'plan', content: '{' }])
    assert.equal(matchesPendingSource([first, next], 't', script), false)
})

test('only the current admin tool draft offers approval, with escaped code and input', () => {
  const current = plan({ ...tool, proof })
  const html = render([current])
  assert.match(html, /build-ok/)
  assert.match(html, /&lt;script&gt;/)
  assert.match(html, /&lt;\/textarea&gt;/)
  assert.doesNotMatch(render([current], false), /id="toolPlan"/)
  assert.doesNotMatch(render([current, { role: 'assistant', content: 'Done', time: 1, decision: 't' }]), /id="toolPlan"/)
})

test('replay uses the exact pair from a complete pending tool and no older draft', () => {
  const live = { ...tool, proof, sample: 'result\r\n' }
  for (const example of ['', '\n', 'A\r\nB', 'A\0B', ' 🧪 ', '<img>']) {
    const current = plan({ ...live, example })
    assert.deepEqual(pendingExample([current], 't'), { input: example, expected: live.sample })
    assert.equal(pendingExample([current], 'different'), undefined)
    for (const newer of [plan({ token: 'new' }), { role: 'assistant', decision: 't' }, { role: 'plan', content: '{' }])
      assert.equal(pendingExample([current, newer], 't'), undefined)
    const html = render([current])
    assert.match(html, /data-act="replayTool"/)
    assert.doesNotMatch(html, /<img>|\r|\0/)
    assert.ok(html.includes('result\\r\\n'))
  }
  const invisible = render([plan({ ...live, example: 'ok\u202ehidden' })])
  assert.ok(invisible.includes('ok\\u202ehidden'))
  assert.ok(!invisible.slice(0, invisible.indexOf('<textarea')).includes('\u202e'))
  for (const change of [{ token: '' }, { title: ' ' }, { proof: '' }, { proof: proof + '!' }, { example: null }, { sample: ['x'] }, { sample: ' \n' }, { script: '\0' }]) {
    const current = plan({ ...live, ...change })
    const html = render([current])
    assert.equal(pendingExample([current], 't'), undefined)
    assert.match(html, /data-rejected="true"/)
    assert.match(html, /class="primary" disabled/)
    assert.match(html, /data-act="cancelTool"/)
    assert.doesNotMatch(html, /build-ok|build-preview|data-act="replayTool"|data-act="tryTool"/)
  }
})

test('verification is discoverable offline, without exposing admin actions to observers', () => {
  assert.match(render([]), /Verify Rattle code/)
  assert.doesNotMatch(render([], false), /writeScript/)
  assert.match(workflow(state, 'clock'), /writeScript/)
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

test('CSV review uses structured actions and escapes filters and results', () => {
  const csv = { tool: 'sum_csv', path: 'report.csv', column: 'units', filter: 'label=<img>' }
  const action = { role: 'action', content: JSON.stringify(csv) }
  assert.deepEqual(csvAction(action), csv)
  for (const other of [{ tool: 'write' }, { filter: 5 }, { path: 'x\ny' }])
    assert.equal(csvAction({ ...action, content: JSON.stringify({ ...csv, ...other }) }), undefined)
  assert.equal(csvAction({ ...action, role: 'assistant' }), undefined)
  const messages = [action, { role: 'observation', content: '<svg>' }]
  const html = render(messages)
  assert.match(html, /label=&lt;img&gt;/)
  assert.match(html, /&lt;svg&gt;/)
  assert.doesNotMatch(html, /data-act="editCsv"/)
  assert.match(feed({ ...state, config: { tools: 'read' } }, messages, false, true, 'chat'), /data-act="editCsv"/)
})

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

test('export approval keeps the exact write visible and explains only explicit CSV conditions', () => {
  const selection = { table: 'stock<1>.csv', rule: 'routing&cost.md', column: 'code',
    filter: 'status=<img> AND qty>=18446744073709551615' }
  const action = { tool: 'write', path: 'output.txt', input: '<b>,Ω', selection }
  assert.ok(reviewable(action))
  assert.equal(reviewable({ ...action, input: '' }), false)
  assert.ok(reviewable({ tool: 'write', path: 'plain', input: 'text' }))
  const html = preview(action)
  assert.match(html, /stock&lt;1&gt;.csv/)
  assert.match(html, /routing&amp;cost.md/)
  assert.match(html, /status=&lt;img&gt; AND qty&gt;=18446744073709551615/)
  assert.match(html, /status<\/bdi> <span>Equals<\/span> <bdi>&lt;img&gt;/)
  assert.match(html, /At least<\/span> <bdi>18446744073709551615/)
  assert.match(html, /output.txt/)
  assert.match(html, /class="added">&lt;b&gt;,Ω/)
  assert.doesNotMatch(html, /<img>|<b>|class="proof"|Saved and read back/)
  const without = preview({ ...action, selection: { ...selection, rule: '', filter: '' } })
  assert.match(without, /All rows/)
  assert.doesNotMatch(without, /Rule file|query-conditions/)
  for (const filter of ['east', 'id=3,qty>bad', 'age>9=wrong', 'x=1\ny=2', 'x=1,'.repeat(16) + 'x=1']) {
    const raw = preview({ ...action, selection: { ...selection, filter } })
    assert.match(raw, /selection-preview/)
    assert.doesNotMatch(raw, /query-conditions/)
  }
  for (const patch of [{ tool: 'edit' }, { selection: {} }, { selection: null },
    { path: selection.table }, { selection: { ...selection, unexpected: 'x' } },
    { selection: { ...selection, filter: {} } }, { selection: { ...selection, column: '' } }]) {
    assert.equal(reviewable({ ...action, ...patch }), false)
    const plain = preview({ ...action, ...patch })
    assert.match(plain, /Incomplete query details/)
    assert.doesNotMatch(plain, /selection-preview/)
    assert.match(plain, /&lt;b&gt;,Ω/)
  }
})

test('edit previews isolate changed Unicode text and preserve complete literal strings', () => {
  const prefix = 'data\r\n'.repeat(30)
  const suffix = '<b>'.repeat(100)
  const old = prefix + '😄' + suffix
  const input = prefix + '😊' + suffix
  const diff = editPreview(old, input)
  assert.match(diff, /<mark>😄<\/mark>/)
  assert.match(diff, /<mark>😊<\/mark>/)
  assert.doesNotMatch(diff, /<b>|\uFFFD/)
  assert.match(diff, /…data|…ta|…\r/)
  assert.ok(diff.includes('data\\r\\n'.repeat(30)))
  assert.match(editPreview('word', ''), /<mark>word<\/mark>.*<mark><\/mark>/s)
  assert.match(editPreview('xy', 'xxy'), /<mark>x<\/mark>/)
  assert.match(editPreview('x', 'x'), /<mark><\/mark>/)
  const action = { tool: 'edit', old, input, path: 'example.txt' }
  assert.ok(preview(action).includes(diff))
  const message = { role: 'action', content: JSON.stringify(action) }
  const attempt = render([message, { role: 'observation', content: 'error: <img>' }])
  assert.ok(attempt.includes(diff))
  assert.match(attempt, /class="danger">error: &lt;img&gt;/)
  assert.doesNotMatch(render([{ ...message, role: 'assistant' }]), /class="edit-preview"/)
  assert.doesNotMatch(render([{ role: 'action', content: '{"tool":"edit","old":1}' }]), /class="edit-preview"/)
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

test('scoped approvals and receipts display the same escaped target and both values', () => {
  const change = { tool: 'set_ini', section: 'server<img>', key: 'port', path: 'client.ini', old: '80', input: '443' }
  const card = settingPreview(change)
  assert.match(card, /\[server&lt;img&gt;\]/)
  assert.match(card, /port.*80.*443/s)
  assert.doesNotMatch(card, /<img>|Verified by Rattle/)
  assert.ok(preview(change).includes(card))
  const action = { role: 'action', content: JSON.stringify(change) }
  const failure = render([action, { role: 'observation', content: 'error: <img>' }])
  assert.ok(failure.includes(card))
  assert.match(failure, /class="danger">error: &lt;img&gt;/)
  assert.doesNotMatch(failure, /<img>/)
  for (const k of Object.keys(change)) assert.equal(settingPreview({ ...change, [k]: undefined }), '')
  assert.doesNotMatch(render([{ ...action, role: 'assistant' }]), /class="ini-review"/)
})

test('only canonical single-line table commands reopen the skill editor', () => {
  for (const tool of ['sum_csv', 'select_csv']) {
    const command = '/' + tool + ' reports/цены.csv amount'
    const fields = { tool, path: 'reports/цены.csv', column: 'amount' }
    assert.deepEqual(csvSkill(command), { ...fields, filter: '' })
    assert.deepEqual(csvSkill(command + ' label=New York,qty>=8'), { ...fields, filter: 'label=New York,qty>=8' })
    for (const malformed of [command + '\n', command + '\r/write secret', command + '\t', command + '\u0000x',
      command + '\u2028/write bad', command + ' ', ' ' + command, command.replace(' ', '  '), '/' + tool + ' file.csv',
      '/write bad file', '/use sum_csv 1', '/select_csvx file key', 'Example ' + command])
      assert.equal(csvSkill(malformed), undefined)
  }
})

test('CSV receipts require adjacent observations, correct UTF-8 bytes and a matching target', () => {
  const name = '<b>.txt'
  const value = 'A,洋'
  const act = fields => ({ role: 'action', content: JSON.stringify(fields) })
  const observation = content => ({ role: 'observation', content })
  const sequence = [
    act({ tool: 'select_csv', path: 'r.csv', column: 'key', filter: '' }), observation(value),
    act({ tool: 'write', path: name, input: value }), observation('saved 5 bytes to workspace/' + name),
    act({ tool: 'read', path: name }), observation(value),
  ]
  assert.equal(csvReadback(sequence, 0), name)
  const shared = sequence.with(3, observation('saved 5 bytes to tenants/team/' + name))
  assert.equal(csvReadback(shared, 0, 'team'), name)
  assert.equal(csvReadback(shared, 0, 'other'), undefined)
  assert.equal(csvReadback(shared, 0), undefined)
  assert.equal(csvReadback(sequence, 0, 'team'), undefined)
  assert.equal(csvReadback(sequence.with(3, observation('saved 5 bytes to workspace/other/' + name)), 0), undefined)
  assert.match(render(sequence), /<bdi>&lt;b&gt;\.txt<\/bdi>/)
  assert.doesNotMatch(render(sequence), /class="proof"/)
  for (let i = 0; i < sequence.length; i++) {
    assert.equal(csvReadback(sequence.slice(0, i), 0), undefined)
    assert.equal(csvReadback(sequence.with(i, { ...sequence[i], role: 'assistant' }), 0), undefined)
  }
  for (const [index, msg] of [
    [1, observation('0 rows matched.')], [1, observation('error: unknown')],
    [2, act({ tool: 'write', path: name, input: '洋,A' })], [2, act(null)],
    [3, observation('saved 3 bytes to workspace/' + name)], [3, observation('error: denied')],
    [4, act({ tool: 'read', path: 'other.txt' })], [4, { role: 'action', content: 'plain text' }],
    [5, observation(value + '\n')],
  ]) assert.equal(csvReadback(sequence.with(index, msg), 0), undefined)
})

test('an export card binds an engine event to the last selection and its own workspace', () => {
  const path = 'reports/итог.txt'
  const value = 'A,<img>,雪'
  const bytes = Buffer.byteLength(value)
  const act = fields => ({ role: 'action', content: JSON.stringify(fields) })
  const observation = content => ({ role: 'observation', content })
  const event = fields => ({ role: 'export_receipt', content: JSON.stringify(fields) })
  const receipt = event({ path, bytes })
  const data = [
    act({ tool: 'select_csv', path: 's.csv', column: 'id', filter: 'qty<7' }), observation(value),
    act({ tool: 'write', path, input: value }), observation('saved ' + bytes + ' bytes to workspace/' + path),
    act({ tool: 'read', path }), observation(value),
  ]
  const full = [...data, receipt]
  const reuse = (admin, waiting, tools) => feed({ ...state, config: { tools } }, full, waiting, admin, 'chat')
    .split('<details class="export-receipt">')[1].split('</details>')[0]
  assert.match(reuse(true, false, 'read'), /data-act="editCsv" data-id="0" aria-label="Reuse query"/)
  assert.doesNotMatch(reuse(false, false, 'read'), /editCsv/)
  assert.doesNotMatch(reuse(true, true, 'read'), /editCsv/)
  assert.doesNotMatch(reuse(true, false, 'write'), /editCsv/)
  assert.match(reuse(true, false, 'read,skill'), /data-act="receiptSkill" data-id="6"/)
  for (const flags of [[true, true, 'read,skill'], [false, false, 'read,skill'], [true, false, 'read'], [true, false, 'skill']])
    assert.doesNotMatch(reuse(...flags), /receiptSkill/)
  assert.equal(exportRecord(full, 6, 'other'), undefined)
  assert.equal(exportRecord(full, 5, 'default'), undefined)
  assert.equal(exportRecord(full, 6, 'default').command, '/select_csv s.csv id qty<7')
  const altered = (fields) => full.with(0, act({ tool: 'select_csv', path: 's.csv', column: 'id', filter: '', ...fields }))
  for (const patch of [{ path: 'two words.csv' }, { column: 'item code' }, { filter: ' id=3' },
    { filter: 'qty=2\tinvalid' }, { filter: 'x=' + '雪'.repeat(2800) }]) {
    const rows = altered(patch)
    assert.equal(exportRecord(rows, 6, 'default')?.command, undefined)
    const rendered = feed({ ...state, config: { tools: 'read,skill' } }, rows, false, true, 'chat')
    assert.match(rendered, /class="export-receipt"/)
    assert.doesNotMatch(rendered, /receiptSkill/)
  }
  assert.equal(exportRecord(altered({}), 6, 'default').command, '/select_csv s.csv id')
  const result = render(full)
  assert.match(result, /<details class="export-receipt">/)
  assert.match(result, /Saved and read back/)
  assert.match(result, /<bdi>reports\/итог.txt<\/bdi>/)
  assert.match(result, /A,&lt;img&gt;,雪/)
  assert.match(result, /qty&lt;7/)
  assert.match(result, /data-act="copy" data-id="5"/)
  assert.doesNotMatch(result, /<img>|class="proof"|class="csv-receipt"/)
  assert.doesNotMatch(feed(state, full, false, true, 'chat', false, 'other'), /export-receipt/)
  for (const entry of [
    { ...receipt, role: 'assistant', time: 1 }, { ...receipt, content: '{' },
    event({ path: 'other.txt', bytes }), event({ path, bytes: value.length }),
    event({ path, bytes: String(bytes) }), event({ path, bytes, proof }), event(null),
  ]) assert.doesNotMatch(render([...data, entry]), /class="export-receipt"/)
  for (const broken of [
    full.slice(1), full.with(0, act({ tool: 'sum_csv', path: 's.csv', column: 'id', filter: '' })),
    full.with(3, observation('error: denied')), full.with(5, observation('changed')),
    [...data, { role: 'user', content: 'New task', time: 2 }, receipt],
    [...data, { role: 'assistant', content: 'Verified.', time: 2 }, receipt],
  ]) assert.doesNotMatch(render(broken), /class="export-receipt"/)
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

test('structured CSV conditions preserve text, ordering and strict or inclusive comparisons', () => {
  assert.deepEqual(editableConditions(''), [])
  assert.deepEqual(editableConditions('active= AND units >= 2 AND units<8'), [
    { column: 'active', sign: '=', value: '' },
    { column: 'units', sign: '>=', value: '2' },
    { column: 'units', sign: '<', value: '8' },
  ])
  assert.deepEqual(editableConditions(' name = A > B = C ,total cost<=+45,地域>0'), [
    { column: 'name', sign: '=', value: 'A > B = C' },
    { column: 'total cost', sign: '<=', value: '+45' },
    { column: '地域', sign: '>', value: '0' },
  ])
  assert.deepEqual(editableConditions('tag=<img>'), [{ column: 'tag', sign: '=', value: '<img>' }])
  for (const freeform of ['active', 'paid AND qty>3', 'rate<limit=x', 'a=1,', '=x', 'a=1,b=val AND more'])
    assert.equal(editableConditions(freeform), undefined)
  assert.equal(editableConditions(Array(16).fill('n>=0').join(',')).length, 16)
  assert.equal(editableConditions(Array(17).fill('n>=0').join(',')), undefined)
})

test('CSV integer thresholds use the exact unsigned engine range', () => {
  for (const value of ['0', ' +17 ', '000', '000000000000000000000001', '9007199254740993', '18446744073709551615'])
    assert.equal(unsigned(value), true, value)
  for (const value of ['', '+', '++1', '-0', '1e2', '.5', '1.0', 'a', '2 3', '18446744073709551616', '2'.repeat(500)])
    assert.equal(unsigned(value), false, value)
})
