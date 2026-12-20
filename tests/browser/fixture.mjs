import assert from 'node:assert/strict'

const base = 'http://127.0.0.1:7341'
const proof = 'abcdef01'.repeat(8)
const account = { username: 'admin', password: 'test-password' }
const admin = { username: account.username, tenant: 'default', role: 'admin', authenticated: false }
const state = {
  database: 'postgresql', files: ['inventory.csv', 'readme.txt'], skills: ['sample', ...Array.from({ length: 48 }, (_, i) => 'review_' + (i + 1))], jobs: [], history: [], custom: ['word_count'],
  config: { provider: 'mlx', model: 'local', tools: 'read,list,skill,recall', steps: '12' },
  runGuards: { 'task-1': 'c'.repeat(32), 'receipt-test': 'e'.repeat(32) },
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

const savedQueries = {
  stock_query: '/select_csv inventory.csv sku type=tools,qty>=2',
  repeat: 'Analyze the file',
  weekly_lines: '/count blank logs/Смена 08.txt',
}

function respond(req) {
  switch (req.op) {
    case 'me': return admin
    case 'login': admin.authenticated = true; return true
    case 'autoLocal': return true
    case 'state': return state
    case 'messages': return messages
    case 'models': return ['local', ...Array.from({ length: 10 }, (_, n) => 'm' + n)]
    case 'localTask': return false
    case 'skillReports': return ''
    case 'inspectReportSkill': return null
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
      } else if (req.input === 'Count a workspace file') {
        const path = 'folder/' + 'список_'.repeat(12) + 'смена.log'
        messages.push({ role: 'action', content: JSON.stringify({ tool: 'read', path }) },
          { role: 'observation', content: '2' },
          { role: 'count_receipt', content: JSON.stringify({ path, unit: 'nonblank', bytes: 2241, count: 2 }) },
          { role: 'assistant', content: '2' })
      } else if (/^Review (non)?blank lines$/.test(req.input)) {
        const blank = req.input === 'Review blank lines'
        messages.push({ role: 'plan', content: JSON.stringify({
          ...draft, kind: 'tool', token: 'trial', title: 'lines', outputCheck: 'input',
          measurement: blank ? 'blank' : 'nonblank', example: 'a\n \nb', sample: blank ? '1' : '2',
          script: 'fn transform(s: &str) -> String { s.lines().filter(|l| ' + (blank ? '' : '!') + 'l.trim().is_empty()).count().to_string() }',
        }) })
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
    case 'editJob': {
      const { base, ...changes } = req
      assert.equal(base.title, state.jobs[0].title)
      assert.equal(base.script, state.jobs[0].script)
      Object.assign(state.jobs[0], changes)
      return true
    }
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
    case 'toolSource': {
      const script = 'fn transform(input: &str) -> String { input.to_string() }'
      return req.view === 'inspector' ? { script, receipt: '7'.repeat(64) } : script
    }
    case 'verifyTool': return { proof, output: '' }
    case 'previewTool': return { proof: req.input === 'changed-binary' ? 'a'.repeat(64) : proof, output: req.input }
    case 'skill': return Object.hasOwn(savedQueries, req.id) ? savedQueries[req.id] : 'Example instruction'
    case 'deleteSkill':
      assert.equal(req.id, 'review_24')
      assert.equal(req.base, 'Example instruction')
      state.skills.splice(state.skills.indexOf(req.id), 1)
      return true
    case 'saveSkill':
      assert.equal(req.base, '')
      assert.ok(Object.hasOwn(savedQueries, req.id))
      assert.equal(req.input, savedQueries[req.id])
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

export {
  base, state, account, coverage, checkpoint, setup, messages, requests, proof, snippet, draft,
  refusal, exactExample, exactOutput, exportName,
}
