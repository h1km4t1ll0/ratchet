// Exercise the shipped application with deterministic responses, including offline CI.
// The separate integration suite runs the actual Rattle engine and isolated runner.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { testComposer } from './composer.mjs'

const base = 'http://127.0.0.1:7341'
const proof = 'abcdef01'.repeat(8)
const account = { username: 'admin', password: 'test-password' }
const admin = { username: account.username, tenant: 'default', role: 'admin', authenticated: false }
const state = {
  database: 'postgresql', files: ['inventory.csv', 'readme.txt'], skills: ['sample', ...Array.from({ length: 48 }, (_, i) => 'review_' + (i + 1))], jobs: [], history: [], custom: ['word_count'],
  config: { provider: 'mlx', model: 'local', tools: 'read,list,skill,recall', steps: '12' },
  memory: '', memoryRevision: '0', policy: '', previous: false, sessions: [],
}
const draft = { token: 'task-1', title: 'Check email', prompt: 'A reminder', cron: '0 9 * * 1-5',
  offset: '0', checked: 'post', proof, sample: 'Email', script: 'fn run() { hex::post("Email"); }' }
const refusal = {
  count: 'Hex blocked a count that does not match the selected unit.',
  constant: 'Hex could not confirm a different answer on a second input. Nothing was enabled.',
  weak: 'Hex blocked a generated helper without an independent result equation. Nothing was enabled.',
  detached: 'Hex could not link the declared helper to the output. Nothing was enabled.',
}
const messages = []
const exactExample = '\nA\r\n雪\0</textarea><img src=x>'
const exactOutput = 'OK\r\n'
const exportName = 'folder/' + 'длинное_имя_'.repeat(6) + 'отчёт.txt'
const versions = []
const requests = []
const snippet = '\nfn run() { println!("</textarea><img src=x>"); }\n'
const fenced = '## Example\n- **Check me**\n```rattle\n' + snippet + '```\n```python\nprint("other")\n```'

function respond(req) {
  switch (req.op) {
    case 'me': return admin
    case 'login': admin.authenticated = true; return true
    case 'autoLocal': return true
    case 'state': return state
    case 'messages': return messages
    case 'models': return ['local', ...Array.from({ length: 10 }, (_, n) => 'm' + n)]
    case 'approval': return null
    case 'devices': return [{ device: 'browser', label: 'Chromium' }]
    case 'cronPreview': return [1, 2, 3].map(d => Date.now() + d * 86400000)
    case 'compareRepair': {
      assert.match(req.base, /n == 7/)
      if (req.script === req.base.replace('n == 0 || n == 7', 'n == 0')) return 'body'
      assert.equal(req.script, req.base.replace('result ≡ eqb n 0', 'result ≡ result'))
      return 'blocked'
    }
    case 'verifyScript': return { proof, output: '' }
    case 'previewScript': return { proof, output: '<em>preview</em>' }
    case 'chat': {
      messages.push({ role: 'user', content: req.input, time: messages.length + 1 })
      state.sessions = [{ id: req.id, title: 'Example' }]
      if (req.input === 'Review a verbatim example') {
        messages.push({ role: 'plan', content: JSON.stringify({
          ...draft, kind: 'tool', title: 'measure', token: 'verbatim', example: exactExample, sample: exactOutput, script: snippet.replaceAll('\n', '\r\n'),
        }) })
      } else if (req.input.startsWith('Old preview ')) {
        const token = req.input.slice('Old preview '.length)
        const plan = token === 'detached' ? { ...draft, token }
          : { ...draft, token, kind: 'tool', example: 'one two', sample: '2' }
        messages.push({ role: 'plan', content: JSON.stringify(plan) })
      } else if (req.input === 'Preview a tool' || req.input === 'Preview a task') {
        const plan = req.input === 'Preview a tool'
          ? { ...draft, kind: 'tool', token: 'trial', measurement: 'words', outputCheck: 'input', example: 'one two', sample: '2' }
          : { ...draft, token: 'changed', outputCheck: 'report' }
        messages.push({ role: 'plan', content: JSON.stringify(plan) })
      } else if (req.input === 'Route the package list') {
        const action = args => messages.push({ role: 'action', content: JSON.stringify(args) })
        const observe = content => messages.push({ role: 'observation', content })
        action({ tool: 'select_csv', path: 'stock.csv', column: 'label', filter: 'count<8' })
        observe('猫,雪')
        action({ tool: 'write', path: exportName, input: '猫,雪' })
        observe('saved 7 bytes to workspace/' + exportName)
        action({ tool: 'read', path: exportName })
        observe('猫,雪')
        messages.push({ role: 'export_receipt', content: JSON.stringify({ path: exportName, bytes: 7 }) })
        messages.push({ role: 'assistant', content: 'Done.', time: messages.length + 1 })
      } else if (req.input === 'Give me some code') {
        messages.push({ role: 'action', content: JSON.stringify({
          tool: 'edit', path: 'service.ini', old: '[api]\nretries=2\n<old>', input: '[api]\nretries=5\n<old>',
        }) })
        messages.push({ role: 'observation', content: 'error: Action rejected' })
        messages.push({ role: 'action', content: JSON.stringify({
          tool: 'set_ini', path: 'settings.ini', section: 'payments', key: 'timeout', old: '20', input: '45',
        }) })
        messages.push({ role: 'observation', content: 'saved 60 bytes to settings.ini' })
        messages.push({ role: 'action', content: JSON.stringify({ tool: 'sum_csv', path: 'inventory.csv', column: 'price', filter: 'price=10' }) })
        messages.push({ role: 'observation', content: '10' })
        messages.push({ role: 'action', content: JSON.stringify({ tool: 'write', path: 'total.txt', input: '10' }) })
        messages.push({ role: 'observation', content: 'saved 2 bytes to workspace/total.txt' })
        messages.push({ role: 'action', content: JSON.stringify({ tool: 'read', path: 'total.txt' }) })
        messages.push({ role: 'observation', content: '10' })
        messages.push({ role: 'assistant', content: fenced, time: messages.length + 1 })
      }
      else if (req.intent === 'schedule')
        messages.push({ role: 'plan', content: JSON.stringify(draft) })
      else messages.push({ role: 'assistant', time: messages.length + 1,
        content: req.intent === 'links' ? '[Notes](#/knowledge)' : '**OK** <b>safe</b>' })
      return true
    }
    case 'suggestRule': return { rule: req.input, question: req.question, answer: 'OK', base: '' }
    case 'addRule': state.policy = req.input; state.previous = true; return true
    case 'rollback': state.policy = ''; return true
    case 'decidePlan':
      assert.equal(req.token, draft.token)
      state.jobs = [{ ...draft, id: draft.token, next: Date.now() + 86400000 }]
      messages.push({ role: 'assistant', decision: draft.token, content: '[Job](#/scripts/task-1)', time: 5 })
      return true
    case 'pauseJob': state.jobs[0].paused = true; return true
    case 'editJob': Object.assign(state.jobs[0], req); return true
    case 'saveNote': state.memory = req.input.replace(/\s+/gu, ' '); return true
    case 'memory':
      versions.push({ id: '1', time: Date.now(), text: state.memory })
      state.memory = req.input
      return true
    case 'memoryHistory': return versions
    case 'restoreMemory': state.memory = versions[0].text; return true
    case 'clearMemoryHistory': versions.length = 0; return true
    case 'members': return { members: [admin, { username: 'reader', role: 'viewer', sessions: 1 }] }
    case 'stats': return { days: [{ day: '2026-02-01', runs: 1 }], runs: 1, tools: 1, replies: 1, errors: 0,
      usage: { count: 1, tokens: 10, failed: 0, latency: 1100 }, top: [{ tool: 'read', n: 1 }] }
    case 'patches': return [{ module: 'jobs', id: '1', status: 'ready' }]
    case 'patch': return { module: 'jobs', id: '1', old: 'old', input: 'changed', test: 'Run tests' }
    case 'toolSource': return 'fn transform(input: &str) -> String { input.to_string() }'
    case 'verifyTool': return { proof, output: '' }
    case 'previewTool': return { proof: req.input === 'changed-binary' ? 'a'.repeat(64) : proof, output: req.input }
    case 'skill': return req.id === 'stock_query' ? '/select_csv inventory.csv sku type=tools,qty>=2' : req.id === 'repeat' ? 'Analyze the file' : 'Example instruction'
    case 'deleteSkill':
      assert.equal(req.id, 'review_24')
      assert.equal(req.base, 'Example instruction')
      state.skills.splice(state.skills.indexOf(req.id), 1)
      return true
    case 'saveSkill':
      assert.equal(req.base, '')
      assert.ok(['stock_query', 'repeat'].includes(req.id))
      assert.equal(req.input, req.id === 'stock_query' ? '/select_csv inventory.csv sku type=tools,qty>=2' : 'Analyze the file')
      state.skills.push(req.id)
      return true
    case 'permissions': state.config.tools = req.tools; return true
    case 'probe': return 250
    default: throw Error('Unexpected request ' + req.op)
  }
}

const coverage = []
async function checkpoint(page) {
  coverage.push(...await page.coverage.stopJSCoverage())
  await page.coverage.startJSCoverage()
}

async function setup(page) {
  await page.coverage.startJSCoverage()
  await page.route(base + '/api', async route => {
    const req = route.request().postDataJSON()
    requests.push(req.op)
    if (req.token === 'invalidated' && req.op === 'tryTool') {
      messages.push({ role: 'error', content: refusal.count, decision: req.token })
      return route.fulfill({ json: { error: refusal.count } })
    }
    if (req.token === 'trial' || req.token === 'changed' || Object.hasOwn(refusal, req.token)) {
      if (req.op === 'decidePlan' && req.decision === 'cancel') {
        messages.push({ role: 'assistant', content: 'Cancelled', decision: req.token })
        return route.fulfill({ json: { data: true } })
      }
      if (Object.hasOwn(refusal, req.token)) return route.fulfill({ json: { error: refusal[req.token] } })
      if (req.op === 'tryTool' && req.input === 'temporary')
        return route.fulfill({ json: { error: 'Try again' } })
      return route.fulfill({ json: { error: 'The verified program changed since preview. Generate a new draft before approving.' } })
    }
    if (req.op === 'verifyScript' && req.script.includes('n == 7'))
      return route.fulfill({ json: { error: 'rattle build: theorem (exit status 1) error: `empty` has goals <img src=x>' } })
    if (req.op === 'verifyScript' && req.script === 'unexpected-output')
      return route.fulfill({ json: { data: { proof, output: 'ran unexpectedly' } } })
    if (req.op === 'previewScript' && req.script === 'no-output-field')
      return route.fulfill({ json: { data: { proof } } })
    if (req.op === 'verifyScript' && req.script === 'timeout')
      return route.fulfill({ json: { error: 'rattle build: verdict time limit' } })
    if (req.op === 'verifyScript' && req.script === 'invalid')
      return route.fulfill({ json: { error: 'rattle build: theorem <script>invalid</script>' } })
    if (req.op === 'previewScript' && req.script === 'malformed')
      return route.fulfill({ json: { data: { proof: 'broken', output: 'unverified' } } })
    if (req.op === 'saveSkill' && req.id === 'sample') {
      assert.equal(req.base, 'Example instruction')
      return route.fulfill({ json: { error: 'Instruction has already changed. Refresh the page.' } })
    }
    const data = respond(req)
    if (req.op === 'chat' && req.intent == null) {
      const events = [{ turn: 1, reasoning: 'Reading <img>…' }, { reasoningDone: true }, { data }]
      return route.fulfill({ contentType: 'application/x-ndjson', body: events.map(x => JSON.stringify(x) + '\n').join('') })
    }
    return route.fulfill({ json: { data } })
  })
}

async function checkChatSwitch(page, click) {
  const compose = page.locator('#compose textarea')
  const send = async () => {
    const request = page.waitForRequest(r => r.method() === 'POST' && r.postDataJSON().op === 'chat')
    await compose.press('Enter')
    const { id, input } = (await request).postDataJSON()
    await page.waitForFunction(text =>
      [...document.querySelectorAll('#feed .user')].some(el => el.textContent.includes(text)) &&
      !!document.querySelector('#compose .send[type=submit]'), input)
    return id
  }
  await compose.fill('Start a conversation')
  const original = await send()
  const note = 'Keep this in the original chat'
  await compose.fill(note)
  let attempted
  let release
  const held = new Promise(resolve => { release = resolve })
  const holdNext = async route => {
    const req = route.request().postDataJSON()
    if (req.op !== 'messages' || req.id === original) return route.fallback()
    attempted = req.id
    await held
    const error = req.id === 'missing-session' ? 'Missing conversation' : 'Could not load conversation'
    await route.fulfill({ json: { error } })
  }
  await page.route(base + '/api', holdNext)
  const loading = page.waitForRequest(r => r.method() === 'POST' &&
    r.postDataJSON().op === 'messages' && r.postDataJSON().id !== original)
  let blocked
  try {
    await click('#rail [data-act=new]')
    await loading
    blocked = await compose.evaluate(input => !!input.closest('[inert]'))
  } finally {
    release()
  }
  await page.locator('#toast', { hasText: 'Could not load conversation' }).waitFor()
  assert.notEqual(attempted, original)
  assert.equal(await compose.inputValue(), note)
  await page.evaluate(() => { location.hash = '#/chats/missing-session' })
  await page.locator('#toast', { hasText: 'Missing conversation' }).waitFor()
  await page.unroute(base + '/api', holdNext)
  assert.equal(new URL(page.url()).hash, '#/chats/' + original)
  assert.equal(await compose.inputValue(), note)
  assert.equal(await send(), original, 'a failed navigation must not redirect the pending draft')
  assert.ok(blocked)
  messages.length = 0
  await click('#rail [data-act=new]')
  await page.locator('.suggestions').waitFor()
  assert.equal(await compose.inputValue(), '')
  console.log('PASS  a failed chat switch leaves the draft and subsequent message in the original chat')
}

async function checkExampleReplay(page, click) {
  await page.setViewportSize({ width: 320, height: 720 })
  const compose = page.locator('#compose textarea')
  await compose.fill('Review a verbatim example')
  await compose.press('Enter')
  const form = page.locator('#toolPlan')
  const replay = form.locator('[data-act=replayTool]')
  await replay.waitFor()
  await page.waitForSelector('#compose .send[type=submit]')
  const sample = form.locator('.tool-example')
  assert.deepEqual(await sample.locator('code').allTextContents(), [JSON.stringify(exactExample), JSON.stringify(exactOutput)])
  assert.equal(await form.locator('.tool-code pre').textContent(), snippet.replaceAll('\n', '\r\n'))
  assert.equal(await form.locator('img').count(), 0)
  assert.ok(await form.evaluate(el => el.scrollWidth <= el.clientWidth))
  await form.locator('.tool-test summary').click()
  const editor = form.locator('textarea')
  assert.equal(await editor.inputValue(), '', 'never prefill a normalized copy')
  await editor.fill('new text')
  const sent = []
  const replies = [null, exactOutput, '<img> other', 'OK\n']
  const handle = async route => {
    const req = route.request().postDataJSON()
    if (req.token !== 'verbatim') return route.fallback()
    sent.push([req.op, req.input ?? req.decision])
    if (req.op === 'decidePlan' && req.decision === 'cancel') {
      messages.push({ role: 'assistant', content: 'Cancelled', decision: req.token })
      return route.fulfill({ json: { data: true } })
    }
    await route.fulfill({ json: { data: replies.shift() } })
  }
  await page.route(base + '/api', handle)
  await replay.click()
  await form.getByText('Ratchet server unavailable').waitFor()
  assert.equal(await sample.locator('[role=status]').textContent(), '')
  await replay.click()
  await sample.getByText('Example matched').waitFor()
  assert.equal(await editor.inputValue(), 'new text')
  assert.ok(await form.locator('.primary').isEnabled())
  await form.locator('[data-act=tryTool]').click()
  await form.locator('.dry-run:visible').waitFor()
  assert.equal(await form.locator('.dry-run').textContent(), '<img> other')
  assert.equal(await form.locator('img').count(), 0)
  assert.ok(await form.evaluate(el => el.scrollWidth <= el.clientWidth))
  await page.setViewportSize({ width: 1280, height: 800 })
  await replay.click()
  await form.getByText(/Sample output changed/).waitFor()
  assert.equal(await form.locator('.proof, .build-preview, .dry-run:visible').count(), 0)
  assert.ok(await form.locator('.primary').isDisabled())
  await click('#top .language')
  await click('[data-language=ru]')
  await form.getByText(/Результат на примере изменился/).waitFor()
  assert.ok(await form.locator('.primary').isDisabled())
  await click('#top .language')
  await click('[data-language=en]')
  await form.evaluate(node => node.requestSubmit())
  await form.locator('[data-act=cancelTool]').click()
  await form.waitFor({ state: 'detached' })
  await page.unroute(base + '/api', handle)
  assert.deepEqual(sent, [
    ['tryTool', exactExample], ['tryTool', exactExample], ['tryTool', 'new text'],
    ['tryTool', exactExample], ['decidePlan', 'cancel'],
  ])
  messages.length = 0
  await click('#rail [data-act=new]')
  await page.locator('.suggestions').waitFor()
  console.log('PASS  original tool example replays exactly, separates manual input and blocks changed output')
}

async function checkFailedCount(page, click) {
  await page.setViewportSize({ width: 320, height: 720 })
  const input = page.locator('#compose textarea')
  await input.fill('Old preview invalidated')
  await input.press('Enter')
  const form = page.locator('#toolPlan')
  await form.locator('.proof').waitFor()
  await page.waitForSelector('#compose .send[type=submit]')
  await form.locator('.tool-test summary').click()
  await form.locator('textarea').fill('private input')
  const start = requests.length
  await form.locator('[data-act=tryTool]').click()
  await page.locator('.msg.danger', { hasText: refusal.count }).waitFor()
  assert.equal(await form.count(), 0)
  assert.ok(!requests.slice(start).includes('decidePlan'))
  assert.doesNotMatch(await page.locator('.thread').innerText(), /private input/)
  await click('#top .language')
  await click('[data-language=ru]')
  await page.locator('.msg.danger', { hasText: /единиц/ }).waitFor()
  assert.equal(await form.count(), 0)
  await click('#top .language')
  await click('[data-language=en]')
  await page.setViewportSize({ width: 1280, height: 800 })
  messages.length = 0
  await click('#rail [data-act=new]')
  await page.locator('.suggestions').waitFor()
  console.log('PASS  a disproved count closes the card without replaying the private trial or sending approval')
}

async function checkRejectedPlans(page, click) {
  for (const [label, tool] of [['constant', true], ['weak', true], ['count', true], ['detached', false]]) {
    await page.setViewportSize({ width: tool ? 320 : 1280, height: 720 })
    const input = page.locator('#compose textarea')
    await input.fill('Old preview ' + label)
    await input.press('Enter')
    const form = page.locator(tool ? '#toolPlan' : '#chatPlan')
    await form.locator('.proof').waitFor()
    await page.waitForSelector('#compose .send[type=submit]')
    const enable = form.locator('.primary')
    if (!tool) {
      // Rejecting a manually changed source must leave the editable
      // schedule available for correction, including the original source.
      const source = form.locator('textarea[name=script]')
      await source.evaluate(el => el.closest('details').open = true)
      const original = await source.inputValue()
      await source.fill('fn run() { println!("changed"); }')
      await enable.click()
      await form.getByText(refusal[label], { exact: true }).waitFor()
      assert.ok(await source.isEditable())
      assert.ok(await enable.isEnabled())
      await source.fill(original)
    }
    await (label === 'weak' ? form.locator('[data-act=replayTool]') : enable).click()
    await form.getByText(refusal[label], { exact: true }).waitFor()
    assert.ok(await enable.isDisabled(), label)
    assert.equal(await form.locator('.proof, .build-preview, .dry-run:visible').count(), 0)
    if (tool) assert.ok(await form.locator('[data-act=tryTool]').isDisabled())
    if (!tool) assert.ok(await form.locator('[data-act=revisePlan]').isEnabled())
    await click('#top .language')
    await click('[data-language=ru]')
    await form.getByText(label === 'count' ? /единиц/ : /Ничего не включено/).waitFor()
    assert.ok(await enable.isDisabled())
    assert.equal(await form.locator('.proof, .build-preview').count(), 0)
    assert.ok(await form.evaluate(el => el.scrollWidth <= el.clientWidth))
    await click('#top .language')
    await click('[data-language=en]')
    const start = requests.length
    await form.evaluate(el => el.requestSubmit())
    await form.locator(tool ? '[data-act=cancelTool]' : '[data-act=cancelPlan]').click()
    await form.waitFor({ state: 'detached' })
    assert.deepEqual(requests.slice(start).filter(op => op === 'decidePlan'), ['decidePlan'])
    await page.setViewportSize({ width: 1280, height: 800 })
    messages.length = 0
    await click('#rail [data-act=new]')
    // The old composer remains mounted while the new chat loads.
    await page.locator('.suggestions').waitFor()
  }
  console.log('PASS  permanent Hex refusals clear old previews without locking an edited schedule')
}

async function checkChangedPreview(page, click) {
  for (const [width, tool] of [[320, true], [1280, false]]) {
    await page.setViewportSize({ width, height: 720 })
    const input = page.locator('#compose textarea')
    await input.fill(tool ? 'Preview a tool' : 'Preview a task')
    await input.press('Enter')
    const form = page.locator(tool ? '#toolPlan' : '#chatPlan')
    await form.locator('.proof').waitFor()
    await page.waitForSelector('#compose .send[type=submit]')
    const evidence = form.locator('.output-check')
    assert.ok(await evidence.isVisible())
    if (tool) {
      assert.match(await form.locator('.tool-example').innerText(), /Whitespace-separated words/)
      assert.ok(await form.locator('.count-check').isVisible())
    }
    assert.match(await evidence.textContent(), tool ? /another input/ : /report to the function result/)
    assert.ok(await form.evaluate(el => el.scrollWidth <= el.clientWidth))
    const action = form.locator(tool ? '[data-act=tryTool]' : '.primary')
    if (tool) {
      await form.locator('.tool-test summary').click()
      await form.locator('textarea').fill('temporary')
      await action.click()
      await form.getByText('Try again').waitFor()
      assert.ok(await action.isEnabled())
      assert.equal(await form.locator('.proof').count(), 1)
      await form.locator('textarea').fill('second attempt')
    }
    await action.click()
    await form.getByText(/changed since preview/).waitFor()
    assert.equal(await evidence.count(), 0)
    assert.equal(await form.locator('.proof, .build-preview, .dry-run:visible').count(), 0)
    assert.ok(await action.isDisabled())
    assert.ok(await form.locator('.primary').isDisabled())
    assert.ok(await form.evaluate(el => el.scrollWidth <= el.clientWidth))
    if (!tool) assert.ok(await form.locator('[data-act=revisePlan]').isEnabled())
    await click('#top .language')
    await click('[data-language=ru]')
    await form.getByText(/проверенная программа изменилась/).waitFor()
    assert.equal(await form.locator('.proof, .build-preview').count(), 0)
    assert.ok(await form.locator('.primary').isDisabled())
    await click('#top .language')
    await click('[data-language=en]')
    const first = requests.length
    await form.evaluate(el => el.requestSubmit())
    await form.locator(tool ? '[data-act=cancelTool]' : '[data-act=cancelPlan]').click()
    await form.waitFor({ state: 'detached' })
    assert.deepEqual(requests.slice(first).filter(op => op === 'decidePlan'), ['decidePlan'])
    await page.setViewportSize({ width: 1280, height: 800 })
    messages.length = 0
    await click('#rail [data-act=new]')
    await page.locator('.suggestions').waitFor()
  }
  console.log('PASS  mismatched previews clear stale evidence and block approval while cancellation remains available')
}

async function checkExportApproval(page, click) {
  const compose = page.locator('#compose textarea')
  const selection = { table: 'input.csv', rule: 'limits.md', column: 'sku', filter: 'status=<img>,price>=15' }
  for (const [width, choice, incomplete] of [[1280, 'deny'], [320, 'approve'], [360, 'deny', true]]) {
    await page.setViewportSize({ width, height: 655 })
    const id = 'selection-' + width
    const decisions = []
    let release
    const handler = async route => {
      const req = route.request().postDataJSON()
      if (req.op === 'chat') await new Promise(resolve => { release = resolve })
      if (req.op === 'approval' && release) {
        const data = { id, tool: 'write', path: exportName, input: '猫,雪',
          selection: incomplete ? { ...selection, filter: null } : selection }
        return route.fulfill({ json: { data } })
      }
      if (['approve', 'deny'].includes(req.op)) {
        decisions.push([req.op, req.id])
        await route.fulfill({ json: { data: true } })
        release()
        release = undefined
        return
      }
      await route.fallback()
    }
    await page.route(base + '/api', handler)
    await compose.fill('Review a CSV write')
    await compose.press('Enter')
    const modal = page.locator('dialog[open]')
    const card = modal.locator(incomplete ? '[role=alert]' : '.selection-preview')
    await card.waitFor()
    if (incomplete) {
      assert.match(await card.innerText(), /Incomplete query details/)
      assert.equal(await modal.locator('[data-act=approve]').count(), 0)
    } else {
      assert.deepEqual(await card.locator('dd').allTextContents(), Object.values(selection))
      assert.deepEqual(await card.locator('li').allTextContents(), ['status Equals <img>', 'price At least 15'])
    }
    assert.equal(await card.locator('img, .proof').count(), 0)
    assert.equal(await modal.locator('pre.added').innerText(), '猫,雪')
    assert.equal(await modal.locator('p code').innerText(), exportName)
    assert.ok(await modal.evaluate(node => node.scrollWidth <= node.clientWidth))
    assert.deepEqual(decisions, [])
    const button = modal.locator('[data-act=' + choice + ']')
    await button.focus()
    await button.press('Enter')
    await card.waitFor({ state: 'detached' })
    await page.waitForSelector('#compose .send[type=submit]')
    assert.deepEqual(decisions, [[choice, id]])
    await page.unroute(base + '/api', handler)
    await page.setViewportSize({ width: 1280, height: 800 })
    messages.length = 0
    await click('#rail [data-act=new]')
    await page.locator('.suggestions').waitFor()
  }
  console.log('PASS  desktop and phone export review shows the exact filter and awaits a single explicit decision')
}

async function checkReceipt(page, click) {
  const compose = page.locator('#compose textarea')
  await compose.fill('Route the package list')
  await compose.press('Enter')
  const receipt = page.locator('.export-receipt')
  const summary = receipt.locator('summary')
  await summary.waitFor()
  await page.waitForSelector('#compose .send[type=submit]')
  const count = requests.length
  await compose.fill('An unsent note')
  for (const width of [1280, 320]) {
    await page.setViewportSize({ width, height: 655 })
    assert.match(await summary.innerText(), /Saved and read back/)
    assert.equal(await summary.locator('bdi').innerText(), exportName)
    assert.equal(await summary.locator('small').innerText(), '7 bytes')
    assert.equal(await receipt.locator('pre').isVisible(), false)
    await summary.focus()
    await summary.press('Enter')
    assert.equal(await receipt.locator('pre').innerText(), '猫,雪')
    assert.equal(await receipt.locator('code').innerText(), '/select_csv stock.csv label count<8')
    assert.equal(await receipt.locator('.query-conditions li').textContent(), 'count Less than 8')
    assert.equal(await receipt.locator('.proof').count(), 0)
    assert.ok(await receipt.evaluate(node => node.scrollWidth <= node.clientWidth))
    await page.keyboard.press('Tab')
    assert.ok(await receipt.locator('[data-act=copy]').evaluate(button => document.activeElement === button))
    const reuse = receipt.getByRole('button', { name: 'Reuse query' })
    await page.keyboard.press('Tab')
    assert.ok(await reuse.evaluate(button => document.activeElement === button))
    await reuse.press('Enter')
    assert.equal(await page.locator('dialog[open] #csvQuery').count(), 0)
    assert.equal(await page.textContent('#toast'), 'Send a message or clear the field first')
    assert.equal(await compose.inputValue(), 'An unsent note')
    const prepare = receipt.getByRole('button', { name: 'Prepare skill' })
    await page.keyboard.press('Tab')
    assert.ok(await prepare.evaluate(button => document.activeElement === button))
    const first = requests.length
    await prepare.press('Enter')
    assert.equal(await page.inputValue('#saveSkill [name=id]'), '')
    assert.equal(await page.inputValue('#saveSkill textarea'), '/select_csv stock.csv label count<8')
    await page.keyboard.press('Escape')
    assert.equal(await compose.inputValue(), 'An unsent note')
    assert.ok(!requests.slice(first).some(op => ['chat', 'saveSkill', 'skill'].includes(op)))
    await compose.fill('')
    await reuse.click()
    const form = page.locator('#csvQuery')
    assert.equal(await form.locator('output').innerText(), '/select_csv stock.csv label count<8')
    await form.locator('[name=filter]').fill('count<=10')
    await form.locator('[data-act=saveCsvSkill]').click()
    assert.equal(await page.inputValue('#saveSkill textarea'), '/select_csv stock.csv label count<=10')
    await page.keyboard.press('Escape')
    assert.equal(await compose.inputValue(), '')
    await reuse.click()
    await form.locator('.primary').click()
    assert.equal(await compose.inputValue(), '/select_csv stock.csv label count<8')
    await compose.fill('An unsent note')
    await summary.press('Space')
    assert.equal(await receipt.locator('pre').isVisible(), false)
    assert.equal(await compose.inputValue(), 'An unsent note')
  }
  await compose.fill('')
  assert.equal(requests.slice(count).includes('chat'), false)
  await page.setViewportSize({ width: 1280, height: 800 })
  messages.length = 0
  await click('#rail [data-act=new]')
  // The new chat fetches state and history before replacing the composer.
  // Do not send the next scenario through the previous chat's textarea.
  await receipt.waitFor({ state: 'detached' })
  await page.locator('.suggestions').waitFor()
  console.log('PASS  visible export receipt, file bytes, filter and keyboard review on desktop and mobile')
}

async function checkFilters(page, click, composer) {
  const form = page.locator('#csvQuery')
  const text = form.locator('[name=filter]')
  const toggle = form.locator('.filter-toggle')
  const rows = form.locator('.filter-row')
  const add = form.locator('.add-condition')
  const preview = form.locator('output')
  const valid = () => form.evaluate(f => f.checkValidity())
  const before = requests.length
  await composer.fill('')
  await click('[data-act=quickCommands]')
  await click('[data-act=csvQuery][data-id=select_csv]')
  await form.locator('[name=column]').fill('sku')
  await text.fill('tools AND price<=5')
  assert.ok(await toggle.isHidden(), 'bare values stay in text mode')
  assert.ok(await valid())
  await text.fill('type=tools AND price < 6')
  await toggle.press('Enter')
  assert.equal(await rows.count(), 2)
  assert.ok(await rows.first().locator('.filter-key').evaluate(el => el === document.activeElement))
  assert.equal(await rows.last().locator('select').inputValue(), '<')
  assert.equal(await preview.textContent(), '/select_csv inventory.csv sku type=tools AND price < 6')
  await toggle.click()
  assert.equal(await text.inputValue(), 'type=tools AND price < 6')
  await text.fill('tag=<img src=x onerror=alert(1)>')
  await toggle.press('Space')
  assert.equal(await form.locator('img').count(), 0)
  assert.equal(await rows.first().locator('.filter-value').inputValue(), '<img src=x onerror=alert(1)>')
  await rows.first().locator('button').click()
  assert.ok(await text.isVisible())
  assert.equal(await text.inputValue(), '')
  await toggle.click()
  assert.equal(await valid(), false)
  await rows.first().locator('.filter-key').fill('type')
  await rows.first().locator('.filter-value').fill('tools')
  await add.press('Enter')
  await rows.last().locator('.filter-key').fill('qty')
  await rows.last().locator('select').selectOption('<')
  const term = rows.last().locator('.filter-value')
  assert.equal(await term.getAttribute('inputmode'), 'numeric')
  for (const bad of ['-1', '18446744073709551616', '2,extra=4', '1 AND other=4']) {
    await term.fill(bad)
    assert.equal(await valid(), false)
    assert.ok(await form.locator('.filter-error').textContent())
  }
  await click('[data-act=saveCsvSkill]')
  assert.ok(await form.isVisible())
  await click('#csvQuery .primary')
  assert.equal(await composer.inputValue(), '')
  await term.fill('18446744073709551615')
  assert.ok(await valid())
  assert.match(await preview.textContent(), /qty<18446744073709551615$/)
  await term.fill('6')
  const query = '/select_csv inventory.csv sku type=tools,qty<6'
  assert.equal(await preview.textContent(), query)
  for (const width of [1280, 320]) {
    await page.setViewportSize({ width, height: 550 })
    assert.ok(await page.locator('#modal').evaluate(d => d.scrollWidth <= d.clientWidth))
  }
  await toggle.click()
  await text.fill(Array(17).fill('qty>5').join(','))
  assert.equal(await valid(), false)
  await text.fill(Array(16).fill('qty>5').join(','))
  await toggle.click()
  assert.ok(await add.isDisabled())
  await rows.last().locator('button').click()
  assert.equal(await rows.count(), 15)
  assert.ok(await rows.last().locator('.filter-key').evaluate(el => el === document.activeElement))
  assert.ok(await add.isEnabled())
  await toggle.click()
  await text.fill('qty>1.2')
  assert.equal(await valid(), false)
  await text.fill('type=tools,qty<6')
  await toggle.click()
  await form.locator('.primary').press('Enter')
  assert.equal(await composer.inputValue(), query)
  assert.deepEqual(requests.slice(before), [], 'building a query must not read files, save a skill or chat')
  console.log('PASS  keyboard CSV conditions, exact bounds, injection-safe filters and draft-only mobile editing')
}

async function check(page, click) {
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 1280, height: 800 })
  await click('[data-act=backChat]')
  await page.waitForSelector('.author')
  assert.equal(await page.locator('.thought-toggle').count(), 0, 'reasoning is ephemeral')
  await click('#rail [data-id=access]')
  await click('[data-act=manageMember]')
  assert.equal(await page.inputValue('#changeRole [name=username]'), 'reader')
  await page.keyboard.press('Escape')
  await click('[data-act=addMember]')
  await page.waitForSelector('#addMember')
  await page.keyboard.press('Escape')
  await click('[data-act=changePass]')
  await page.waitForSelector('#password')
  await page.keyboard.press('Escape')
  await click('.agent-nav summary')
  await click('#rail [data-id=stats]')
  await page.waitForSelector('.metrics')
  await click('#rail [data-id=skill]')
  await page.setViewportSize({ width: 320, height: 550 })
  const link = page.locator('.saved-skill [data-id="#/skills/sample"]')
  await page.goto(base + '/' + await link.getAttribute('data-id'))
  await page.waitForSelector('#saveSkill textarea')
  assert.equal(await page.inputValue('#saveSkill [name=id]'), 'sample')
  assert.ok(await page.isVisible('.saved-skill.target'))
  await page.keyboard.press('Escape')
  const beforeFilter = requests.length
  await page.fill('#skillFilter', 'NOTHING_HERE')
  assert.ok(await page.isVisible('#noSkills'))
  await page.fill('#skillFilter', ' SAMpLe ')
  assert.equal(await page.locator('.saved-skill:visible').count(), 1)
  assert.equal(await page.isVisible('#noSkills'), false)
  assert.deepEqual(requests.slice(beforeFilter), [])
  await click('[data-act=skillForm][data-id=sample]')
  const skillBody = page.locator('#saveSkill textarea')
  assert.equal(await skillBody.inputValue(), 'Example instruction')
  await skillBody.fill('雪'.repeat(2800))
  assert.equal(await page.innerText('#skillBytes.danger'), '8400 / 8192 B')
  await skillBody.fill('\nMy own changes 🪴')
  await click('#saveSkill .primary')
  await page.waitForFunction(() => document.querySelector('#saveSkill .hex-error').textContent.includes('already changed'))
  assert.equal(await skillBody.inputValue(), '\nMy own changes 🪴')
  await click('[data-act=copySkill]')
  assert.equal(await skillBody.inputValue(), '\nMy own changes 🪴')
  assert.equal(await page.inputValue('#saveSkill [name=id]'), '')
  assert.ok(await page.locator('#saveSkill [name=id]').isEditable())
  assert.ok(await page.locator('#modal').evaluate(d => d.scrollWidth <= d.clientWidth))
  await page.keyboard.press('Escape')
  await page.fill('#skillFilter', 'review_24')
  await click('[data-act=deleteSkill][data-id=review_24]')
  assert.equal(await page.innerText('#deleteSkill .removed'), 'Example instruction')
  await click('#deleteSkill [data-act=close]')
  assert.equal(requests.slice(beforeFilter).includes('deleteSkill'), false)
  await click('[data-act=deleteSkill][data-id=review_24]')
  await click('#deleteSkill .primary')
  await page.waitForSelector('[data-act=deleteSkill][data-id=review_24]', { state: 'detached' })
  await page.waitForSelector('[data-act=skillForm][data-id=sample]')
  assert.equal(requests.slice(beforeFilter).filter(r => r === 'deleteSkill').length, 1)
  await page.setViewportSize({ width: 1280, height: 800 })
  console.log('PASS  local skill search, conflict recovery, copy, byte count and reviewed deletion')
  const noSend = requests.length
  await click('.saved-skill [data-act=applySkill][data-id=sample]')
  const composer = page.locator('#compose textarea')
  await page.waitForFunction(() => document.querySelector('#compose textarea')?.value.includes('Example instruction'))
  assert.match(await composer.inputValue(), /^Skill · sample\nExample instruction/)
  await composer.fill('Draft stays')
  await page.setViewportSize({ width: 320, height: 550 })
  const beforeSearch = requests.length
  await composer.press('Control+/')
  const search = page.locator('#commandSearch')
  const selected = page.locator('#commandResults [aria-selected=true]')
  assert.ok(await search.evaluate(el => el === document.activeElement))
  await search.fill('/write')
  assert.ok(await page.isVisible('.command-empty'), 'disabled tools cannot be found')
  await search.press('Enter')
  await search.press('Escape')
  assert.equal(await search.inputValue(), '')
  await search.fill('/')
  await search.press('Enter')
  assert.equal(await selected.count(), 0)
  await search.fill('review_')
  assert.equal(await selected.getAttribute('data-id'), 'review_1')
  await search.press('ArrowUp')
  assert.equal(await selected.getAttribute('data-id'), 'review_48')
  assert.equal(await selected.getAttribute('id'), await search.getAttribute('aria-activedescendant'))
  // Wait for the opening transform and nested scrolling to finish before
  // hit-testing. A transformed corner may lie outside the button radius.
  await page.waitForFunction(() => {
    const menu = document.querySelector('#quick')
    if (menu.getAnimations().some(animation => animation.playState === 'running')) return false
    const option = menu.querySelector('[aria-selected=true]')
    if (option?.dataset.id !== 'review_48') return false
    const rect = option.getBoundingClientRect()
    const grid = option.parentElement.getBoundingClientRect()
    const top = menu.querySelector('.command-search').getBoundingClientRect().bottom
    const bottom = menu.getBoundingClientRect().bottom
    return rect.top >= Math.max(grid.top, top) - 0.5 && rect.bottom <= Math.min(grid.bottom, bottom) + 0.5
      && option === document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)?.closest('button')
  })
  await search.press('ArrowDown')
  assert.equal(await selected.getAttribute('data-id'), 'review_1')
  await search.fill('/use WORD_count')
  assert.equal(await selected.getAttribute('data-id'), 'use word_count')
  await search.dispatchEvent('keydown', { key: 'Enter', isComposing: true })
  assert.equal(await composer.inputValue(), 'Draft stays')
  await search.press('Enter')
  assert.equal(await composer.inputValue(), '/use word_count Draft stays')
  assert.deepEqual(requests.slice(beforeSearch), [], 'search and insertion are local')
  await composer.fill('Draft stays')
  console.log('PASS  local command search, permissions, keyboard, IME and long lists')
  await click('[data-act=quickCommands]')
  assert.ok(await page.isVisible('.saved-commands [data-id="use word_count"]'))
  assert.ok(await page.evaluate(() => document.querySelector('#quick').scrollWidth <= document.querySelector('#quick').clientWidth))
  await click('.saved-commands [data-act=applySkill][data-id=sample]')
  await page.waitForFunction(() => document.querySelector('#compose textarea').value.startsWith('Skill'))
  assert.equal(await composer.inputValue(), 'Skill · sample\nExample instruction\n\nDraft stays')
  assert.equal(requests.slice(noSend).includes('chat'), false)
  await click('[data-act=quickCommands]')
  await click('[data-act=csvQuery][data-id=sum_csv]')
  assert.equal(await page.locator('#csvQuery').count(), 0)
  assert.ok((await composer.inputValue()).endsWith('Draft stays'))
  for (const kind of ['sum_csv', 'select_csv']) {
    await composer.fill('')
    await click('[data-act=quickCommands]')
    await click('[data-act=csvQuery][data-id=' + kind + ']')
    assert.equal(await page.inputValue('#csvQuery [name=path]'), 'inventory.csv')
    await page.fill('#csvQuery [name=column]', 'unit price')
    assert.equal(await page.locator('#csvQuery').evaluate(f => f.checkValidity()), false)
    await page.fill('#csvQuery [name=column]', kind === 'sum_csv' ? 'price' : 'sku')
    await page.fill('#csvQuery [name=filter]', 'type=tools,qty>=2')
    const expected = '/' + kind + ' inventory.csv ' + (kind === 'sum_csv' ? 'price' : 'sku') + ' type=tools,qty>=2'
    assert.equal(await page.textContent('#csvQuery output'), expected)
    assert.ok(await page.locator('#modal').evaluate(d => d.scrollWidth <= d.clientWidth))
    await click('#csvQuery .primary')
    assert.equal(await composer.inputValue(), expected)
    assert.equal(requests.slice(noSend).includes('chat'), false)
  }
  await checkFilters(page, click, composer)
  // Saving a query stores the reviewed command, never the result or a grant.
  await page.setViewportSize({ width: 320, height: 640 })
  await composer.fill('')
  await click('[data-act=quickCommands]')
  await click('[data-act=csvQuery][data-id=select_csv]')
  await click('[data-act=saveCsvSkill]')
  assert.equal(await page.locator('#saveSkill').count(), 0)
  await page.fill('#csvQuery [name=column]', 'sku')
  await page.fill('#csvQuery [name=filter]', 'type=tools,qty>=2')
  await click('[data-act=saveCsvSkill]')
  assert.equal(await page.inputValue('#saveSkill textarea'), '/select_csv inventory.csv sku type=tools,qty>=2')
  await page.fill('#saveSkill [name=id]', 'stock_query')
  // A save can finish well before the chat's state refresh. A menu opened
  // immediately after the modal closes must include the confirmed skill.
  let releaseRefresh
  const held = new Promise(resolve => { releaseRefresh = resolve })
  const holdState = async route => {
    if (route.request().postDataJSON().op === 'state') await held
    await route.fallback()
  }
  await page.route(base + '/api', holdState)
  try {
    await click('#saveSkill .primary')
    await page.waitForSelector('#saveSkill', { state: 'hidden' })
    await click('[data-act=quickCommands]')
    assert.equal(await page.locator('#quick [data-act=applySkill][data-id=stock_query]').count(), 1)
    await page.keyboard.press('Escape')
  } finally {
    releaseRefresh()
    await page.unroute(base + '/api', holdState)
  }
  for (const draft of ['Unsent text', '']) {
    await composer.fill(draft)
    await click('[data-act=quickCommands]')
    await click('[data-act=applySkill][data-id=stock_query]')
    if (draft) {
      await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('clear the field'))
      assert.equal(await composer.inputValue(), draft)
      assert.equal(await page.locator('#csvQuery').count(), 0)
    } else {
      await page.waitForSelector('#csvQuery')
      assert.equal(await page.inputValue('#csvQuery [name=path]'), 'inventory.csv')
      assert.equal(await page.inputValue('#csvQuery [name=column]'), 'sku')
      assert.equal(await page.inputValue('#csvQuery [name=filter]'), 'type=tools,qty>=2')
      assert.equal(await composer.inputValue(), '')
      assert.ok(await page.locator('#modal').evaluate(d => d.scrollWidth <= d.clientWidth))
      await page.fill('#csvQuery [name=filter]', 'qty>=10')
      await page.locator('#csvQuery .primary').press('Enter')
      assert.equal(await composer.inputValue(), '/select_csv inventory.csv sku qty>=10')
    }
  }
  assert.equal(requests.slice(noSend).includes('chat'), false)
  console.log('PASS  mobile CSV skill save, query review, preserved draft and explicit insertion')
  await composer.fill('')
  console.log('PASS  CSV command preview, input validation, mobile layout and unsent drafts')
  await page.setViewportSize({ width: 1280, height: 800 })
  if (!await page.isVisible('#rail [data-id=tool]')) await click('.agent-nav summary')
  console.log('PASS  saved skills and Rattle tools are available by name without sending the draft')
  await click('#rail [data-id=tool]')
  const toolLink = page.locator('.tool-shortcuts [data-act=copyLink]')
  const beforeLink = requests.length
  await page.goto(base + '/' + await toolLink.getAttribute('data-id'))
  await page.waitForSelector('#codeSource')
  assert.ok(await page.isVisible('.item.target'))
  assert.deepEqual(requests.slice(beforeLink).filter(op => /Tool$/.test(op)), [], 'link opens source without a run')
  await page.keyboard.press('Escape')
  await click('[data-act=inspectTool]')
  await page.waitForSelector('#codeSource')
  assert.equal(await page.locator('#codeSource').isEditable(), false)
  assert.equal(await page.locator('#jobSummary .build-ok').count(), 0)
  await click('[data-act=verifyJob]')
  await page.waitForSelector('#jobSummary .build-ok')
  assert.match(await page.innerText('#jobSummary'), /Not executed/)
  await page.fill('#jobPlan [name=input]', '<img> hello')
  assert.equal(await page.locator('#jobSummary .build-ok').count(), 0)
  await click('[data-act=testJob]')
  await page.waitForSelector('#jobPlan .dry-run:visible')
  assert.equal(await page.innerText('#jobPlan .dry-run'), '<img> hello')
  assert.equal(await page.locator('#jobPlan .dry-run img').count(), 0)
  await page.setViewportSize({ width: 320, height: 550 })
  const capture = page.locator('[data-act=captureToolCase]')
  const rows = page.locator('.tool-case')
  const run = page.locator('[data-act=runToolCases]')
  const beforeCapture = requests.length
  await capture.click()
  assert.equal(await rows.count(), 1)
  assert.equal(await rows.first().locator('.given').inputValue(), '<img> hello')
  assert.equal(await rows.first().locator('.expected').inputValue(), '<img> hello')
  assert.ok(await rows.first().locator('.expected').evaluate(t => document.activeElement === t))
  assert.ok(await rows.first().evaluate(item => {
    const row = item.getBoundingClientRect()
    const frame = item.closest('dialog').getBoundingClientRect()
    return row.top >= frame.top && row.bottom <= frame.bottom
  }), 'the new example must be fully visible for review')
  assert.equal(await rows.locator('img').count(), 0)
  assert.equal(await capture.count(), 0)
  assert.equal(await page.locator('#jobSummary .proof').count(), 0)
  assert.equal(await page.innerText('.case-total'), '')
  assert.ok(await run.isEnabled())
  assert.deepEqual(requests.slice(beforeCapture), [], 'capturing a result must not execute a tool')
  await rows.first().locator('.expected').fill('')
  assert.ok(await run.isDisabled())
  await rows.first().locator('.expected').fill(' \t\n')
  assert.ok(await run.isDisabled())
  assert.equal(await rows.first().locator('.expected').getAttribute('aria-invalid'), 'true')
  assert.match(await rows.first().locator('output').innerText(), /non-space/)
  await rows.first().locator('.expected').fill('')
  const trial = page.locator('#jobPlan [name=input]')
  await trial.fill('another\n雪\n')
  await click('[data-act=testJob]')
  await capture.waitFor()
  await trial.fill('changed after preview')
  assert.equal(await capture.count(), 0)
  await trial.fill('another\n雪\n')
  await click('[data-act=testJob]')
  await capture.click()
  assert.equal(await rows.count(), 2)
  assert.equal(await rows.last().locator('.expected').inputValue(), 'another\n雪\n')
  assert.equal(await rows.first().locator('.given').inputValue(), '<img> hello')
  assert.equal(await rows.first().locator('.expected').inputValue(), '')
  await rows.last().locator('[data-act=removeToolCase]').click()
  assert.equal(await rows.count(), 1)
  await rows.first().locator('.given').fill('雪')
  await rows.first().locator('.expected').fill('雪')
  await click('[data-act=addToolCase]')
  assert.ok(await run.isDisabled())
  await rows.last().locator('.given').fill('<img> wrong')
  await rows.last().locator('.expected').fill('good')
  const beforeCases = requests.length
  await run.click()
  await page.waitForSelector('.case-total:not(:empty)')
  assert.deepEqual(requests.slice(beforeCases), ['previewTool', 'previewTool'])
  assert.match(await page.innerText('.case-total'), /1 \/ 2/)
  assert.ok(await rows.first().locator('.matched').isVisible())
  assert.equal(await rows.last().locator('.mismatch code').textContent(), '"<img> wrong"')
  assert.equal(await rows.locator('img').count(), 0)
  assert.ok(await page.locator('#modal').evaluate(d => d.scrollWidth <= d.clientWidth))
  assert.equal(await page.locator('#jobSummary code').textContent(), proof)
  const jump = rows.last().locator('.case-jump')
  const noRepeat = requests.length
  assert.match(await jump.innerText(), /First difference · 1:1/)
  assert.match(await rows.last().locator('.case-change').innerText(), /U\+0067.*U\+003C/)
  await jump.press('Enter')
  const selectedRange = () => rows.last().locator('.expected').evaluate(field =>
    [document.activeElement === field, field.selectionStart, field.selectionEnd])
  assert.deepEqual(await selectedRange(), [true, 0, 1])
  assert.equal(requests.length, noRepeat)
  await rows.last().locator('.expected').fill('雪\n🪴😆')
  await rows.last().locator('.given').fill('雪\n🪴😅')
  await run.click()
  await jump.waitFor()
  assert.match(await jump.innerText(), /2:2/)
  await jump.click()
  assert.deepEqual(await selectedRange(), [true, 4, 6])
  await rows.last().locator('.expected').fill('abc')
  await rows.last().locator('.given').fill('abc\n')
  await run.click()
  await jump.waitFor()
  assert.match(await rows.last().locator('.case-change').innerText(), /End of text.*U\+000A/)
  await jump.click()
  assert.deepEqual(await selectedRange(), [true, 3, 3])
  assert.ok(await page.locator('#modal').evaluate(d => d.scrollWidth <= d.clientWidth))
  await rows.last().locator('.given').fill('<img> wrong')
  await rows.last().locator('.expected').fill('<img> wrong')
  assert.equal(await rows.locator('output:visible').count(), 0)
  assert.equal(await page.locator('#jobSummary .proof').count(), 0)
  await run.click()
  await page.waitForSelector('.case-total:not(:empty)')
  assert.match(await page.innerText('.case-total'), /2 \/ 2/)
  const fileBefore = requests.length
  const openTests = page.locator('[data-act=openExamples]')
  assert.ok(await openTests.isHidden())
  const [fileDownload] = await Promise.all([
    page.waitForEvent('download'), click('[data-act=downloadExamples]'),
  ])
  assert.equal(fileDownload.suggestedFilename(), 'word_count.tests.json')
  const downloadBytes = readFileSync(await fileDownload.path())
  const packed = JSON.parse(downloadBytes)
  assert.deepEqual(packed, { format: 'ratchet.examples.v1', tool: 'word_count',
    examples: [{ input: '雪', expected: '雪' }, { input: '<img> wrong', expected: '<img> wrong' }] })
  await fileDownload.delete()
  await rows.last().locator('[data-act=removeToolCase]').click()
  await rows.first().locator('.expected').fill('')
  assert.ok(await openTests.isHidden())
  await rows.first().locator('.given').fill('')
  const upload = async buffer => {
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), openTests.click()])
    await chooser.setFiles({ name: 'tests.json', mimeType: 'application/json', buffer })
  }
  await upload(Buffer.from(JSON.stringify({ ...packed, proof })))
  await page.waitForSelector('#jobPlan .hex-error:not(:empty)')
  assert.match(await page.innerText('#jobPlan .hex-error'), /valid JSON/)
  assert.equal(await rows.count(), 1)
  assert.ok(await run.isDisabled())
  await upload(downloadBytes)
  await rows.nth(1).waitFor()
  assert.equal(await rows.last().locator('.given').inputValue(), '<img> wrong')
  assert.equal(await rows.first().locator('.expected').inputValue(), '雪')
  assert.equal(await page.locator('#jobSummary .proof, .case-list img, .tool-case .matched').count(), 0)
  assert.ok(await page.locator('#modal').evaluate(d => d.scrollWidth <= d.clientWidth))
  assert.equal(await page.innerText('.case-total'), '')
  assert.ok(await run.isEnabled())
  assert.deepEqual(requests.slice(fileBefore), [], 'opening examples must not send data or run tools')
  console.log('PASS  mobile Rattle examples round-trip locally without copying a proof or executing a tool')
  await rows.first().locator('.given').fill('changed-binary')
  const beforeMismatch = requests.length
  await run.click()
  await page.waitForSelector('#jobPlan .hex-error:not(:empty)')
  assert.match(await page.innerText('#jobPlan .hex-error'), /executable changed/)
  assert.deepEqual(requests.slice(beforeMismatch), ['previewTool'])
  assert.equal(await rows.locator('output:visible').count(), 0)
  assert.equal(await page.locator('#jobSummary .proof').count(), 0)
  await rows.last().locator('[data-act=removeToolCase]').click()
  assert.equal(await rows.count(), 1)
  for (let i = 0; i < 5; i++) await click('[data-act=addToolCase]')
  assert.ok(await page.locator('[data-act=addToolCase]').isDisabled())
  await page.setViewportSize({ width: 1280, height: 800 })
  console.log('PASS  installed tool examples, exact outputs, binary change and mobile layout')
  await page.keyboard.press('Escape')
  await click('[data-tool=read]')
  await page.waitForFunction(() => !document.querySelector('[data-tool=read]').checked)
  await click('[data-tool=read]')
  await page.waitForFunction(() => document.querySelector('[data-tool=read]').checked)
  await click('#rail [data-id=settings]')
  await click('[data-act=probe]')
  await click('.connection [data-act=picker]')
  await page.waitForSelector('#picker #modelChoice:enabled', { state: 'attached' })
  assert.equal(await page.isVisible('#callFormat'), false)
  await page.selectOption('#picker select[name=provider]', { value: 'local' }, { force: true })
  await page.waitForSelector('#callFormat:visible')
  await click('#picker [data-choice=toolProtocol].choice-field')
  await page.getByText('OpenAI · tool_calls', { exact: true }).last().click()
  assert.equal(await page.inputValue('#picker select[name=toolProtocol]'), 'native')
  await page.keyboard.press('Escape')
  await click('[data-id=extensions]')
  await click('[data-act=patch]')
  await page.getByText('Run tests', { exact: true }).waitFor()
  await page.keyboard.press('Escape')

  messages.length = 0
  await click('#rail [data-act=new]')
  await checkExportApproval(page, click)
  await checkReceipt(page, click)
  await checkExampleReplay(page, click)
  await checkChangedPreview(page, click)
  await checkRejectedPlans(page, click)
  await checkFailedCount(page, click)
  await checkChatSwitch(page, click)
  await click('.suggestions [data-act=writeScript]')
  const code = page.locator('#jobPlan [name=script]')
  const badge = page.locator('#jobPlan .build-ok')
  const output = page.locator('#jobPlan .dry-run')
  assert.match(await code.inputValue(), /ensures \{ result ≡ eqb n 0 \}/)
  const initial = await code.inputValue()
  await click('[data-act=toggleExample]')
  assert.equal(await code.inputValue(), initial.replace('n == 0', 'n == 0 || n == 7'))
  assert.match(await page.innerText('.example-guide'), /violating the contract/)
  const brokenSource = await code.inputValue()
  const checkRepairs = page.locator('[data-act=compareFixes]')
  const comparison = page.locator('#repairChanges')
  // An old reply must not apply to a new edit, even after undo.
  let calls = 0
  const stale = async route => {
    if (route.request().postDataJSON().op !== 'compareRepair') return route.fallback()
    calls++
    await code.fill('fn run() {}')
    await code.fill(brokenSource)
    return route.fulfill({ json: { data: 'body' } })
  }
  await page.route(base + '/api', stale)
  const pending = page.waitForResponse(response => response.url() === base + '/api' &&
    response.request().postDataJSON().op === 'compareRepair')
  await checkRepairs.click()
  await (await pending).finished()
  await page.unroute(base + '/api', stale)
  assert.equal(calls, 1)
  assert.equal(await comparison.isVisible(), false)
  assert.equal(await checkRepairs.getAttribute('aria-expanded'), 'false')
  // A malformed second result must not leave the first card behind.
  const malformed = async route => {
    const req = route.request().postDataJSON()
    if (req.op !== 'compareRepair') return route.fallback()
    return route.fulfill({ json: { data: req.script.includes('result ≡ result') ? { proof } : 'body' } })
  }
  await page.route(base + '/api', malformed)
  await checkRepairs.click()
  await comparison.filter({ hasText: 'Ratchet server unavailable' }).waitFor()
  await page.unroute(base + '/api', malformed)
  assert.equal(await comparison.locator('.repair-change').count(), 0)
  assert.equal(await badge.count(), 0)
  const baseline = requests.length
  await checkRepairs.click()
  await comparison.locator('.blocked').waitFor()
  assert.equal(await checkRepairs.getAttribute('aria-expanded'), 'true')
  assert.equal(await code.inputValue(), brokenSource)
  assert.equal(await comparison.locator('.eligible del').textContent(), '− { n == 0 || n == 7 }')
  assert.equal(await comparison.locator('.eligible ins').textContent(), '+ { n == 0 }')
  assert.match(await comparison.locator('.blocked ins').textContent(), /result ≡ result/)
  assert.equal(await badge.count(), 0)
  assert.equal(await output.isVisible(), false)
  assert.ok(await comparison.evaluate(el => el.scrollWidth <= el.clientWidth))
  await checkRepairs.click()
  assert.equal(await comparison.isVisible(), false)
  await checkRepairs.click()
  assert.equal(await comparison.isVisible(), true)
  assert.deepEqual(requests.slice(baseline).filter(op => /Repair|Script|Job|plan|chat/.test(op)), ['compareRepair', 'compareRepair'])
  console.log('PASS  repair comparison sends only two read-only requests and preserves the editor')
  await click('[data-act=verifyJob]')
  const error = page.locator('#jobPlan .hex-error')
  await error.locator('.proof-failure').waitFor()
  assert.match(await error.innerText(), /Contract not proved/)
  assert.match(await error.innerText(), /Not executed/)
  assert.equal(await error.locator('code').innerText(), 'empty')
  await click('.proof-failure summary')
  assert.match(await error.innerText(), /has goals <img src=x>/)
  assert.equal(await error.locator('img').count(), 0)
  assert.equal(await badge.count(), 0)
  await click('[data-act=toggleExample]')
  assert.equal(await code.inputValue(), initial)
  assert.equal(await comparison.count(), 0)
  assert.equal(await error.textContent(), '')
  await click('[data-act=verifyJob]')
  await badge.waitFor()
  assert.match(await badge.innerText(), /Not executed/)
  await code.fill('timeout')
  await click('[data-act=verifyJob]')
  await error.locator('.proof-failure').waitFor()
  assert.match(await error.innerText(), /Verification failed/)
  assert.doesNotMatch(await error.innerText(), /Contract not proved/)
  assert.equal(await badge.count(), 0)
  for (const [script, action] of [['unexpected-output', 'verifyJob'], ['no-output-field', 'testJob']]) {
    await code.fill(script)
    await click('[data-act=' + action + ']')
    await page.locator('#jobPlan .hex-error:not(:empty)').waitFor()
    assert.equal(await badge.count(), 0)
    assert.equal(await output.isVisible(), false)
  }
  await code.fill('invalid')
  assert.equal(await page.locator('[data-act=toggleExample]').count(), 0)
  await click('[data-act=verifyJob]')
  await page.locator('#jobPlan .hex-error:not(:empty)').waitFor()
  assert.equal(await page.locator('#jobPlan .hex-error script').count(), 0)
  assert.equal(await badge.count(), 0)
  await code.fill('malformed')
  await click('[data-act=testJob]')
  await page.locator('#jobPlan .hex-error:not(:empty)').waitFor()
  assert.equal(await badge.count(), 0)
  assert.equal(await output.isVisible(), false)
  await code.fill(draft.script)
  const before = requests.length
  await click('[data-act=verifyJob]')
  await badge.waitFor()
  assert.deepEqual(requests.slice(before).filter(op => op.endsWith('Script')), ['verifyScript'])
  assert.equal(await output.isVisible(), false)
  await click('#jobPlan .build-ok')
  assert.equal(await page.innerText('.proof-info code'), proof)
  await click('[data-act=testJob]')
  await output.waitFor()
  assert.match(await badge.innerText(), /Test run/)
  assert.equal(await output.innerText(), '<em>preview</em>')
  assert.equal(await output.locator('em').count(), 0)
  await code.fill('changed')
  assert.equal(await badge.count(), 0)
  assert.equal(await output.isVisible(), false)
  await click('[data-act=scheduleCode]')
  await page.waitForSelector('#nextDates')
  assert.equal(await code.inputValue(), 'changed')
  assert.equal(await badge.count(), 0)
  await page.keyboard.press('Escape')
  console.log('PASS  settings, roles, stats, skills, proof, separate preview, safe diagnostics and edits')

  // Opening the schedule must retain the exact verified source and digest.
  await click('.suggestions [data-act=writeScript]')
  const original = '\n' + draft.script
  await code.fill(original)
  await click('[data-act=verifyJob]')
  await badge.waitFor()
  const afterProof = requests.length
  await click('[data-act=scheduleCode]')
  await page.waitForSelector('#nextDates')
  assert.equal(await code.inputValue(), original)
  assert.equal(await badge.count(), 1)
  await page.fill('#jobPlan [name=title]', 'Daily reminder')
  assert.equal(await page.textContent('#jobPlan .proof-info code'), proof)
  assert.equal(await output.isVisible(), false)
  assert.deepEqual(requests.slice(afterProof).filter(op => op.endsWith('Script')), [])
  await code.fill(original + ' ')
  assert.equal(await badge.count(), 0)
  await page.keyboard.press('Escape')
  console.log('PASS  scheduling retains the verified script and digest until a source edit')
  const compose = page.locator('#compose textarea')
  await compose.fill('Give me some code')
  await compose.press('Enter')
  const shortcut = page.locator('.snippet .check-snippet')
  await shortcut.waitFor()
  await page.waitForSelector('#compose .send[type=submit]')
  assert.equal(await shortcut.count(), 1)
  const previous = requests.length
  await page.setViewportSize({ width: 320, height: 550 })
  await click('.edit-trace > summary')
  assert.deepEqual(await page.locator('.edit-preview mark').allTextContents(), ['2', '5'])
  assert.equal(await page.locator('.edit-preview old').count(), 0)
  await click('.edit-preview summary')
  assert.deepEqual(JSON.parse(await page.innerText('.edit-preview details pre')), {
    old: '[api]\nretries=2\n<old>', input: '[api]\nretries=5\n<old>',
  })
  assert.match(await page.innerText('.edit-trace .danger'), /rejected/)
  assert.ok(await page.locator('.edit-trace').evaluate(d => d.scrollWidth <= d.clientWidth))
  await click('.edit-trace > summary')
  console.log('PASS  mobile edit trace, focused change, complete escaped strings and refusal')
  const receipt = page.locator('.ini-trace')
  const heading = receipt.locator('summary')
  await heading.focus()
  await heading.press('Enter')
  assert.deepEqual(await receipt.locator('dd').allTextContents(), ['[payments]', 'timeout'])
  assert.deepEqual(await receipt.locator('code').allTextContents(), ['20', '45'])
  assert.equal(await receipt.locator('.proof').count(), 0)
  assert.ok(await receipt.evaluate(d => d.scrollWidth <= d.clientWidth))
  assert.equal(requests.slice(previous).includes('chat'), false)
  await heading.press('Enter')
  console.log('PASS  keyboard inspection of a scoped INI edit on mobile')
  await click('.csv-trace summary')
  assert.equal(await page.textContent('.csv-receipt bdi'), 'total.txt')
  assert.ok(await page.locator('.csv-trace').evaluate(d => d.scrollWidth <= d.clientWidth))
  await click('[data-act=editCsv]')
  assert.equal(await page.inputValue('#csvQuery [name=filter]'), 'price=10')
  await page.fill('#csvQuery [name=filter]', 'type=tools')
  await click('#csvQuery .primary')
  assert.equal(await compose.inputValue(), '/sum_csv inventory.csv price type=tools')
  assert.equal(requests.slice(previous).includes('chat'), false)
  await compose.fill('Keep this draft')
  const beforeSnippet = requests.length
  for (const width of [1280, 320]) {
    await page.setViewportSize({ width, height: 680 })
    const saveSkill = page.locator('.user [data-act=skillFromMessage]').last()
    await saveSkill.click()
    assert.equal(await page.inputValue('#saveSkill textarea'), 'Give me some code')
    assert.equal(await page.inputValue('#saveSkill [name=id]'), '')
    await page.fill('#saveSkill [name=id]', 'sample')
    await click('#saveSkill .primary')
    assert.match(await page.textContent('#toast'), /Name is already taken/)
    await page.fill('#saveSkill [name=id]', 'another')
    await page.fill('#saveSkill textarea', 'Ж'.repeat(4100))
    await click('#saveSkill .primary')
    assert.match(await page.textContent('#toast'), /Instruction exceeds/)
    assert.equal(requests.slice(beforeSnippet).includes('saveSkill'), false)
    await page.keyboard.press('Escape')
    assert.equal(await compose.inputValue(), 'Keep this draft')
    await shortcut.click()
    assert.equal(await code.inputValue(), snippet)
    assert.equal(await badge.count(), 0)
    assert.equal(await page.locator('dialog img').count(), 0)
    await page.keyboard.press('Escape')
    assert.equal(await compose.inputValue(), 'Keep this draft')
    assert.ok(await shortcut.evaluate(el => el.getBoundingClientRect().right <= innerWidth))
  }
  await page.locator('.user [data-act=skillFromMessage]').last().click()
  await page.fill('#saveSkill [name=id]', 'repeat')
  await page.fill('#saveSkill textarea', 'Analyze the file')
  await click('#saveSkill .primary')
  await page.waitForSelector('#modal', { state: 'hidden' })
  await click('[data-act=quickCommands]')
  await click('.saved-commands [data-act=applySkill][data-id=repeat]')
  await page.waitForFunction(() => document.querySelector('#compose textarea').value.includes('Analyze the file'))
  assert.equal(await compose.inputValue(), 'Skill · repeat\nAnalyze the file\n\nKeep this draft')
  await compose.fill('Keep this draft')
  assert.equal(requests.slice(beforeSnippet).filter(op => op === 'saveSkill').length, 1)
  console.log('PASS  save a chat request as a skill, reject collisions and reuse without sending')
  assert.deepEqual(requests.slice(beforeSnippet).filter(op => op.endsWith('Script')), [])
  await shortcut.click()
  const checkRequest = page.waitForRequest(r => r.method() === 'POST' && r.postDataJSON().op === 'verifyScript')
  await click('[data-act=verifyJob]')
  assert.equal((await checkRequest).postDataJSON().script, snippet)
  await badge.waitFor()
  assert.equal(await output.isVisible(), false)
  await page.keyboard.press('Escape')
  assert.deepEqual(requests.slice(beforeSnippet).filter(op => op.endsWith('Script')), ['verifyScript'])
  console.log('PASS  Rattle snippets open in one step without executing or losing the chat draft')
  await page.setViewportSize({ width: 1280, height: 800 })
  await compose.fill('')
  messages.length = 0
  await click('#rail [data-act=new]')
  await page.setViewportSize({ width: 320, height: 680 })
  // Check all shipped languages and leave Russian selected for the repair flow.
  const locales = readdirSync('web/locales').filter(file => file.endsWith('.json')).map(file => file.slice(0, -5))
  for (const lang of ['en', ...locales.filter(code => code !== 'ru'), 'ru']) {
    if (lang !== 'en') {
      await click('#top .language')
      await click('[data-language=' + lang + ']')
      await page.waitForSelector('html[lang=' + lang + ']')
    }
    await page.locator('.suggestions .verify-link').waitFor()
    for (const height of [550, 680]) {
      await page.setViewportSize({ width: 320, height })
      const visible = await page.locator('.suggestions').evaluate(group => {
        const feed = document.querySelector('#feed').getBoundingClientRect()
        return [...group.querySelectorAll('button')].every(button => {
          const rect = button.getBoundingClientRect()
          return rect.left >= 0 && rect.right <= innerWidth && rect.top >= feed.top && rect.bottom <= feed.bottom
        })
      })
      assert.ok(visible, lang + ' new chat actions must fit above the composer at 320x' + height)
    }
  }
  console.log('PASS  new chat actions fit at 320x550 and 320x680 in every language')
  await click('.suggestions [data-act=writeScript]')
  await click('[data-act=toggleExample]')
  await checkRepairs.click()
  await comparison.locator('.blocked').waitFor()
  assert.match(await comparison.innerText(), /допускает любой результат/)
  assert.ok(await comparison.locator('code').evaluateAll(nodes => nodes.length === 2 &&
    nodes.every(node => node.scrollWidth <= node.clientWidth)))
  await click('[data-act=verifyJob]')
  await error.locator('.proof-failure').waitFor()
  assert.match(await error.innerText(), /Контракт не доказан/)
  await click('.proof-failure summary')
  assert.equal(await badge.count(), 0)
  assert.ok(await page.locator('#jobPlan').evaluate(el => el.scrollWidth <= el.clientWidth))
  await click('[data-act=toggleExample]')
  await click('[data-act=verifyJob]')
  await badge.waitFor()
  assert.match(await badge.innerText(), /Без запуска/)
  assert.ok(await badge.evaluate(el => el.scrollWidth <= el.clientWidth))
  await page.keyboard.press('Escape')
  console.log('PASS  contract failure, recovery, diagnostics and valid receipts at 320px')
  report([...coverage, ...await page.coverage.stopJSCoverage()])
}

// V8 gives offsets in UTF-16 code units. Count the union across navigations,
// including application modules that did not load at all in the denominator.
function report(entries) {
  let total = 0, used = 0
  for (const file of readdirSync('frontend').filter(f => /^\w+\.ts$/.test(f))) {
    const name = file.replace(/\.ts$/, '.js')
    const source = readFileSync('web/' + name, 'utf8')
    const hits = new Uint8Array(source.length)
    for (const entry of entries.filter(e => e.url === base + '/' + name)) {
      assert.equal(entry.source, source)
      // A loaded module covers the outer range. Nested functions and untaken
      // branches override that range, including when their count is zero.
      const runs = new Uint8Array(source.length)
      const ranges = entry.functions.flatMap(f => f.ranges)
        .sort((a, b) => a.startOffset - b.startOffset || b.endOffset - a.endOffset)
      for (const { startOffset, endOffset, count } of ranges)
        runs.fill(Number(count > 0), startOffset, endOffset)
      for (let i = 0; i < runs.length; ++i) hits[i] |= runs[i]
    }
    const covered = hits.reduce((n, hit) => n + hit, 0)
    total += hits.length
    used += covered
    console.log(file.padEnd(16), (100 * covered / hits.length).toFixed(1) + '%')
  }
  console.log('Browser coverage', (100 * used / total).toFixed(1) + '%')
  assert.ok(used / total >= 0.85, 'Browser coverage must reach 85%')
}

await testComposer(base, account, { setup, check, checkpoint })
