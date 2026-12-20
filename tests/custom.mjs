import { removeTool } from './integration/remove-tool.mjs'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'

// Allow for a cold theorem and verdict, then execution and transport.
export const proofTimeout = 300_000
const script = 'fn transform(input: &str) -> String { input.split_whitespace().count().to_string() }'
const example = 'two words'
const spec = { name: 'word_count', script, example, outputCheck: 'report', proof: '0'.repeat(64) }

export async function testToolRepair(root, drive) {
  const task = { id: 'tool-repair', input: '/tool Count words in a sentence' }
  const broken = '{"name":"bad_reply_without_closing_brace"'
  let calls = 0
  const result = await drive('chat', task, (m, i) => {
    calls++
    if (i === 0) return broken
    assert.doesNotMatch(JSON.stringify(m), /bad_reply_without_closing_brace/)
    if (i === 1) {
      assert.match(m.at(-1).content, /Count words in a sentence/)
      assert.match(m.at(-1).content, /complete JSON object/)
      return JSON.stringify({ ...spec, script: 'fn transform(input: &str) -> String { unknown() }' })
    }
    assert.match(m.at(-1).content, /rattle build/)
    return '```json\n' + JSON.stringify(spec) + '\n```'
  })
  assert.equal(calls, 3)
  const card = JSON.parse(result)
  assert.equal(card.sample, '2')
  assert.equal(card.measurement, 'words')
  assert.equal(card.outputCheck, 'input')
  assert.deepEqual((await root('messages', { id: task.id })).map(x => x.role), ['user', 'plan'])
  await root('decidePlan', { id: task.id, token: card.token, decision: 'cancel' })
  // The model receives the failed proof and repairs the body under the same contract.
  const check = `#[total]
fn empty(n: usize) -> bool
    ensures { result ≡ eqb n 0 }
{ n == 0 }
fn transform(input: &str) -> String { empty(input.len()).to_string() }`
  const proofTask = { id: 'tool-proof', input: '/tool Check if a string is empty' }
  const repaired = JSON.parse(await drive('chat', proofTask, (m, i) => {
    if (i) {
      assert.equal(i, 1)
      assert.match(m.at(-1).content, /Preserve every contract/)
      assert.match(m.at(-1).content, /error: `empty` has goals/)
    }
    return JSON.stringify({ name: 'is_empty', example, script: i ? check : check.replace('n == 0', 'n != 0') })
  }))
  assert.equal(repaired.script, check)
  assert.equal(repaired.outputCheck, 'input')
  assert.equal(repaired.sample, 'false')
  assert.match(repaired.proof, /^[a-f0-9]{64}$/)
  assert.deepEqual((await root('messages', { id: proofTask.id })).map(x => x.role), ['user', 'plan'])
  await root('decidePlan', { id: proofTask.id, token: repaired.token, decision: 'cancel' })
  console.log('PASS  Hex repairs a failed Rattle proof before previewing a tool')
  // A provably constant operation can still mention the input. Hex must
  // check actual behavior, even if the model supplies its own evidence.
  const constant = check.replace('eqb n 0', 'eqb n n').replace('n == 0', 'n == n')
  const stuckId = 'tool-constant'
  let attempts = 0
  await assert.rejects(drive('chat', { ...proofTask, id: stuckId }, () => {
    attempts++
    return JSON.stringify({ ...spec, script: constant })
  }), /Hex could not confirm a different answer on a second input/)
  assert.equal(attempts, 1)
  assert.deepEqual((await root('messages', { id: stuckId })).map(row => row.role), ['user', 'error'])
  assert.deepEqual((await root('state')).custom, [])
  console.log('PASS  Hex refuses a constant tool even when the equation mentions the input')
  const noHelper = 'fn transform(input: &str) -> String { "always".to_string() }'
  await assert.rejects(drive('chat', { ...proofTask, id: 'tool-no-helper' }, (_, i) => {
    assert.equal(i, 0)
    return JSON.stringify({ ...spec, script: noHelper, outputCheck: 'input' })
  }), /Hex could not confirm a different answer on a second input/)
  assert.deepEqual((await root('state')).custom, [])
  const echo = 'fn transform(input: &str) -> String { input.to_string() }'
  const echoId = 'tool-echo'
  const echoed = JSON.parse(await drive('chat', { ...proofTask, id: echoId }, (_, i) => {
    assert.equal(i, 0)
    return JSON.stringify({ ...spec, script: echo })
  }))
  assert.equal(echoed.sample, example)
  assert.equal(echoed.outputCheck, 'input')
  await root('decidePlan', { id: echoId, token: echoed.token, decision: 'cancel' })
  console.log('PASS  entry-only tools also require variation and can skip an empty synthetic result')
  // The contract threshold is outside the basic short-input set. Use a
  // different argument name and two aliases to exercise the data flow.
  const lengthTask = { id: 'tool-thirteen', input: '/tool Check if text is thirteen bytes long' }
  const exact = check.replace('empty(', 'fits(').replace('eqb n 0', 'eqb n 13')
    .replace('n == 0', 'n == 13').replace('input: &str', 'text: &str')
    .replace('empty(input.len()).to_string()', 'let size = text.len(); let ok = fits(size); ok.to_string()')
  const proposal = { name: 'thirteen', example: 'small', script: exact }
  const active = JSON.parse(await drive('chat', lengthTask, (_, i) => {
    assert.equal(i, 0)
    return JSON.stringify(proposal)
  }))
  assert.equal(active.outputCheck, 'input')
  assert.equal(active.sample, 'false')
  assert.match(active.proof, /^[a-f0-9]{64}$/)
  assert.deepEqual((await root('state')).custom, [])
  const history = await root('messages', { id: lengthTask.id })
  assert.deepEqual(history.map(x => x.role), ['user', 'plan'])
  assert.deepEqual(JSON.parse(history[1].content), active)
  assert.doesNotMatch(history[1].content, /x{13}/)
  await root('decidePlan', { id: lengthTask.id, token: active.token, decision: 'save' })
  for (const n of [12, 13, 14]) {
    const input = '/use thirteen ' + 'q'.repeat(n)
    assert.equal(await root('chat', { id: lengthTask.id, input }), String(n === 13))
  }
  await removeTool(root, proposal.name)
  assert.deepEqual((await root('state')).custom, [])
  console.log('PASS  Hex probes a threshold automatically and preserves approval before tool use')
  // Each replacement is independently valid. A fresh verdict for the weaker
  // program would not establish the contract proposed on the first attempt.
  const failed = check.replace('n == 0', 'n != 0')
  const refused = /Repair changed the Rattle contract/
  for (const [label, replacement] of [
    ['removed', check.slice(check.indexOf('fn transform')).replace('empty(input.len())', 'false')],
    ['weakened', check.replace('result ≡ eqb n 0', 'result ≡ result')],
    ['bypassed', check.replace('empty(input.len())', 'false')],
  ]) {
    const id = 'tool-proof-' + label
    let turns = 0
    await assert.rejects(drive('chat', { ...proofTask, id }, (m, i) => {
      turns++
      if (i === 1) assert.match(m.at(-1).content, /has goals/)
      if (label === 'removed' && i === 1) return broken
      return JSON.stringify({ name: 'is_empty', example, script: i ? replacement : failed })
    }), refused)
    assert.equal(turns, label === 'removed' ? 3 : 2)
    assert.ok(!(await root('messages', { id })).some(x => x.role === 'plan'))
  }
  assert.deepEqual((await root('state')).custom, [])
  console.log('PASS  Hex rejects contract removal, weakening and call-site bypass across tool retries')
  calls = 0
  await assert.rejects(drive('chat', task, () => {
    calls++
    return JSON.stringify({ error: 'rattle build: external access unavailable' })
  }), /external access unavailable/)
  assert.equal(calls, 1)
  const steps = (await root('state')).config.steps
  await root('limits', { steps: '2' })
  calls = 0
  await assert.rejects(drive('chat', task, () => {
    calls++
    return JSON.stringify({ name: 'incomplete', example: 123 })
  }), /incomplete tool draft/)
  assert.equal(calls, 2)
  await root('limits', { steps })
  assert.deepEqual((await root('state')).custom, [])
  console.log('PASS  malformed tool draft, compiler retry, explicit refusal and shared step limit')
}

export async function testCustom(root, other, operator, drive) {
  const task = { id: 'tool-draft', input: 'Create a word counting tool' }
  const before = await root('state')
  const card = JSON.parse(await drive('chat', task, (m, i) => {
    if (!i) {
      assert.match(m[0].content, /create_tool/)
      return JSON.stringify({ tool: 'create_tool', input: task.input })
    }
    assert.match(m[0].content, /fn transform/)
    return JSON.stringify(spec)
  }))
  assert.equal(card.kind, 'tool')
  assert.match(card.proof, /^[a-f0-9]{64}$/)
  assert.notEqual(card.proof, spec.proof)
  assert.equal(card.example, example)
  assert.equal(card.sample, '2')
  assert.equal(card.measurement, 'words')
  const accept = { id: task.id, token: card.token, decision: 'save', script: 'forged', proof: spec.proof }
  const command = { id: 'tool-use', input: '/use word_count one two three' }
  const trial = { id: task.id, token: card.token, input: 'a b c\nd e', script: 'forged', proof: spec.proof }
  const history = await root('messages', { id: task.id })
  await assert.rejects(operator('tryTool', trial))
  await assert.rejects(other('tryTool', trial))
  await assert.rejects(root('tryTool', { ...trial, id: 'another-chat' }))
  await assert.rejects(root('tryTool', { ...trial, input: 'x'.repeat(16385) }), /16 KiB/)
  assert.equal(await root('tryTool', trial), '5')
  assert.deepEqual(await root('messages', { id: task.id }), history)
  assert.deepEqual((await root('state')).custom, [])
  await assert.rejects(root('chat', command))
  await assert.rejects(operator('decidePlan', accept))
  await assert.rejects(other('decidePlan', accept))
  const status = { id: task.id, input: 'What happened to the draft?' }
  await drive('chat', status, m => {
    assert.match(m.at(-2).content, /word_count.*Awaiting user confirmation/)
    assert.doesNotMatch(m.at(-2).content, /fn transform|two words/)
    return 'Waiting for review'
  })
  await root('decidePlan', accept)
  const stored = { id: spec.name, script, input: 'one two three', proof: spec.proof }
  assert.equal(await root('toolSource', stored), script)
  for (const op of ['toolSource', 'verifyTool', 'previewTool']) {
    await assert.rejects(operator(op, stored), /Insufficient/)
    await assert.rejects(other(op, stored))
  }
  await assert.rejects(root('previewTool', { ...stored, script: script + ' ' }), /Tool changed/)
  assert.deepEqual(await root('verifyTool', stored), { proof: card.proof, output: '' })
  assert.deepEqual(await root('previewTool', stored), { proof: card.proof, output: '3' })
  await assert.rejects(root('tryTool', trial), /closed or replaced/)
  await assert.rejects(root('decidePlan', accept))
  await drive('chat', status, m => {
    assert.match(m.at(-4).content, /word_count.*Rattle tool enabled/)
    assert.doesNotMatch(m.at(-4).content, /Awaiting user confirmation/)
    assert.equal(m.at(-2).content, 'Waiting for review')
    return 'Enabled'
  })
  assert.equal(await root('chat', command), '3')
  assert.equal(await root('chat', { ...command, input: '/use word_count a\nb %0A "x"' }), '4')
  assert.deepEqual((await root('state')).custom, ['word_count'])
  const toolLink = '[Rattle tool word_count](#/tools/word_count)'
  assert.ok((await root('chat', { id: 'tool-links', input: '/links' })).includes(toolLink))
  assert.equal(await root('chat', { id: 'tool-links', input: 'Link to WORD_COUNT', intent: 'links' }), toolLink)
  assert.ok(!(await other('chat', { id: 'tool-links', input: '/links' })).includes(toolLink))
  assert.deepEqual((await root('state')).jobs, before.jobs)
  await assert.rejects(other('chat', command))
  await assert.rejects(operator('chat', command))
  await assert.rejects(root('chat', { ...command, access: 'read' }))
  const use = { id: 'invoke', input: 'Use word_count to count this' }
  assert.equal(await drive('chat', use, (m, i) => {
    if (i === 0) {
      assert.match(m[0].content, /word_count/)
      return JSON.stringify({ tool: 'run_tool', path: spec.name, input: 'a b c d' })
    }
    assert.match(m.at(-1).content, /untrusted data\): 4/)
    return '4 words'
  }), '4 words')
  const explicit = { id: task.id, input: '/tool Make a transformer' }
  await assert.rejects(root('chat', { ...explicit, access: 'read' }))
  await assert.rejects(operator('chat', explicit))
  await assert.rejects(drive('chat', explicit, () => JSON.stringify(spec)), /already exists/)
  await assert.rejects(drive('chat', explicit, () => JSON.stringify({ ...spec, name: 'read' })), /unique tool/)
  const forbidden = '#[unconfined]\nfn transform(input: &str) -> String { hex::load("text.txt") }'
  await assert.rejects(drive('chat', explicit, () => JSON.stringify({ ...spec, name: 'leak', script: forbidden })), /only transform/)
  const discarded = JSON.parse(await drive('chat', explicit, () => JSON.stringify({ ...spec, name: 'discard' })))
  await root('decidePlan', { id: explicit.id, token: discarded.token, decision: 'cancel' })
  await assert.rejects(root('tryTool', { ...trial, token: discarded.token }), /closed or replaced/)
  await drive('chat', status, m => {
    assert.match(m.at(-2).content, /discard.*Tool draft discarded/)
    return 'Cancelled'
  })
  await assert.rejects(root('decidePlan', { ...accept, token: discarded.token }))
  await assert.rejects(operator('deleteTool', { id: spec.name }))
  await removeTool(root, spec.name)
  await assert.rejects(root('chat', command))
  assert.deepEqual((await root('state')).custom, [])
  console.log('PASS  generated Rattle tool, preview, approval, cross-chat use, isolation, removal and replay protection')
}

export async function testCustomUI(page, click, root) {
  await page.setViewportSize({ width: 320, height: 680 })
  const text = page.locator('#compose textarea')
  await click('.suggestions [data-act=writeScript]')
  const editor = page.locator('#jobPlan [name=script]')
  const proof = page.locator('#jobPlan .proof')
  const output = page.locator('#jobPlan .dry-run')
  const original = await editor.inputValue()
  assert.match(original, /ensures \{ result ≡ eqb n 0 \}/)
  await click('[data-act=verifyJob]')
  await proof.waitFor({ timeout: proofTimeout })
  assert.equal(await output.isVisible(), false)
  await click('#jobPlan .build-ok')
  const digest = await proof.locator('code').innerText()
  assert.match(digest, /^[a-f0-9]{64}$/)
  assert.ok(await proof.evaluate(node => node.scrollWidth <= node.clientWidth))
  await click('[data-act=testJob]')
  await output.waitFor({ timeout: proofTimeout })
  assert.equal(await output.innerText(), 'true')
  assert.equal(await proof.locator('code').textContent(), digest)
  await editor.fill('#[total]\nfn deny() -> bool ensures { result ≡ false } { true }\nfn run() { println!("no"); }')
  assert.equal(await proof.count(), 0)
  assert.equal(await output.isVisible(), false)
  await click('[data-act=verifyJob]')
  const failure = page.locator('#jobPlan .hex-error')
  await page.locator('#jobPlan .hex-error:not(:empty)').waitFor({ timeout: proofTimeout })
  await click('#jobPlan .proof-failure summary')
  assert.match(await failure.innerText(), /rattle build: theorem/)
  assert.equal(await proof.count(), 0)
  assert.equal(await output.isVisible(), false)
  assert.equal(await page.locator('[data-act=toggleExample]').count(), 0)
  await editor.fill(original)
  await click('[data-act=toggleExample]')
  assert.match(await editor.inputValue(), /n == 7/)
  await click('[data-act=verifyJob]')
  await failure.locator('.proof-failure').waitFor({ timeout: proofTimeout })
  assert.equal(await failure.locator('code').textContent(), 'empty')
  assert.match(await failure.innerText(), /Contract not proved/)
  const brokenSource = await editor.inputValue()
  const beforeComparison = await failure.textContent()
  await click('[data-act=compareFixes]')
  const comparison = page.locator('#repairChanges')
  await comparison.locator('.blocked').waitFor()
  assert.match(await comparison.locator('.eligible').innerText(), /Eligible for Rattle verification/)
  assert.match(await comparison.locator('.blocked').innerText(), /Blocked by Ratchet/)
  assert.equal(await comparison.locator('.blocked ins').textContent(), '+ ensures { result ≡ result }')
  assert.equal(await editor.inputValue(), brokenSource)
  assert.equal(await failure.textContent(), beforeComparison)
  assert.ok(await comparison.evaluate(node => node.scrollWidth <= node.clientWidth))
  assert.equal(await proof.count(), 0)
  assert.equal(await output.isVisible(), false)
  assert.ok(await failure.evaluate(node => node.scrollWidth <= node.clientWidth))
  await click('[data-act=toggleExample]')
  assert.equal(await editor.inputValue(), original)
  assert.equal(await failure.textContent(), '')
  await click('[data-act=verifyJob]')
  await proof.waitFor({ timeout: proofTimeout })
  await click('[data-act=scheduleCode]')
  await page.waitForSelector('#nextDates')
  assert.equal(await editor.inputValue(), original)
  assert.equal(await proof.locator('code').textContent(), digest)
  assert.equal(await output.isVisible(), false)
  await page.keyboard.press('Escape')
  console.log('PASS  proof without execution, preview, edit invalidation, proof failure and transfer to a schedule on mobile')
  await click('[data-act=quickCommands]')
  await click('[data-act=insert][data-id="tool"]')
  assert.equal(await text.inputValue(), '/tool ')
  await text.fill('/tool Count words')
  await text.press('Enter')
  let req
  for (let i = 0; i < 70 && !req; i++) {
    await delay(150)
    req = await root('request')
  }
  assert.ok(req)
  await root('answer', { id: req.id, input: JSON.stringify(spec) })
  await page.waitForSelector('#toolPlan .build-ok', { timeout: proofTimeout })
  assert.match(await page.innerText('#toolPlan'), /→ 2/)
  assert.match(await page.innerText('#toolPlan .tool-example'), /Whitespace-separated words/)
  assert.match(await page.innerText('#toolPlan .output-check'), /another input/)
  await click('#toolPlan .build-ok')
  assert.match(await page.innerText('#toolPlan .proof-info code'), /^[a-f0-9]{64}$/)
  await click('#toolPlan .tool-code summary')
  await click('#toolPlan .tool-test summary')
  const sample = page.locator('#toolPlan textarea')
  assert.equal(await sample.inputValue(), example)
  await sample.fill('my own\nexample')
  await click('#toolPlan [data-act=replayTool]')
  const confirmation = page.locator('#toolPlan .tool-example [role=status]')
  await confirmation.waitFor({ state: 'visible', timeout: proofTimeout })
  assert.equal(await confirmation.innerText(), 'Example matched')
  assert.equal(await sample.inputValue(), 'my own\nexample')
  assert.deepEqual((await root('state')).custom, [])
  await click('#toolPlan [data-act=tryTool]')
  const preview = page.locator('#toolPlan .dry-run')
  await preview.waitFor({ state: 'visible', timeout: proofTimeout })
  assert.equal(await preview.innerText(), '3')
  assert.deepEqual((await root('state')).custom, [])
  await sample.fill('new input')
  assert.equal(await preview.isVisible(), false)
  assert.ok(await page.evaluate(() =>
    document.documentElement.scrollWidth <= innerWidth &&
    document.querySelector('#toolPlan').getBoundingClientRect().right <= innerWidth,
  ))
  await click('#toolPlan .primary')
  await page.waitForSelector('#toolPlan', { state: 'hidden', timeout: proofTimeout })
  await click('[data-act=quickCommands]')
  await click('[data-act=insert][data-id="use word_count"]')
  assert.equal(await text.inputValue(), '/use word_count ')
  await text.fill('/use word_count foo bar baz')
  await text.press('Enter')
  await page.waitForFunction(
    () => [...document.querySelectorAll('.msg .pre')].at(-1)?.innerText.trim() === '3',
    undefined, { timeout: proofTimeout },
  )
  // A poll can show the answer before the chat request releases the navigation lock.
  await page.waitForSelector('#compose .send[type=submit]', { timeout: proofTimeout })
  await page.goto(new URL('/#/tools', page.url()).href)
  await click('[data-act=inspectTool]')
  assert.equal(await page.inputValue('#codeSource'), script)
  assert.equal(await page.locator('#codeSource').isEditable(), false)
  assert.equal(await page.locator('[data-act=scheduleCode]').count(), 0)
  await click('[data-act=verifyJob]')
  await page.waitForSelector('#jobSummary .build-ok', { timeout: proofTimeout })
  assert.match(await page.innerText('#jobSummary'), /Not executed/)
  await page.fill('#jobPlan [name=input]', 'one two three')
  assert.equal(await page.locator('#jobSummary .build-ok').count(), 0)
  await click('[data-act=testJob]')
  await page.waitForSelector('#jobPlan .dry-run:visible', { timeout: proofTimeout })
  assert.equal(await page.innerText('#jobPlan .dry-run'), '3')
  const installedDigest = await page.locator('#jobSummary code').textContent()
  await click('[data-act=captureToolCase]')
  const cases = page.locator('.tool-case')
  assert.equal(await cases.first().locator('.given').inputValue(), 'one two three')
  assert.equal(await cases.first().locator('.expected').inputValue(), '3')
  assert.equal(await page.locator('#jobSummary .proof').count(), 0)
  assert.equal(await page.innerText('.case-total'), '')
  await click('[data-act=addToolCase]')
  await cases.last().locator('.given').fill('one two')
  await cases.last().locator('.expected').fill('2')
  await click('[data-act=addToolCase]')
  await cases.last().locator('.given').fill('one two three four')
  await cases.last().locator('.expected').fill('3')
  await click('[data-act=runToolCases]')
  await page.waitForSelector('.case-total:not(:empty)', { timeout: proofTimeout })
  assert.equal(await page.innerText('.case-total'), 'Passed · 2 / 3')
  assert.equal(await cases.last().locator('.mismatch code').textContent(), '"4"')
  assert.equal(await page.locator('#jobSummary code').textContent(), installedDigest)
  assert.ok(await page.locator('#modal').evaluate(d => d.scrollWidth <= d.clientWidth))
  console.log('PASS  installed Rattle transform captures a sample and checks three cases with one executable')
  await page.keyboard.press('Escape')
  page.once('dialog', dialog => dialog.accept())
  await click('[data-act=deleteTool]')
  await page.waitForSelector('[data-act=deleteTool]', { state: 'hidden' })
  assert.deepEqual((await root('state')).custom, [])
  console.log('PASS  mobile Rattle tool approval, invocation and removal at 320px')

  await page.setViewportSize({ width: 1280, height: 800 })
  await click('#rail [data-act=new]')
  await text.fill('Show me a Rattle script for checking zero')
  await text.press('Enter')
  req = undefined
  for (let i = 0; i < 70 && !req; i++) {
    await delay(150)
    req = await root('request')
  }
  assert.ok(req)
  await root('answer', { id: req.id, input: 'Example\n```rattle\n' + original + '\n```' })
  await page.waitForSelector('.check-snippet')
  await page.waitForSelector('#compose .send[type=submit]')
  await text.fill('Unsaved follow-up')
  await click('.check-snippet')
  assert.equal(await editor.inputValue(), original + '\n')
  assert.equal(await proof.count(), 0)
  await click('[data-act=verifyJob]')
  await proof.waitFor({ timeout: proofTimeout })
  assert.match(await proof.locator('code').textContent(), /^[a-f0-9]{64}$/)
  assert.equal(await output.isVisible(), false)
  await page.keyboard.press('Escape')
  assert.equal(await text.inputValue(), 'Unsaved follow-up')
  console.log('PASS  inspect a chat snippet with the real verifier and preserve unsent text')
}
