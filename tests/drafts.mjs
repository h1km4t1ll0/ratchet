// Exercise both generators through the real relay, engine and Rattle runner.
import assert from 'node:assert/strict'

export async function testIncompleteDrafts(root, drive, schedule) {
  await testPrivateReport(root, drive)
  const transform = `#[total]
fn empty(n: usize) -> bool
    ensures { result ≡ eqb n 0 }
{ n == 0 }
fn transform(input: &str) -> String { empty(input.len()).to_string() }`
  for (const kind of ['tool', 'schedule']) {
    const tool = kind === 'tool'
    const request = tool
      ? { input: '/tool Check if a string is empty' }
      : { intent: 'schedule', input: 'Check the condition at nine', offset: '0' }
    const source = tool ? transform : schedule
    const broken = tool ? source.replace('n == 0', 'n != 0') : source.replace('{ false }', '{ true }')
    const weaker = source.replace(/ensures \{[^}]+\}/, 'ensures { result ≡ result }')
    const fields = tool ? { name: 'is_empty', example: 'two words' } : { title: 'Check', cron: '0 9 * * *' }
    const draft = (script, changes = {}) => JSON.stringify({ ...fields, ...changes, script })
    // No earlier draft exists to compare against. A self-justifying
    // declaration must fail before any preview, even in a broken envelope.
    const emptyClause = expression => source.replace(/ensures \{[^}]+\}/, 'ensures { ' + expression + ' }')
    const unsafe = /Hex blocked a generated helper/
    for (const [label, invalid] of [
      ['reflexive', draft(weaker)],
      ['incomplete', draft(weaker).slice(0, -1)],
      ['metadata', JSON.stringify({ script: weaker })],
      ['grouped', draft(emptyClause('result ≡ ((result))'))],
      ['whitespace', draft(emptyClause('result\n  ≡\t result'))],
      ['constant', draft(emptyClause('true ≡ true'))],
      ['escape', draft(emptyClause('result ≡ (false) || (true)'))],
      ['dependency', draft(emptyClause('result ≡ (result || true)'))],
      ['missing', draft(source.replace(/ensures \{[^}]+\}/, ''))],
      ['precondition', draft(source.replace('ensures', 'requires { false } ensures'))],
      ['extra', draft(source + '\n#[total] fn other() -> bool ensures { result ≡ result } { true }')],
    ]) {
      const id = kind + '-first-' + label
      let turns = 0
      await assert.rejects(drive('chat', { ...request, id }, () => {
        turns++
        return invalid
      }), unsafe)
      assert.equal(turns, 1, id)
      assert.ok(!(await root('messages', { id })).some(row => row.role === 'plan'), id)
    }
    console.log('PASS  ' + kind + ' rejects eleven unsafe first drafts before preview without asking the user')
    // A real equation and a correct implementation are insufficient if the
    // entry point can ignore them. No preview, retry or approval is allowed.
    const head = source.slice(0, source.indexOf(tool ? 'fn transform' : 'fn run'))
    const adapter = body => head + (tool ? 'fn transform(input: &str) -> String' : 'fn run()') + ' { ' + body + ' }'
    const call = tool ? 'empty(input.len())' : 'deny()'
    const unrelated = tool ? 'true.to_string()' : 'hex::post("ok");'
    const send = tool ? 'x.to_string()' : 'println!("{}", x);'
    const ignored = adapter(unrelated)
    for (const [label, invalid] of [
      ['literal', draft(ignored, { proof: 'a'.repeat(64), outputCheck: tool ? 'input' : 'report' })],
      ['incomplete', draft(ignored).slice(0, -1)],
      ['discard', draft(adapter('let _ = ' + call + '; ' + unrelated))],
      ['unused', draft(adapter('let x = ' + call + '; ' + unrelated))],
      ['shadow', draft(adapter('let x = ' + call + '; let x = true; ' + send))],
      ['mask', draft(adapter('let x = ' + call + ' || true; ' + send))],
      ['string', draft(adapter(tool ? '"empty(input.len())".to_string()' : 'hex::post("deny()");'))],
      ['extra', draft(source + '\n#[total] fn unused() -> bool ensures { result ≡ true } { true }')],
      ['identical', draft(adapter('if ' + call + (tool
        ? ' { "yes".to_string() } else { " yes ".to_string() }'
        : ' { hex::post("ok"); } else { hex::post("ok"); }')))],
      ['bypass', draft(adapter(tool ? 'empty(0).to_string()' : 'println!("{}", deny()); hex::post("ok");'))],
      ['early', draft(adapter('return; ' + (tool ? call + '.to_string()' : 'println!("{}", deny());')))],
    ]) {
      const id = kind + '-detached-' + label
      let turns = 0
      await assert.rejects(drive('chat', { ...request, id }, () => {
        turns++
        return invalid
      }), /Hex could not link the declared helper to the output/, id)
      assert.equal(turns, 1, id)
      assert.deepEqual((await root('messages', { id })).map(row => row.role), ['user', 'error'], id)
    }
    console.log('PASS  ' + kind + ' rejects disconnected first drafts, hidden calls and identical branches')
    const changed = /Repair changed the Rattle contract/
    const ambiguous = /Rattle source is incomplete or ambiguous/
    const missing = JSON.stringify({ script: broken, example: 42, title: 42, ignored: 'untrusted-metadata' })
    // A fresh verdict for the same source says nothing about a substituted
    // input or a different schedule. Exercise both direct and interrupted repairs.
    const drift = tool ? /Repair changed the tool name or example/ : /Repair changed the task title or schedule/
    const replacements = tool ? [{ name: 'other' }, { example: '' }] : [{ title: 'Other' }, { cron: '* * * * *' }]
    for (const [interrupt, change] of replacements.entries()) {
      const id = kind + '-change-' + Object.keys(change)[0]
      let calls = 0
      await assert.rejects(drive('chat', { ...request, id }, (messages, i) => {
        calls++
        if (!i) return draft(broken)
        if (i === 1) {
          assert.match(messages.at(-1).content, /rattle build: theorem[\s\S]*has goals/)
          if (interrupt) return missing
        }
        assert.ok(messages.some(m => m.role === 'assistant' && m.content === draft(broken)))
        assert.doesNotMatch(JSON.stringify(messages), /untrusted-metadata/)
        return draft(source, change)
      }), drift)
      assert.equal(calls, 2 + interrupt, id)
      assert.ok(!(await root('messages', { id })).some(row => row.role === 'plan'), id)
    }
    if (!tool) {
      // A cron rejected before dispatch must still be correctable.
      const id = 'recover-invalid-cron'
      const plan = JSON.parse(await drive('chat', { ...request, id }, (messages, i) => {
        if (!i) return draft(source, { cron: '0 25 * * *' })
        assert.equal(i, 1)
        assert.match(messages.at(-1).content, /Correct invalid schedule fields/)
        return draft(source)
      }))
      assert.equal(plan.cron, fields.cron)
      assert.equal(plan.sample, 'ok')
      assert.match(plan.proof, /^[a-f0-9]{64}$/)
      await root('decidePlan', { id, token: plan.token, decision: 'cancel' })
    }
    console.log('PASS  ' + kind + ' repairs keep the first validated fields across incomplete replies')
    const truncated = draft(source).slice(0, -1)
    const cases = [
      ['missing-fields', missing, changed],
      ['missing-brace', truncated, changed],
      ['unclosed-fence', '```json\n' + draft(broken), changed],
      ['cut-source', draft(broken).slice(0, -6), ambiguous],
      ['duplicate', '{"script":"", ' + draft(source).slice(1), ambiguous],
      ['wrong-type', draft([broken]), ambiguous],
    ]
    for (const [label, first, error] of cases) {
      const id = kind + '-' + label
      let calls = 0
      await assert.rejects(drive('chat', { ...request, id }, (messages, i) => {
        calls++
        if (!i) return first
        assert.doesNotMatch(JSON.stringify(messages), /untrusted-metadata/)
        assert.match(messages.at(-1).content, /Preserve every contract/)
        return draft(weaker)
      }), error)
      assert.equal(calls, error === changed ? 2 : 1, id)
      assert.ok(!(await root('messages', { id })).some(row => row.role === 'plan'), id)
    }
    // The entry point is a caller even when it has its own postcondition.
    // A verdict on a rewritten caller alone would not keep that connection.
    const annotated = tool
      ? source.replace('String {', 'String ensures { true ≡ true } {')
      : source.replace('fn run() {', 'fn run() ensures { true ≡ true } {')
    const entry = tool ? 'transform' : 'run'
    for (const [style, before] of [
      ['plain', annotated],
      ['spaced', annotated.replace('fn ' + entry + '(', 'fn  ' + entry + '  (')],
    ]) {
      const id = kind + '-caller-' + style
      const after = tool ? before.replace('empty(input.len())', 'true') : before.replace('if deny()', 'if true')
      assert.notEqual(after, before)
      let attempts = 0
      await assert.rejects(drive('chat', { ...request, id }, (messages, i) => {
        attempts++
        if (!i) return JSON.stringify({ script: before })
        assert.match(messages.at(-1).content, /Keep run and transform unchanged/)
        return draft(after)
      }), changed)
      assert.equal(attempts, 2)
      assert.ok(!(await root('messages', { id })).some(row => row.role === 'plan'))
    }
    // Similar names are still editable helpers. Keep the exact annotated
    // caller while fixing the helper under its original nontrivial contract.
    const prefixed = tool
      ? annotated.replaceAll('empty(', 'transform_empty(')
      : annotated.replaceAll('deny()', 'run_check()')
    const incorrect = tool ? prefixed.replace('n == 0', 'n != 0') : prefixed.replace('{ false }', '{ true }')
    const pinnedId = kind + '-caller-repaired'
    const pinned = JSON.parse(await drive('chat', { ...request, id: pinnedId }, (messages, i) => {
      if (!i) return JSON.stringify({ script: incorrect })
      assert.equal(i, 1)
      assert.ok(messages.at(-1).content.includes(JSON.stringify(incorrect)))
      return draft(prefixed)
    }))
    assert.equal(pinned.script, prefixed)
    assert.equal(pinned.outputCheck, tool ? 'input' : 'report')
    assert.match(pinned.proof, /^[a-f0-9]{64}$/)
    assert.equal(pinned.sample, tool ? 'false' : 'ok')
    await root('decidePlan', { id: pinnedId, token: pinned.token, decision: 'cancel' })
    console.log('PASS  ' + kind + ' keeps annotated callers fixed while allowing verified helper repairs')
    const id = kind + '-recovered'
    let calls = 0
    const plan = JSON.parse(await drive('chat', { ...request, id }, (messages, i) => {
      calls++
      if (!i) return missing
      const hint = messages.at(-1).content
      if (i === 1) {
        assert.ok(hint.includes(JSON.stringify(broken)))
        assert.doesNotMatch(hint, /untrusted-metadata/)
        return draft(broken)
      }
      assert.match(hint, /rattle build: theorem[\s\S]*has goals/)
      return draft(source)
    }))
    assert.equal(calls, 3)
    assert.equal(plan.script, source)
    assert.equal(plan.sample, tool ? 'false' : 'ok')
    assert.match(plan.proof, /^[a-f0-9]{64}$/)
    await root('decidePlan', { id, token: plan.token, decision: 'cancel' })
    const state = await root('state')
    assert.deepEqual(state.custom, [])
    assert.deepEqual(state.jobs, [])
    console.log('PASS  ' + kind + ' drafts pin contracts before metadata, reject ambiguous source and repair under the original goal')
  }
}

// text.txt contains HELLO in the isolated integration workspace. The
// preview must identify the SDK operations without logging the report.
export async function testPrivateReport(root, drive) {
  const script = `#[total]
fn five(n: usize) -> bool
    ensures { result ≡ eqb n 5 }
{ n == 5 }
fn run() {
    let text = hex::load("text.txt");
    if five(text.len()) { hex::post("exact"); } else { hex::post("different"); }
}`
  const id = 'private-report'
  const request = { id, input: 'Check the file length at nine', offset: '0', intent: 'schedule' }
  const plan = JSON.parse(await drive('chat', request, (_, i) => {
    assert.equal(i, 0)
    return JSON.stringify({ title: 'Length', cron: '0 9 * * *', script, sample: 'untrusted' })
  }))
  assert.match(plan.proof, /^[a-f0-9]{64}$/)
  assert.equal(plan.outputCheck, 'report')
  assert.equal(plan.checked, 'load,post')
  assert.equal(plan.sample, '')
  const history = await root('messages', { id })
  assert.deepEqual(history.map(row => row.role), ['user', 'plan'])
  assert.deepEqual(JSON.parse(history[1].content), plan)
  assert.doesNotMatch(history[1].content, /HELLO|untrusted/)
  assert.equal(await root('testScript', { script }), 'exact')
  assert.deepEqual(await root('messages', { id }), history)
  await root('decidePlan', { id, token: plan.token, decision: 'cancel' })
  assert.deepEqual((await root('state')).jobs, [])
  console.log('PASS  report checks retain the SDK trace without leaking the file or preview output')
}
