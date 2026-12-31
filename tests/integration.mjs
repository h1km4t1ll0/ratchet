// Run only against the isolated service created by scripts/test.
import { testCustom, testToolRepair, testCustomUI, proofTimeout } from './custom.mjs'
import { testMemory, testLoop, testShortRecall, testSkillEditors, testQuerySkill, testSettingUI } from './resilience.mjs'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { testDirectCounts, testCountUI, testCountSkill } from './integration/file-counts.mjs'
import { testWorkspace } from './integration/workspace.mjs'
import { testJobs } from './integration/jobs.mjs'
import { testConcurrentEdit, testEditorRecovery } from './integration/edits.mjs'
import { testPlans } from './integration/plans.mjs'
import { testPermissions } from './integration/permissions.mjs'
import { testPromotion } from './integration/promotion.mjs'

let url = process.env.TEST_API
if (!url || !url.startsWith('http://127.0.0.1:')) throw Error('Run scripts/test')
const password = randomBytes(22).toString('hex')
const suffix = randomBytes(4).toString('hex')
// A single draft can make three attempts, each with a fresh Rattle proof.
function timeout(op) {
  if (op === 'chat' || op === 'plan') return 3 * proofTimeout
  return ['verifyScript', 'previewScript', 'testScript', 'tryTool', 'verifyTool', 'previewTool', 'createJob', 'editJob', 'decidePlan', 'runJob'].includes(op) ? proofTimeout : 45000
}
function client() {
  let session = ''
  return async (op, args = {}) => {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'X-Ratchet': '1', 'Content-Type': 'application/json', Cookie: session },
      body: JSON.stringify({ op, ...args }),
      signal: AbortSignal.timeout(timeout(op)),
    })
    const cookie = res.headers.get('set-cookie')
    if (cookie) {
      assert.match(cookie, /HttpOnly/)
      assert.match(cookie, /SameSite=Strict/)
      session = cookie.split(';')[0]
    }
    const result = res.headers.get('content-type')?.includes('application/x-ndjson')
      ? JSON.parse((await res.text()).trim().split('\n').at(-1))
      : await res.json()
    if (!res.ok || result.error) throw Error(result.error || res.status)
    return result.data
  }
}
const root = client(),
  other = client(),
  reader = client(),
  operator = client()
const credentials = { username: 'root', password }
assert.equal((await root('me')).setup, true)
await assert.rejects(root('state'), /AUTH/)
await root('bootstrap', credentials)
assert.deepEqual((await root('state')).mcpServers, [])
const referenceCheckout = process.env.RATCHET_COMPARE_REFERENCE || process.env.RATCHET_COMPARE_OUROBOROS
if (referenceCheckout) {
  const { comparePreflight } = await import('./compare.mjs')
  await comparePreflight(root, referenceCheckout)
}
await assert.rejects(root('bootstrap', credentials))
assert.equal((await root('me')).role, 'admin')
await root('createTenant', { tenant: 'team', ...credentials })
await other('login', { tenant: 'team', ...credentials })
for (const role of ['operator', 'viewer']) {
  await root('addMember', { username: role, password, role })
  await (role === 'operator' ? operator : reader)('login', { username: role, password })
}
assert.equal((await root('members')).members.length, 3)
const { testPersonal } = await import('./integration/personal.mjs')
await testPersonal(root, other, operator, client())
await assert.rejects(reader('chat', { input: '/list' }))
await assert.rejects(operator('memory', { input: 'bad' }))
await assert.rejects(operator('approve', { id: '1' }))
for (const op of ['connection', 'limits', 'models', 'autoLocal', 'permissions']) {
  await assert.rejects(operator(op, { provider: 'mlx', steps: '3' }), /Insufficient/)
}
await assert.rejects(root('models', { provider: 'openai' }), /API key/)
await assert.rejects(root('models', { provider: 'unknown' }), /provider/)
if (process.env.RATCHET_TEST_MLX === '1') {
  assert.equal((await root('autoLocal')).provider, 'mlx')
  assert.deepEqual(await root('models', { provider: 'mlx' }), ['Qwen3.8-27B · MLX'])
}
for (const [provider, model, levels] of [
  ['mlx', '', ['off', 'low', 'medium', 'xhigh']],
  ['local', 'Muse-Glimmer-1.5-30B', ['low', 'medium', 'high', 'xhigh']],
  ['local', 'another-model', []],
]) {
  await root('connection', { provider, model, token: '' })
  const config = (await root('state')).config
  assert.deepEqual(config.efforts, levels)
  assert.equal(config.canPropose, true)
}
await root('connection', { provider: 'offline', model: '', token: '' })
await root('limits', { steps: '17' })
await root('permissions', { tools: 'read,search' })
const preserved = await root('autoLocal')
assert.equal(preserved.provider, 'offline')
assert.equal(preserved.canPropose, false)
assert.equal(preserved.tools, 'read,search')
assert.equal(preserved.steps, '17')
console.log('PASS  model discovery, explicit offline mode and independent settings')
await testDirectCounts(root, operator, other, reader)
if (process.env.RATCHET_TEST_UI === '1') {
  const { withChat } = await import('./composer.mjs')
  await withChat(url, { username: 'operator', password }, testCountUI)
  await root('permissions', { tools: 'read,search,skill' })
  try {
    await withChat(url, credentials, (page, click) => testCountSkill(page, click, root))
  } finally {
    await root('permissions', { tools: 'read,search' })
  }
}
await assert.rejects(other('createTenant', { tenant: 'third', ...credentials }))
await assert.rejects(operator('changeRole', { username: 'viewer', role: 'admin' }))
await assert.rejects(root('changeRole', { username: 'root', role: 'viewer' }))
await assert.rejects(other('changeRole', { username: 'viewer', role: 'admin' }))
await root('changeRole', { username: 'viewer', role: 'operator' })
await assert.rejects(reader('state'), /AUTH/)
await reader('login', { username: 'viewer', password })
assert.equal((await reader('me')).role, 'operator')
assert.equal((await root('members')).members.find((u) => u.username === 'viewer').sessions, 1)
await root('revokeSessions', { username: 'viewer' })
await assert.rejects(reader('state'), /AUTH/)
await reader('login', { username: 'viewer', password })
await root('removeMember', { username: 'viewer' })
await assert.rejects(reader('state'), /AUTH/)
console.log('PASS  password sessions, tenant provisioning, roles, revocation')
const tools = 'read,list,write,edit,search,recall,remember,skill,delegate'
const cfg = { provider: 'relay', model: '', steps: '8', token: '', tools }
await root('config', cfg)
await testMemory(root, operator, other)
await testShortRecall(root)
await root('memory', { input: 'Checking projects in Rattle\n!Local build' })
assert.match(await root('recall', { input: 'projects' }), /Rattle/)
const repeated = '!pinned note\n'.repeat(8) + 'unique relevant note'
await root('memory', { input: repeated })
assert.equal(await root('recall', { input: 'unique relevant note' }), '!pinned note\nunique relevant note\n')
assert.equal((await root('state')).memory, repeated)
await root('memory', { input: 'first' })
await root('chat', { input: '/remember second' })
await root('chat', { input: '/remember third' })
assert.equal((await root('state')).memory, 'first\nsecond\nthird\n')
const full = ('x'.repeat(4095) + '\n').repeat(15) + 'y'.repeat(4094)
await root('memory', { input: full })
await assert.rejects(root('chat', { input: '/remember z' }), /64 KiB/)
assert.equal((await root('state')).memory, full)
await root('memory', { input: '' })
console.log('PASS  unique recall results, note boundaries, memory byte limit')
assert.equal((await other('state')).memory, '')
await root('saveSkill', { id: 'check', input: 'Review changes' })
const name = { id: 'stale_skill' }
const originalText = '🌱 Check this change\n'
const nextText = 'New version'
await root('saveSkill', { ...name, input: originalText })
await assert.rejects(root('saveSkill', { ...name, input: 'collision' }), /already changed/)
await assert.rejects(operator('saveSkill', { ...name, base: originalText, input: nextText }), /Insufficient/)
await assert.rejects(operator('deleteSkill', { ...name, base: originalText }), /Insufficient/)
await assert.rejects(root('saveSkill', { ...name, base: originalText.trimEnd(), input: 'stale' }), /already changed/)
await root('saveSkill', { ...name, base: originalText, input: nextText })
for (const op of ['saveSkill', 'deleteSkill']) {
  await assert.rejects(root(op, { ...name, base: originalText, input: 'stale' }), /already changed/)
  await assert.rejects(root(op, { ...name, base: 123, input: 'wrong base' }))
}
await assert.rejects(root('deleteSkill', name), /already changed/)
await assert.rejects(root('saveSkill', { ...name, base: nextText, input: ' \n ' }), /nonempty/)
assert.equal(await root('skill', name), nextText)
const maxSkill = 'é'.repeat(4096)
await root('saveSkill', { ...name, base: nextText, input: maxSkill })
await assert.rejects(root('saveSkill', { ...name, base: maxSkill, input: maxSkill + 'a' }), /8 KB/)
assert.equal(await root('skill', name), maxSkill)
await root('deleteSkill', { ...name, base: maxSkill })
await assert.rejects(root('deleteSkill', name), /already changed/)
await assert.rejects(root('saveSkill', { ...name, base: maxSkill, input: 'obsolete' }), /already changed/)
await assert.rejects(root('skill', name), /missing record/)
console.log('PASS  skill collisions, exact edit bases, stale deletes, roles and UTF-8 byte limit')
assert.equal(await root('chat', { input: '/skill check' }), 'Review changes')
await assert.rejects(other('skill', { id: 'check' }))
await assert.rejects(operator('chat', { input: '/write denied.txt abc' }))
await assert.rejects(root('chat', { input: '/read ../secrets' }))
await assert.rejects(root('chat', { input: '/read link' }))
await assert.rejects(root('chat', { input: '/read /proc/self/mem' }))
await root('chat', { input: '/write text.txt HELLO' })
await testWorkspace(root, other, operator, tools)
const scripts = await testJobs(root, other, operator, cfg)

async function drive(op, args, reply, allow = false, tool = 'write') {
  let approvedSteps = 0
  let done = false,
    previous = '',
    count = 0,
    result,
    error
  const task = root(op, args)
    .then(
      (x) => {
        result = x
      },
      (e) => {
        error = e
      },
    )
    .finally(() => (done = true))
  const deadline = Date.now() + timeout(op)
  while (!done && Date.now() < deadline) {
    const approval = await root('approval')
    if (approval) {
      assert.equal(approval.tool, Array.isArray(tool) ? tool[approvedSteps++] : tool)
      if (tool === 'propose') assert.equal(approval.path, 'memory')
      const grant = typeof allow === 'function' ? allow(approval) : allow
      await root(grant ? 'approve' : 'deny', { id: approval.id })
      await assert.rejects(root('approve', { id: approval.id }))
    }
    const req = await root('request')
    if (req && req.id !== previous) {
      previous = req.id
      try {
        const input = await reply(req.messages, count++)
        await root('answer', { id: req.id, input })
      } catch (cause) {
        if (!done) await root('stop')
        await task
        throw cause
      }
    }
    await delay(38)
  }
  if (!done) await root('stop')
  await task
  if (error) throw error
  if (Array.isArray(tool)) assert.equal(approvedSteps, tool.length)
  return result
}

await testLoop(root, drive, cfg)
await testCustom(root, other, operator, drive)
await testToolRepair(root, drive)
const { testChatLimits } = await import('./integration/limits.mjs')
await testChatLimits(root, other, operator, cfg, drive)
const { testDurations } = await import('./integration/durations.mjs')
await testDurations(root, cfg)
const { testRuleBoundaries } = await import('./integration/rule-boundaries.mjs')
await testRuleBoundaries(root, cfg)
const { testMeasures } = await import('./measure.mjs')
await testMeasures(root, drive)
const { testCountScope, testLineCounts, testNamedCounts } = await import('./integration/count-scope.mjs')
await testCountScope(root, drive)
await testLineCounts(root, drive)
await testNamedCounts(root, drive)
if (process.env.RATCHET_TEST_LOCAL_COUNTS === '1') {
  const { testLocalCounts } = await import('./live/counts.mjs')
  await testLocalCounts(root, drive)
}
const { testIncompleteDrafts } = await import('./drafts.mjs')
await testIncompleteDrafts(root, drive, scripts.contract)
if (process.env.RATCHET_TEST_UI === '1') {
  const { withChat } = await import('./composer.mjs')
  const { testLimitUI } = await import('./integration/limit-ui.mjs')
  await testLimitUI(url, credentials, root, cfg)
  await withChat(url, credentials, (page, click) => testCustomUI(page, click, root))
  await withChat(url, credentials, (page, click) => testSkillEditors(page, click, root))
  await withChat(url, credentials, (page, click) => testQuerySkill(page, click, root))
  await withChat(url, credentials, (page, click) => testSettingUI(page, click, root))
  const { testManualRun } = await import('./integration/manual.mjs')
  await testManualRun(url, credentials, root, cfg)
  const { testPackingUI } = await import('./integration/packing-ui.mjs')
  await testPackingUI(url, credentials, root, cfg)
  const { testQuantityUI } = await import('./integration/quantity-ui.mjs')
  await testQuantityUI(url, credentials, root, cfg)
  const { testReportOrigin } = await import('./integration/report-origin.mjs')
  await testReportOrigin(url, credentials, root, other, operator, cfg)
  const { testInspectorOrigin } = await import('./integration/inspector-origin.mjs')
  await testInspectorOrigin(url, credentials, root, other, operator, cfg)
  const { testSkillReports } = await import('./integration/skill-reports.mjs')
  await testSkillReports(url, credentials, root, other, operator, cfg)
  const { testToolRemoval } = await import('./integration/revoke-tool.mjs')
  await testToolRemoval(url, credentials, root, other, operator, cfg)
  const { testEventInput } = await import('./integration/event-input.mjs')
  await testEventInput(url, credentials, root, cfg)
  await testEditorRecovery(url, credentials, root)
  const { testWeeklyEditor, testLeapPreview } = await import('./integration/calendar.mjs')
  await testWeeklyEditor(url, credentials, root)
  await testLeapPreview(url, credentials, root)
}
const { testFinalTurn } = await import('./integration/reports.mjs')
await testFinalTurn(root, cfg, drive)
await testPlans(root, other, operator, drive, scripts)
const second = client()
await second('login', credentials)
await testConcurrentEdit(root, second)
if (process.env.RATCHET_TEST_COMPUTER === '1') {
  const { testComputer } = await import('./computer.mjs')
  await testComputer(root, other, operator, drive)
}
await testPermissions(root, operator, drive, cfg, scripts.job)
const acceptedCases = await testPromotion(root, other, operator, drive, cfg)
if (process.env.RATCHET_TEST_MLX === '1') {
  const phrase = 'North star ' + randomBytes(3).toString('hex')
  await root('chat', { input: '/write note.txt Test phrase: ' + phrase })
  await root('config', { ...cfg, provider: 'mlx', tools: 'read,list,recall,search,skill' })
  const id = 'mlx'
  const answer = await root('chat', {
    id,
    input: 'Use read on note.txt and return only the phrase after the colon.',
  })
  const trace = await root('messages', { id })
  assert.ok(trace.some((x) => x.role === 'action' && JSON.parse(x.content).tool === 'read'))
  assert.equal(answer, phrase)
  const short = await root('chat', { id: 'effort', input: 'Reply with only the word OK.', effort: 'low' })
  assert.match(short.trim(), /^OK[.!]?$/i)
  const usage = (await root('stats')).usage
  assert.ok(usage.count >= 2 && usage.tokens > 0 && usage.failed === 0)
  if (process.env.RATCHET_TEST_UI === '1') {
    const { testComposer } = await import('./composer.mjs')
    for (const index of ['1', '0']) await root('deleteCase', { id: index, original: acceptedCases[index] })
    await testComposer(url, credentials)
  }
  console.log('PASS  local MLX inference, tool call, observation, exact answer, usage metrics')
}
if (process.env.RATCHET_TEST_MUSE === '1') {
  const { testMuse, testReceiptUI } = await import('./muse.mjs')
  await testMuse(root, drive)
  if (process.env.RATCHET_TEST_UI === '1') {
    const { withChat } = await import('./composer.mjs')
    await withChat(url, credentials, page => testReceiptUI(page, root))
  }
}
const { testToolRestart } = await import('./integration/tool-restart.mjs')
await testToolRestart(root, cfg, url, endpoint => { url = endpoint })
const { testPacking } = await import('./integration/packing.mjs')
await testPacking(root, other, operator, cfg, url, endpoint => { url = endpoint })
const { testQuantityFiles } = await import('./integration/quantity-files.mjs')
await testQuantityFiles(root, other, operator, cfg, url, endpoint => { url = endpoint })
const { testLocalReports } = await import('./integration/local-reports.mjs')
await testLocalReports(root, other, operator, cfg, url, endpoint => { url = endpoint })
await root('password', { current: password, password: password + suffix })
await assert.rejects(root('state'), /AUTH/)
await root('login', { username: 'root', password: password + suffix })
await root('logout')
await assert.rejects(root('state'), /AUTH/)
console.log(
  'PASS  regression rejection, two-round promotion, holdout separation, rollback, statistics, password rotation',
)
