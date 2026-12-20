import test from 'node:test'
import assert from 'node:assert/strict'
import { editableConditions, unsigned } from '../../web/filters.js'
import { editPreview, preview, reviewable, settingPreview } from '../../web/chat/markdown.js'
import { feed } from '../../web/chat/feed.js'
import { csvAction, csvSkill, csvReadback, exportRecord } from '../../web/chat/exports.js'
import { state, render, proof } from './fixture.mjs'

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

test('incomplete or multiline source queries cannot produce export evidence or reusable actions', () => {
  const action = fields => ({ role: 'action', content: JSON.stringify(fields) })
  const observation = content => ({ role: 'observation', content })
  const query = { tool: 'select_csv', path: 'input.csv', column: 'unit', filter: '' }
  const trace = [
    action(query), observation('A'),
    action({ tool: 'write', path: 'out.txt', input: 'A' }), observation('saved 1 bytes to workspace/out.txt'),
    action({ tool: 'read', path: 'out.txt' }), observation('A'),
    { role: 'export_receipt', content: JSON.stringify({ path: 'out.txt', bytes: 1 }) },
  ]
  assert.equal(exportRecord(trace, 6, 'default').command, '/select_csv input.csv unit')
  for (const change of [{ path: '' }, { column: '  ' }, { path: '\u0000' }, { filter: 'type=book\u2028next' }]) {
    const broken = trace.with(0, action({ ...query, ...change }))
    assert.equal(csvAction(broken[0]), undefined)
    assert.equal(csvReadback(broken, 0), undefined)
    assert.equal(exportRecord(broken, 6, 'default'), undefined)
    assert.doesNotMatch(render(broken), /class="export-receipt"|data-act="receiptSkill"/)
  }
})
