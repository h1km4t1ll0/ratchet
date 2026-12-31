import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { markdown } from '../../web/chat/markdown.js'
import { proofBadge, proofError, alternateExample, exampleGuide, repairExamples, repairComparison } from '../../web/hex/proof.js'
import { correctionHistory, reviewResult, workflow } from '../../web/hex/plans.js'
import { packingBreakdown, pendingExample, matchesPendingSource, recoveryDetails } from '../../web/hex/preview.js'
import { proof, render, tool, plan } from './fixture.mjs'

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
    blank: 'Blank lines (including whitespace)', nonblank: 'Lines with non-whitespace characters',
  })) {
    const html = card({ measurement })
    assert.ok(html.includes('Actual output · ' + unit))
    assert.ok(html.includes('Count checked on empty and multilingual text.'))
  }
  for (const changes of [{ proof: 'bad' }, { sample: '03' }, { sample: '2 ' }, { outputCheck: 'report' },
    { measurement: 'nonblank ' }, { measurement: 'constructor' }, { measurement: '<img>' }, { measurement: ['words'] }])
    assert.doesNotMatch(card(changes), /count-check|Actual output ·|<img>/)
  const closed = { role: 'error', content: 'Rejected', decision: count.token }
  assert.doesNotMatch(render([plan(count), closed]), /count-check|id="toolPlan"|class="proof"/)
  assert.equal(pendingExample([plan(count), closed], count.token), undefined)
})

test('a recovery score requires two executable identities and repeated gains under one known operation', () => {
  const recovery = { prior: '1'.repeat(64), cases: 6, before: 3, after: 6 }
  const checked = { ...tool, proof, recovery, textRule: 'upper', outputCheck: 'input' }
  const card = changes => render([plan({ ...checked, ...changes })])
  assert.match(card({}), /Uppercase.*Before 3\/6.*Suggestion 6\/6/s)
  assert.match(card({ textRule: undefined, measurement: 'words', sample: '1' }), /Suggestion 6\/6/)
  for (const change of [{ before: 5 }, { before: '3' }, { before: -1 }, { cases: 12 }, { after: 5 },
    { prior: proof }, { prior: 'wrong' }]) {
    assert.doesNotMatch(card({ recovery: { ...recovery, ...change } }), /Suggestion 6\/6|class="recovery"/)
    assert.match(card({ recovery: { ...recovery, ...change } }), /data-rejected="true".*class="primary" disabled/s)
  }
  for (const change of [{ proof: 'bad' }, { outputCheck: 'report' }, { measurement: 'words' },
    { textRule: 'constructor' }, { textRule: '<svg>' }, { textRule: ['upper'] }])
    assert.doesNotMatch(card(change), /class="recovery"|<svg>/)
  assert.doesNotMatch(render([plan(checked), { decision: checked.token }]), /class="recovery"/)
})

const prior = '1'.repeat(64)
const recovery = { prior, cases: 6, before: 4, after: 6 }
const evidence = { suite: 'transform-v1', prior, proof, operation: 'upper', before: '111100', after: '111111' }
const correction = { ...tool, proof, recovery, textRule: 'upper', outputCheck: 'input', recoveryEvidence: evidence }

test('a correction compares both versions in suite order, with actions only on the current draft', () => {
  const view = recoveryDetails(correction)
  assert.match(view, /Uppercase.*Before 4\/6.*Suggestion 6\/6.*Correction evidence/s)
  assert.match(view, /Each version ran twice per example. These results cover only the six examples shown./)
  assert.ok(view.includes(prior) && view.includes(proof))
  assert.doesNotMatch(view, /data-act=|role="status"|build-ok|<script>|textarea|enable it/)
  const rows = [...view.matchAll(/<th scope="row">([^<]+)<\/th><td[^>]*>([^<]+)<\/td><td[^>]*>([^<]+)<\/td>/g)]
  assert.deepEqual(rows.map(row => row.slice(1)), [
    ['Short text', 'Passed', 'Passed'],
    ['Spaces and tabs', 'Passed', 'Passed'],
    ['Mixed line endings', 'Passed', 'Passed'],
    ['Multilingual text', 'Passed', 'Passed'],
    ['Long text with spaces', 'Did not match', 'Passed'],
    ['Long text with emoji', 'Did not match', 'Passed'],
  ])
  const message = plan(correction)
  const html = render([message])
  assert.match(html, /build-preview.*class="recovery".*<table aria-label="Correction evidence">.*Hex checks the correction again when you enable it./s)
  assert.ok(html.includes('data-act="recheckTool" data-id="' + proof + '"'))
  assert.match(html, /Recheck correction<\/span><\/button>\s*<span class="correction-result" role="status"><\/span>/)
  assert.doesNotMatch(html, /data-rejected|class="primary" disabled/)
  for (const hidden of [render([message], false), render([message, { decision: tool.token }]), render([message, plan(tool)])])
    assert.doesNotMatch(hidden, /recheckTool|Correction evidence|class="recovery"/)
  const legacy = { ...tool, proof, recovery, textRule: 'upper', outputCheck: 'input' }
  assert.equal(recoveryDetails(legacy), '')
  assert.equal(recoveryDetails({ ...tool, proof }), '')
  const old = render([plan(legacy)])
  assert.match(old, /Before 4\/6.*Suggestion 6\/6/)
  assert.doesNotMatch(old, /Correction evidence|recheckTool|data-rejected/)
})

test('corrections support all nine reviewed operations and noncontiguous failures', () => {
  const units = ['bytes', 'scalars', 'words', 'lines', 'blank', 'nonblank']
  for (const operation of [...units, 'upper', 'trim', 'spaces']) {
    const field = units.includes(operation) ? { measurement: operation, textRule: undefined, sample: '0' } : { textRule: operation }
    const reviewed = { ...correction, ...field, recoveryEvidence: { ...evidence, operation, before: '010111' } }
    const detail = recoveryDetails(reviewed)
    assert.match(detail, /Short text.*Did not match.*Spaces and tabs.*Passed.*Mixed line endings.*Did not match/s)
    assert.match(render([plan(reviewed)]), /data-act="recheckTool"/)
  }
  assert.match(recoveryDetails({ ...correction, recovery: { ...recovery, before: 0 },
    recoveryEvidence: { ...evidence, before: '000000' } }), /Before 0\/6/)
})

test('Evolution reads only complete proposal evidence from the selected chat window', () => {
  const state = { sessions: [{ id: 'notes', title: '<img>' }] }
  const start = workflow(state, 'evolve')
  assert.match(start, /Tool corrections.*value="notes">&lt;img&gt;/s)
  assert.doesNotMatch(start, /<img>|data-act="open"/)
  const ordinary = { role: 'assistant', content: JSON.stringify(correction) }
  const first = plan({ ...correction, title: 'first', token: 'one' })
  const latest = plan({ ...correction, title: 'latest', token: 'two' })
  const closed = { role: 'assistant', decision: 'one', content: 'Saved' }
  const history = rows => correctionHistory(rows, 'notes')
  const result = history([first, closed, latest, ordinary])
  assert.match(result, /latest.*Pending review.*first.*Closed.*data-act="open" data-id="notes"/s)
  assert.doesNotMatch(result, /recheckTool|decidePlan|tryTool|Verified by Rattle|textarea|<script>/)
  assert.doesNotMatch(history([first, closed]), /Pending review/)
  assert.doesNotMatch(history([first, plan(tool)]), /Pending review/)
  for (const invalid of [[ordinary], [plan(null)], [{ role: 'plan', content: '{' }],
    [plan({ ...correction, recoveryEvidence: undefined })], [first, ...Array(256).fill(ordinary)]])
    assert.match(history(invalid), /No correction evidence in these messages/)
  assert.match(history([first, ...Array(255).fill(ordinary)]), /Pending review/)
})

test('a broken correction cannot fall back to a legacy score, replay or approval', () => {
  const changes = [
    { suite: 'other' }, { suite: ['transform-v1'] }, { prior: proof }, { proof: prior }, { operation: 'trim' },
    { operation: ['upper'] }, { before: ['111100'] }, { before: 111100 }, { before: '11110' }, { before: '101111' },
    { before: '10111x' }, { before: '1111000' }, { before: '111100\n' }, { after: 111111 }, { after: '110111' },
    { after: ['111111'] }, { after: '111111\n' }, { extra: '<img>' },
  ].map(change => ({ recoveryEvidence: { ...evidence, ...change } }))
  for (const change of [...changes, { recoveryEvidence: null }, { recoveryEvidence: false }, { recoveryEvidence: [] },
    { recovery: null }, { recovery: { ...recovery, after: 5 } }, { recovery: { ...recovery, before: '4' } },
    { recovery: { ...recovery, cases: 7 } }, { recovery: { ...recovery, before: 5 }, recoveryEvidence: { ...evidence, before: '111110' } },
    { proof: prior, recoveryEvidence: { ...evidence, proof: prior } },
    { proof: '<img>', recoveryEvidence: { ...evidence, proof: '<img>' } },
    { recovery: { ...recovery, prior: 'bad' }, recoveryEvidence: { ...evidence, prior: 'bad' } },
    { textRule: 'constructor', recoveryEvidence: { ...evidence, operation: 'constructor' } },
    { textRule: undefined, measurement: 'words', recoveryEvidence: { ...evidence, operation: 'words' } },
    { measurement: 'words' }, { outputCheck: 'report' }, { local: true }, { packing: {} }, { token: ' ' },
    { title: '' }, { sample: ' ' }, { example: null }, { script: '' },
    { example: '🧪'.repeat(257) }, { sample: '🧪'.repeat(1025) }]) {
    const draft = { ...correction, ...change }
    assert.equal(recoveryDetails(draft), '')
    assert.equal(recoveryDetails(draft, true), '')
    const message = plan(draft)
    const html = render([message])
    assert.equal(pendingExample([message], draft.token), undefined)
    assert.match(html, /data-rejected="true".*data-act="cancelTool".*class="primary" disabled/s)
    assert.doesNotMatch(html, /recheckTool|build-preview|build-ok|replayTool|tryTool|Suggestion 6\/6|<img>/)
  }
  assert.equal(recoveryDetails({ ...correction, kind: 'schedule' }), '')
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
  const fixture = name => readFileSync(new URL(`../../examples/repair/${name}.rt`, import.meta.url), 'utf8')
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

test('file counts need a complete matching read, receipt and answer', () => {
  const result = { path: '検査/Shift-1.log', unit: 'nonblank', count: 3, bytes: 80 }
  const action = { tool: 'read', path: result.path }
  const view = (record = result, read = action, observation = '3', reply = '3') => render([
    { role: 'user', content: 'Count lines' },
    { role: 'action', content: JSON.stringify(read) },
    { role: 'observation', content: observation },
    { role: 'count_receipt', content: JSON.stringify(record) },
    { role: 'assistant', content: reply },
  ])
  const label = /class="file-count"/
  assert.match(view(), label)
  assert.match(view(), /Lines with non-whitespace characters · 3/)
  assert.match(view(), /検査\/Shift-1.log/)
  assert.doesNotMatch(view(), /class="proof"/)
  for (const changes of [{ unit: ['nonblank'] }, { unit: 'bytes' }, { unit: 'other' },
    { count: 4 }, { count: '3' }, { bytes: 2 }, { bytes: 3.1 }, { bytes: 65537 }, { path: 'other.txt' }, { extra: 'x' }])
    assert.doesNotMatch(view({ ...result, ...changes }), label)
  for (const path of ['.hidden', '../a.txt', '/root.log', 'a\nb.txt', '<svg>', 'x'.repeat(513)])
    assert.doesNotMatch(view({ ...result, path }, { ...action, path }), /class="file-count"|<svg>/)
  assert.doesNotMatch(view(result, { ...action, tool: 'write' }), label)
  assert.doesNotMatch(view(result, action, JSON.stringify(result)), label)
  assert.doesNotMatch(view(result, action, '3', '03'), label)
  assert.doesNotMatch(render([{ role: 'action', content: JSON.stringify(action) },
    { role: 'observation', content: JSON.stringify(result) }, { role: 'assistant', content: '3' }]), label)
})

test('packing receipts explain only consistent, minimal whole counts', () => {
  const data = { capacity: 17, items: 52 }
  const exact = packingBreakdown(data, '4', '052')
  assert.match(exact, /Minimum packs · 4/)
  assert.match(exact, /3 × 17 = 51/)
  assert.match(exact, /4 × 17 = 68/)
  assert.doesNotMatch(packingBreakdown({ capacity: 1, items: 0 }, '0'), /One fewer pack/)
  assert.match(packingBreakdown({ capacity: 4294967294, items: 4294967295 }, '2'), /8589934588/)
  for (const result of ['3', '5', '0004', '4.0', '4294967295', '<img>']) {
    assert.equal(packingBreakdown(data, result), '')
  }
  assert.equal(packingBreakdown(data, '4', '53'), '')
  for (const capacity of [NaN, 0, '17', 17.5, 4294967296]) {
    assert.equal(packingBreakdown({ ...data, capacity }, '4'), '')
  }
  const local = { ...tool, proof, local: true, outputCheck: 'input', title: 'packs_of_17', sample: '4', example: '52' }
  assert.doesNotMatch(render([plan(local)]), /Minimum packs/)
  assert.match(render([plan({ ...local, packing: data })]), /Minimum packs/)
  for (const invalid of [{ proof: 'bad' }, { local: false }, { outputCheck: undefined }]) {
    assert.doesNotMatch(render([plan({ ...local, packing: data, ...invalid })]), /Minimum packs/)
  }
})
