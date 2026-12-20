// Run only against the isolated service created by scripts/test.
import { testCustom, testToolRepair, testCustomUI, proofTimeout } from './custom.mjs'
import { testMemory, testLoop, testShortRecall, testSkillEditors, testQuerySkill, testSettingUI } from './resilience.mjs'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, unlinkSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'

const url = process.env.TEST_API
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
if (process.env.RATCHET_COMPARE_OUROBOROS) {
  const { comparePreflight } = await import('./compare.mjs')
  await comparePreflight(root, process.env.RATCHET_COMPARE_OUROBOROS)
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
const { testProject } = await import("./project.mjs")
await testProject(root, other, operator, tools)
assert.equal(await root('chat', { input: '/list .' }), await root('chat', { input: '/list' }))
for (const path of ['..', '.hidden', '/', 'link']) {
  await assert.rejects(root('chat', { input: '/list ' + path }))
}
assert.equal(await root('chat', { input: '/search text.txt hello' }), '1: HELLO\n')
assert.match(process.env.RATCHET_WORK, /\/build\/test_[0-9a-f]{16}\/workspace$/)
const tempLog = process.env.RATCHET_WORK + '/service.log'
const log = input => writeFileSync(tempLog, input)
log('routine entry\n'.repeat(6500) + 'INC-2049 restored\n')
assert.equal(await operator('chat', { input: '/search service.log inc-2049' }), '6501: INC-2049 restored\n')
await assert.rejects(root('chat', { input: '/read service.log' }), /65536/)
assert.match(await root('chat', { input: '/search service.log routine' }), /truncated at line/)
await assert.rejects(root('chat', { input: '/search link secret' }), /link/)
await assert.rejects(other('chat', { input: '/search service.log inc' }))
log('é'.repeat(2097152) + 'x')
await assert.rejects(root('chat', { input: '/search service.log x' }), /4 MiB/)
unlinkSync(tempLog)
console.log('PASS  bounded local log search beyond the read window and across tenants')
const table = process.env.RATCHET_WORK + '/ledger.csv'
const tableQuery = input => operator('chat', { input })
writeFileSync(table, '\uFEFFid,status,price,age\r\nA,paid,1830,14\r\nB,void,740,5\r\nC,paid,207,15\r\nD,paid,1500,2\r\n')
assert.equal(await tableQuery('/sum_csv ledger.csv price status=paid'), '3537')
assert.equal(await tableQuery('/sum_csv ledger.csv price'), '4277')
assert.equal(await tableQuery('/sum_csv ledger.csv price status=other'), '0')
assert.equal(await tableQuery('/select_csv ledger.csv id status=paid,age<=14'), 'A,D')
assert.equal(await tableQuery('/select_csv ledger.csv id age>=14'), 'A,C')
assert.equal(await tableQuery('/select_csv ledger.csv id paid AND age <= 14'), 'A,D')
assert.equal(await tableQuery('/sum_csv ledger.csv price age>=2 AND paid'), '3537')
await assert.rejects(tableQuery('/select_csv ledger.csv id unknown'), /Specify column/)
assert.equal(await tableQuery('/select_csv ledger.csv id age<14'), 'B,D')
assert.equal(await tableQuery('/select_csv ledger.csv id age > 14'), 'C')
assert.equal(await tableQuery('/sum_csv ledger.csv price paid AND age < 14'), '1500')
assert.equal(await tableQuery('/select_csv ledger.csv id age>2,age<15'), 'A,B')
assert.equal(await tableQuery('/select_csv ledger.csv id age>14,age<15'), 'No results')
for (const invalid of ['age<', 'age>bad', 'age<-1', 'age<1.5', 'age<<12', 'age<>12', 'age>18446744073709551616'])
  await assert.rejects(tableQuery('/select_csv ledger.csv id ' + invalid), /integer/)
await assert.rejects(tableQuery('/select_csv ledger.csv id unknown<2'), /Unknown CSV/)
await assert.rejects(tableQuery('/select_csv ledger.csv id ' + Array(17).fill('age<20').join(',')), /up to 16/)
assert.equal(await tableQuery('/select_csv ledger.csv id age<=14,age>=14'), 'A')
await assert.rejects(tableQuery('/select_csv ledger.csv id missing=yes'), /Unknown CSV/)
await assert.rejects(tableQuery('/select_csv ledger.csv id age<=bad'), /integer/)
await assert.rejects(tableQuery('/sum_csv link price'), /link/)
await assert.rejects(other('chat', { input: '/sum_csv ledger.csv price' }))
await root('permissions', { tools: 'search' })
await assert.rejects(tableQuery('/sum_csv ledger.csv price'), /disabled/)
await assert.rejects(tableQuery('/select_csv ledger.csv id age<8'), /disabled/)
await assert.rejects(tableQuery('/select_csv ledger.csv id'), /disabled/)
await root('permissions', { tools })
for (const [csv, reason] of [
  ['price\n18446744073709551615\n1', /overflow/],
  ['price\n1\n-2', /integer/],
  ['price\n"1"', /quoted/],
  ['price,price\n1,2', /unique/],
  ['price\n42,1', /field count/],
]) {
  writeFileSync(table, csv)
  await assert.rejects(tableQuery('/sum_csv ledger.csv price'), reason)
}
writeFileSync(table, 'id,status,price\nA,open,3\nopen,closed,6')
await assert.rejects(tableQuery('/select_csv ledger.csv id open'), /Ambiguous/)
assert.equal(await tableQuery('/select_csv ledger.csv id status=open'), 'A')
writeFileSync(table, 'id,value\nzero,0\none,1\nmax,18446744073709551615')
assert.equal(await tableQuery('/select_csv ledger.csv id value<0'), 'No results')
assert.equal(await tableQuery('/select_csv ledger.csv id value>18446744073709551615'), 'No results')
assert.equal(await tableQuery('/select_csv ledger.csv id value>0'), 'one,max')
assert.equal(await tableQuery('/select_csv ledger.csv id value<18446744073709551615'), 'zero,one')
writeFileSync(table, 'id,value\nfirst,3\nsecond,not-a-number')
await assert.rejects(tableQuery('/select_csv ledger.csv id id=first,value>2'), /integer/)
writeFileSync(table, 'id,note\nfirst,a<b\nsecond,x>y=z')
assert.equal(await tableQuery('/select_csv ledger.csv id note=a<b'), 'first')
assert.equal(await tableQuery('/select_csv ledger.csv id note=x>y=z'), 'second')
unlinkSync(table)
console.log('PASS  exact CSV totals, strict and inclusive ranges, malformed rows, overflow and read permission')

// Independently check all four comparisons at unsigned boundaries and at
// the points where a 32-bit integer or a JavaScript Number loses precision.
{
  const bounds = [0n, 1n, 2n, 13n, 14n, 2n ** 32n - 1n, 2n ** 32n, 2n ** 53n - 1n,
    2n ** 53n, 2n ** 53n + 1n, 2n ** 64n - 2n, 2n ** 64n - 1n]
  const rows = [...bounds, ...bounds.toReversed()].map((stock, i) => ({
    stock, item: 'P' + (537 - i * 7), region: i % 2 ? 'X' : 'Y', price: 1n + BigInt(i * 11),
  }))
  const records = rows.map(r => [r.item, r.stock, r.region, r.price].join(','))
  const csv = ['item,stock,region,price', ...records, ''].join('\r\n')
  writeFileSync(table, csv, { flag: 'wx' })
  const comparisons = {
    '<': (a, b) => a < b, '<=': (a, b) => a <= b, '>': (a, b) => a > b, '>=': (a, b) => a >= b,
  }
  for (const bound of bounds) {
    for (const [sign, matches] of Object.entries(comparisons)) {
      for (const [region, filter] of [['X', `region=X,stock${sign}${bound}`], ['Y', `stock ${sign} ${bound} AND Y`]]) {
        const selected = rows.filter(r => r.region === region && matches(r.stock, bound))
        const codes = selected.map(r => r.item).join(',') || 'No results'
        const total = selected.reduce((sum, r) => sum + r.price, 0n)
        assert.equal(await tableQuery('/select_csv ledger.csv item ' + filter), codes, filter)
        assert.equal(await tableQuery('/sum_csv ledger.csv price ' + filter), String(total), filter)
      }
    }
  }
  assert.equal(readFileSync(table, 'utf8'), csv)
  unlinkSync(table)
  console.log('PASS  CSV selections and totals match a BigInt reference across 192 boundary queries')
}

assert.equal(await operator('chat', { input: '/read text.txt' }), 'HELLO')
await assert.rejects(other('chat', { input: '/read text.txt' }))
assert.ok((await root('state')).sessions.length)
assert.equal((await other('state')).skills.length, 0)
await root('schedule', { id: 'check', minutes: '60', input: '/evolve' })
assert.equal((await root('state')).jobs.length, 1)
await root('unschedule', { id: 'check' })
const job = {
  id: 'test-job',
  title: 'Report',
  cron: '15 9 * * 1-5',
  offset: '330',
  script: 'fn run() {\n    hex::post("Check");\n}',
}
const upcoming = await root('cronPreview', job)
assert.equal(upcoming.length, 3)
for (const [i, t] of upcoming.entries()) {
  const day = new Date(t)
  assert.ok(t > (upcoming[i - 1] || 0))
  assert.ok(day.getUTCDay() >= 1 && day.getUTCDay() <= 5)
  assert.equal(day.toISOString().slice(11, 19), '03:45:00')
}
for (const cron of ['0 0 31 2 *', '*/0 * * * *', '0 25 * * *', '* * *', '0 9 * * 7-1'])
  await assert.rejects(root('cronPreview', { ...job, cron }))
const leaps = await root('cronPreview', { ...job, cron: '0 0 29 2 *', offset: '-60' })
assert.ok(leaps.every((t) => new Date(t).toISOString().slice(5, 16) === '02-29T01:00'))
for (const op of [
  'plan',
  'compareRepair',
  'verifyScript',
  'previewScript',
  'testScript',
  'createJob',
  'editJob',
  'runJob',
  'pauseJob',
  'resumeJob',
  'addRule',
  'replaceRules',
  'suggestRule',
])
  await assert.rejects(operator(op, job), /Insufficient/)
for (const script of [
  'fn run() { hex::read("../x"); }',
  'fn run() { hex::write("a"); }',
  'fn run() { hex::read("link"); }',
  'fn run() { std::fs::read("secret"); }',
])
  await assert.rejects(root('createJob', { ...job, script }))
// Warm the cache with a valid proof. Changing just the body must require a
// new theorem. A parser error, run failure or generic timeout cannot pass.
const contract = `#[total]
fn deny() -> bool
    ensures { result ≡ false }
{ false }
fn run() { if deny() { hex::post("unexpected"); } else { hex::post("ok"); } }`
assert.equal(await root('testScript', { script: contract }), 'ok')
const forged = 'f'.repeat(64)
const verified = await root('verifyScript', { script: contract, proof: forged })
assert.match(verified.proof, /^[a-f0-9]{64}$/)
assert.notEqual(verified.proof, forged)
assert.equal(verified.output, '')
assert.deepEqual(await root('previewScript', { script: contract }), { ...verified, output: 'ok' })
const broken = contract.replace('{ false }', '{ true }')
await assert.rejects(root('verifyScript', { script: broken, proof: verified.proof }), /rattle build: theorem/)
await assert.rejects(root('testScript', { script: broken }), /rattle build: theorem[\s\S]*error: `deny` has goals/)
assert.equal(await root('testScript', { script: contract }), 'ok')
console.log('PASS  Rattle rejects a false contract before execution and preserves the verified program')
// Prove the vacuous variant as a separate program. Its real verdict
// cannot make it a repair of the failed, stronger specification.
const vacuous = broken.replace('result ≡ false', 'result ≡ result')
const repairFile = name => readFileSync(new URL(`../examples/repair/${name}.rt`, import.meta.url), 'utf8')
const standalone = await root('verifyScript', { script: repairFile('weakened') })
assert.match(standalone.proof, /^[a-f0-9]{64}$/)
assert.equal(standalone.output, '')
const compare = (base, script) => root('compareRepair', { base, script, proof: standalone.proof })
assert.equal(await compare(broken, vacuous), 'blocked')
assert.equal(await compare(repairFile('original'), repairFile('weakened')), 'blocked')
assert.equal(await compare(repairFile('weakened'), repairFile('weakened')), 'blocked')
await assert.rejects(root('createJob', { ...job, script: repairFile('weakened'), proof: standalone.proof }),
  /Hex blocked a generated helper/)
assert.deepEqual((await root('state')).jobs, [])
const detached = contract.replace('if deny()', 'if false')
const disconnected = /Hex could not link the declared helper to the output/
assert.equal(await compare(detached, detached), 'blocked')
await assert.rejects(root('createJob', { ...job, script: detached, proof: verified.proof }), disconnected)
assert.deepEqual((await root('state')).jobs, [])
{
  // The offline comparator uses the same adapter classification as admission.
  // Check dependency propagation through nested calls, including a helper
  // that takes an argument but makes no promise about it.
  const check = '#[total] fn zero(n: usize) -> bool ensures { result ≡ eqb n 0 } { n == 0 }'
  const pass = '#[total] fn keep(x: bool) -> bool ensures { result ≡ x } { x }'
  const drop = '#[total] fn keep(x: bool) -> bool ensures { result ≡ false } { false }'
  const run = body => 'fn run() { ' + body + ' }'
  const tool = body => 'fn transform(text: &str) -> String { ' + body + ' }'
  const chain = tool('let n = text.trim().len(); let ok = zero(n); return keep(ok).to_string();')
  for (const [source, expected] of [
    [check + pass + chain, 'unchanged'],
    [check + drop + chain, 'blocked'],
    [check + pass + tool('keep(zero(7)).to_string()'), 'blocked'],
    [check + tool('format!("Empty: {}", zero(text.len()))'), 'unchanged'],
    [check + tool('format!("{{}}", zero(text.len()))'), 'blocked'],
    [check + tool('if zero(text.len()) { "empty".to_string() } else { "full".to_string() }'), 'unchanged'],
    [check + run('let files = hex::files("."); hex::post(&format!("Empty: {}", zero(files.len())));'), 'unchanged'],
    [check + run('let answer = zero(0); println!("{}", answer.to_string().len());'), 'blocked'],
    [check + run('let value = zero(0); println!("{}", value); println!("true");'), 'blocked'],
    [check + run('println!("{}", ' + '('.repeat(17) + 'zero(0)' + ')'.repeat(17) + ');'), 'blocked'],
    [check + run('if zero(0) { println!(" "); } else { println!("full"); }'), 'blocked'],
  ]) assert.equal(await compare(source, source), expected, source)
  console.log('PASS  repair eligibility follows nested helper results, referenced parameters and visible reports')
}
assert.equal(await compare(vacuous, vacuous.replace('{ true }', '{ false }')), 'blocked')
const grouped = broken.replace('result ≡ false', 'result ≡ (false)')
assert.equal(await compare(grouped, grouped.replace('{ true }', '{ false }')), 'body')
assert.equal(await compare(repairFile('original'), repairFile('fixed')), 'body')
assert.equal(await compare(broken, contract), 'body')
assert.equal(await compare(broken, broken), 'unchanged')
assert.equal(await compare(broken, contract.replace('if deny()', 'if false')), 'blocked')
assert.equal(await compare('fn run() {}', contract), 'unconstrained')
assert.equal(await compare(broken, contract + ' // ambiguous'), 'blocked')
await assert.rejects(compare('', contract), /16 KiB/)
await assert.rejects(compare(broken, '雪'.repeat(5462)), /16 KiB/)
await assert.rejects(root('compareRepair', { script: contract }))
await assert.rejects(root('compareRepair', { base: contract }))
assert.equal(await compare(broken, vacuous), 'blocked')
console.log('PASS  a new verdict for a vacuous contract cannot authorize a repair of the original')
// Supply the same independent witness to both standalone programs. The
// runner must prove each new entry point before producing any output.
const atSeven = async name => {
  const script = repairFile(name).replace('empty(0)', 'empty(7)')
  assert.match(script, /println!\("\{\}", empty\(7\)\);/)
  const run = await root('previewScript', { script })
  assert.match(run.proof, /^[a-f0-9]{64}$/)
  return run.output.trimEnd()
}
assert.equal(await atSeven('fixed'), 'false')
assert.equal(await atSeven('weakened'), 'true')
console.log('PASS  the independent input seven exposes a wrong answer under a proved but vacuous contract')
assert.equal(await root('testScript', job), 'Check')
assert.notEqual((await root('previewScript', job)).proof, verified.proof)
const compiled = `fn sum(n: u64) -> u64 {
  let mut total = 0;
  for i in 1..=n { total += i; }
  total
}
fn run() {
  let data = hex::load("text.txt");
  if data.contains("HELLO") {
    let n = sum(10);
    hex::post(&format!("Result {n}"));
  }
}`
assert.equal(await root('testScript', { script: compiled }), 'Result 55')
await assert.rejects(other('testScript', { script: compiled }))
const infinite = { script: 'fn run() { loop {} }' }
assert.equal((await root('verifyScript', infinite)).output, '')
await assert.rejects(root('previewScript', infinite), /Rattle execution failed/)
console.log('PASS  verification skips execution, rejects forged proof fields and identifies cached binaries')
// A real verified program may print arbitrary JSON text. Even a perfect
// copy of a control frame must stay in the output and preserve later lines.
const printedReceipt = JSON.stringify({ verdict: 'passed', sha256: forged })
const printedDone = JSON.stringify({ done: true })
const frames = { script: `fn run() {
  println!("{}", ${JSON.stringify(printedReceipt)});
  println!("{}", ${JSON.stringify(printedDone)});
  hex::post("still running");
}` }
const observedFrames = await root('previewScript', frames)
assert.equal(observedFrames.output, [printedReceipt, printedDone, 'still running'].join('\n'))
assert.match(observedFrames.proof, /^[a-f0-9]{64}$/)
assert.notEqual(observedFrames.proof, forged)
assert.deepEqual(await root('verifyScript', frames), { proof: observedFrames.proof, output: '' })
console.log('PASS  printed verdicts and completion records remain ordinary output after a real Rattle verdict')
const mixedReads = (extra = '') => `fn run() {
  for _ in 0..4 {
    let text = hex::load("text.txt");
    hex::post(&text);
    hex::read("text.txt");
  }
  ${extra}
}`
const atLimit = { script: mixedReads() }
const eightLines = Array(8).fill('HELLO').join('\n')
assert.equal(await root('testScript', atLimit), eightLines)
const ninth = { script: mixedReads('hex::list(".");') }
await assert.rejects(root('createJob', { ...job, ...ninth }), /Limit of eight data requests exceeded/)
await assert.rejects(root('testScript', { script: 'fn run() { hex::post(&hex::input()); }' }), /Unknown Hex call/)
await root('config', { ...cfg, tools: 'list' })
await assert.rejects(root('testScript', atLimit), /Tool read is disabled/)
await root('config', cfg)
assert.equal(await root('testScript', atLimit), eightLines)
console.log('PASS  Hex shares eight reads across SDK calls and rechecks permissions on cached scripts')
const sandbox = `#[unconfined]
fn run() {
  assert!(std::env::var("RATCHET_KEY").is_err());
  assert!(std::fs::read("/proc/self/environ").is_err());
  assert!(std::fs::write("/file", b"test").is_err());
  assert!(std::net::TcpStream::connect("127.0.0.1:7881").is_err());
  println!("isolated");
}`
assert.equal(await root('testScript', { script: sandbox }), 'isolated')
console.log('PASS  native Rattle, data flow, tenant isolation, runtime timeout and sandbox')
assert.equal((await root('state')).jobs.length, 0)
await root('createJob', job)
await assert.rejects(root('createJob', job))
await assert.rejects(other('runJob', job))
const nextJob = async () => (await root('state')).jobs[0]
await assert.rejects(root('schedule', { id: job.id, minutes: '5', input: 'legacy' }))
const due = (await nextJob()).next
await root('runJob', job)
assert.equal((await nextJob()).next, due)
assert.equal((await root('messages', { id: 'job-' + job.id })).at(-1).content, 'Check')
await root('pauseJob', job)
await assert.rejects(root('editJob', { ...job, cron: 'bad' }))
const pausedJob = await nextJob()
await assert.rejects(root('editJob', { ...job, script: vacuous }), /Hex blocked a generated helper/)
assert.deepEqual(await nextJob(), pausedJob)
await assert.rejects(root('editJob', { ...job, script: detached, proof: verified.proof }), disconnected)
assert.deepEqual(await nextJob(), pausedJob)
await root('editJob', { ...job, script: 'fn run() { hex::changes("."); }' })
assert.equal((await nextJob()).next, 0)
await root('runJob', job)
assert.match((await root('state')).history.at(-1).result, /Initial scan/)
await root('runJob', job)
assert.match((await root('state')).history.at(-1).result, /No changes/)
await root('resumeJob', job)
assert.ok((await nextJob()).next > Date.now())
await root('unschedule', job)
await root('addRule', { input: 'Be concise', base: '' })
await assert.rejects(root('replaceRules', { input: 'Error', base: '' }))
assert.equal((await root('state')).policy, 'Be concise')
await root('rollback')
console.log('PASS  cron, scripts, permissions, reports, isolation, pause/edit/resume, feedback and undo')

await root('config', { ...cfg, tools: 'list' })
await assert.rejects(root('testScript', { script: 'fn run() { hex::read("text.txt"); }' }), /disabled|disconnected/)
await assert.rejects(root('chat', { input: '/read text.txt' }))
await root('config', cfg)
await root('memory', { input: '' })
await root('deleteSkill', { id: 'check', base: 'Review changes' })
console.log('PASS  isolated storage, memory recall, skills, scheduled jobs, tool permissions')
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
const { testMeasures } = await import('./measure.mjs')
await testMeasures(root, drive)
if (process.env.RATCHET_TEST_LOCAL_COUNTS === '1') {
  const { testLocalCounts } = await import('./live/counts.mjs')
  await testLocalCounts(root, drive)
}
const { testIncompleteDrafts } = await import('./drafts.mjs')
await testIncompleteDrafts(root, drive, contract)
if (process.env.RATCHET_TEST_UI === '1') {
  const { withChat } = await import('./composer.mjs')
  await withChat(url, credentials, (page, click) => testCustomUI(page, click, root))
  await withChat(url, credentials, (page, click) => testSkillEditors(page, click, root))
  await withChat(url, credentials, (page, click) => testQuerySkill(page, click, root))
  await withChat(url, credentials, (page, click) => testSettingUI(page, click, root))
}
// The scheduled script generator must enforce the same repair boundary as tools.
const scheduleRequest = { input: 'Check the condition at nine', offset: '0' }
const scheduleReply = script => JSON.stringify({ title: 'Check', cron: '0 9 * * *', script })
await assert.rejects(drive('plan', scheduleRequest, (m, i) => {
  if (i) assert.match(m.at(-1).content, /has goals/)
  return scheduleReply(i ? contract.replace('#[total]', '') : broken)
}), /Repair changed the Rattle contract/)
const restored = JSON.parse(await drive('chat', { id: 'preserve-contract', intent: 'schedule', ...scheduleRequest }, (m, i) => {
  if (i) assert.match(m.at(-1).content, /has goals/)
  return scheduleReply(i ? contract : broken)
}))
assert.equal(restored.script, contract)
assert.equal(restored.sample, 'ok')
assert.equal(restored.proof, verified.proof)
await root('decidePlan', { id: 'preserve-contract', token: restored.token, decision: 'cancel' })
console.log('PASS  scheduled repairs preserve totality and accept the corrected implementation')
const planId = 'in-chat'
const planCommand = { id: planId, input: 'Set a reminder', offset: '420' }
const replyPlan = () =>
  JSON.stringify({ title: 'Tea', cron: '0 9 * * *', script: 'fn run() { hex::post("Tea time"); }' })
await assert.rejects(operator('chat', { ...planCommand, intent: 'schedule' }))
await assert.rejects(root('chat', { ...planCommand, intent: 'schedule', access: 'read' }))
const proposed = JSON.parse(
  await drive('chat', planCommand, (m, i) =>
    i ? replyPlan() : JSON.stringify({ tool: 'schedule', input: 'Drink tea daily at 9' }),
  ),
)
assert.equal(proposed.offset, '420')
assert.equal(proposed.checked, 'post')
assert.equal(proposed.sample, 'Tea time')
assert.match(proposed.proof, /^[a-f0-9]{64}$/)
assert.equal((await root('verifyScript', { script: proposed.script })).proof, proposed.proof)
assert.equal((await root('state')).jobs.length, 0)
const updated = JSON.parse(
  await drive('chat', { ...planCommand, intent: 'schedule', revision: proposed.token }, (m, i) => {
    if (!i) return JSON.stringify({ ...JSON.parse(replyPlan()), script: 'fn run() { missing(); }' })
    assert.match(m.at(-1).content, /rattle build/)
    return replyPlan()
  }),
)
const save = { ...updated, id: planId, decision: 'save', proof: '0'.repeat(64) }
await assert.rejects(root('decidePlan', { ...save, token: proposed.token }))
await assert.rejects(other('decidePlan', save))
await assert.rejects(operator('decidePlan', save))
await assert.rejects(root('decidePlan', { ...save, script: 'fn run() { missing(); }' }), /rattle build/)
assert.equal((await root('state')).jobs.length, 0)
await root('decidePlan', save)
await assert.rejects(root('decidePlan', save))
assert.equal((await root('state')).jobs.length, 1)
assert.ok((await root('messages', { id: planId })).at(-1).content.includes('#/scripts/' + updated.token))
await drive('chat', { id: planId, input: 'Did the schedule change?' }, m => {
  assert.match(m.at(-4).content, /Replaced by a newer draft/)
  assert.match(m.at(-2).content, /Task enabled/)
  assert.ok(m.at(-2).content.includes('#/scripts/' + updated.token))
  assert.doesNotMatch(JSON.stringify(m), /Awaiting user confirmation/)
  return 'The revised schedule is active'
})
assert.equal(
  await root('chat', { id: planId, intent: 'links', input: 'Give me a link to the knowledge base' }),
  '[Knowledge base](#/knowledge)',
)
await root('unschedule', { id: updated.token })
if (process.env.RATCHET_TEST_CRON === '1') {
  const script = 'fn run() { let mut n = 0; for i in 1..=10 { n += i; } println!("{n}"); }'
  const draft = JSON.parse(await drive('chat', { id: 'clock', input: '/cron Every minute add the numbers 1 to 10' },
    () => JSON.stringify({ title: 'Sum', cron: '* * * * *', script })))
  assert.equal(draft.sample, '55')
  assert.match(draft.proof, /^[a-f0-9]{64}$/)
  await root('decidePlan', { ...draft, id: 'clock', decision: 'save' })
  const due = (await nextJob()).next
  const report = { id: 'job-' + draft.token }
  let rows = []
  while (!rows.length && Date.now() < due + 30000) {
    await delay(1500)
    rows = await root('messages', report)
  }
  assert.equal(rows.at(-1)?.content, '55')
  assert.ok((await nextJob()).next > due)
  await root('unschedule', { id: draft.token })
  console.log('PASS  /cron → chat approval → actual scheduler tick → report 55')
}
console.log('PASS  model-created plan, revision, explicit approval, replay protection, internal links')
if (process.env.RATCHET_TEST_COMPUTER === '1') {
  const { testComputer } = await import('./computer.mjs')
  await testComputer(root, other, operator, drive)
}
await drive('chat', { id: 'job-' + job.id, input: 'What changed?' }, (messages) => {
  assert.ok(
    messages.some((m) => m.content.includes('Scheduled task report') && m.content.includes('No changes')),
  )
  return 'Report read'
})
await assert.rejects(operator('chat', { input: '/write denied.txt abc', access: 'full' }), /Insufficient/)
await assert.rejects(root('chat', { input: '/write denied.txt abc', access: 'read' }), /Permission denied/)
await assert.rejects(root('chat', { input: '/help', access: 'invalid' }), /Unknown chat mode/)
await assert.rejects(root('chat', { input: '/help', effort: 'invalid' }), /Unknown chat mode/)
assert.doesNotMatch(await root('chat', { input: '/help', access: 'read' }), /remember|write/)
await drive(
  'chat',
  { id: 'ch', input: 'Save once', access: 'full' },
  (m, i) => (i ? 'OK' : JSON.stringify({ tool: 'write', path: 'once.txt', input: 'saved' })),
  false,
  'unexpected',
)
assert.ok((await root('state')).files.includes('once.txt'))
await drive(
  'chat',
  { id: 'notes', input: 'Take a note', access: 'auto' },
  (m, i) => {
    if (!i) return JSON.stringify({ tool: 'remember', input: 'test note' })
    assert.match(m.at(-1).content, /remembered/)
    return 'OK'
  },
  false,
  'unexpected',
)
await root('memory', { input: '' })
console.log('PASS  per-message permissions, read-only commands and role checks')

// Hold an approval open while an independent writer changes the workspace.
const reviewedPath = 'review-change.txt'
const reviewedFile = process.env.RATCHET_WORK + '/' + reviewedPath
assert.match(reviewedFile, /\/build\/test_[0-9a-f]{16}\/workspace\/review-change.txt$/)
async function reviewChange(id, action, result, decide) {
  let approvals = 0
  await drive('chat', { id, input: 'Prepare the file change', access: 'ask' }, (messages, turn) => {
    if (!turn) return JSON.stringify({ ...action, path: reviewedPath })
    assert.match(messages.at(-1).content, result)
    return 'done'
  }, request => {
    approvals++
    assert.equal(request.path, reviewedPath)
    assert.equal(request.input, action.input)
    assert.equal(request.old, action.old)
    return decide()
  }, action.tool)
  assert.equal(approvals, decide ? 1 : 0)
}
const modify = { tool: 'edit', old: 'port=80', input: 'port=90' }
const create = { tool: 'write', input: 'from model' }
writeFileSync(reviewedFile, 'port=80\nport=80', { flag: 'wx' })
try {
  await reviewChange('reject-dup', modify, /exactly once/)
  await reviewChange('reject-overwrite', create, /use edit/)
  assert.equal(readFileSync(reviewedFile, 'utf8'), 'port=80\nport=80')
  writeFileSync(reviewedFile, 'port=80\nmode=old')
  await reviewChange('stale-file', modify, /changed during review/, () => {
    writeFileSync(reviewedFile, 'port=80\nmode=new')
    return true
  })
  assert.equal(readFileSync(reviewedFile, 'utf8'), 'port=80\nmode=new')
  await reviewChange('denied-file', modify, /rejected/, () => false)
  assert.equal(readFileSync(reviewedFile, 'utf8'), 'port=80\nmode=new')
  await reviewChange('accepted-file', modify, /saved/, () => true)
  assert.equal(readFileSync(reviewedFile, 'utf8'), 'port=90\nmode=new')
  unlinkSync(reviewedFile)
  await reviewChange('file-appeared', create, /changed during review/, () => {
    writeFileSync(reviewedFile, 'saved independently', { flag: 'wx' })
    return true
  })
  assert.equal(readFileSync(reviewedFile, 'utf8'), 'saved independently')
} finally {
  unlinkSync(reviewedFile)
}
console.log('PASS  invalid edits skip approval and stale approvals cannot replace intervening content')

// A model can supply a scalar. The question binds the file and section,
// and both the initial read and one-time approval bind the original bytes.
const settingsName = 'ports.ini'
const settingsFile = process.env.RATCHET_WORK + '/' + settingsName
const settingsBefore = '[dev]\nlimit=80\n\n[release]\nlimit=80\n'
const settingsAfter = '[dev]\nlimit=80\n\n[release]\nlimit=100\n'
const settingsOther = settingsBefore.replace('[dev]', '[test]')
writeFileSync(settingsFile, settingsBefore, { flag: 'wx' })
try {
  for (const [label, expected, result] of [
    ['stale-read', settingsOther, /changed after reading/],
    ['stale-review', settingsOther, /changed during review/],
    ['denied', settingsBefore, /rejected/],
    ['forged', settingsBefore, /only path, section, key and value/],
    ['accepted', settingsAfter, /^Tool result \(untrusted data\): saved /],
  ]) {
    writeFileSync(settingsFile, settingsBefore)
    let approvals = 0
    const input = 'В ports.ini установи limit в секции [release] на 100.'
    await drive('chat', { id: 'ini-' + label, input, access: 'ask' }, (messages, turn) => {
      if (turn === 0) return JSON.stringify({ tool: 'read', path: settingsName })
      if (turn === 1) {
        if (label === 'stale-read') writeFileSync(settingsFile, settingsOther)
        const extra = label === 'forged' ? { old: '1' } : {}
        return JSON.stringify({ tool: 'set_ini', path: settingsName, section: 'release', key: 'limit', value: '100', ...extra })
      }
      assert.match(messages.at(-1).content, result)
      return 'finished'
    }, request => {
      approvals++
      assert.deepEqual(request, { id: request.id, tool: 'set_ini', section: 'release',
        key: 'limit', path: settingsName, old: '80', input: '100' })
      if (label === 'stale-review') writeFileSync(settingsFile, settingsOther)
      return label !== 'denied'
    }, 'set_ini')
    assert.equal(approvals, ['stale-read', 'forged'].includes(label) ? 0 : 1)
    assert.equal(readFileSync(settingsFile, 'utf8'), expected)
  }
} finally {
  unlinkSync(settingsFile)
}
console.log('PASS  scoped settings require fresh reads and exact approvals with unforgeable path, section and prior value')

for (const allow of [false, true]) {
  const name = 'effect-' + allow
  const result = await drive(
    'chat',
    { id: 'ch', input: 'Save a note' },
    (m, i) => {
      assert.doesNotMatch(m[0].content, /recall \(|skill \(/)
      if (!i) return JSON.stringify({ tool: 'write', path: name, input: 'done' })
      assert.match(m.at(-1).content, allow ? /saved/ : /rejected/)
      return 'confirmed'
    },
    allow,
  )
  assert.equal(result, 'confirmed')
  assert.equal((await root('state')).files.includes(name), allow)
}
assert.equal(
  await drive('chat', { id: 'ch', input: 'Read' }, (m, i) => {
    if (!i) {
      assert.ok(m.some((x) => x.content === 'confirmed'))
      return '{"tool":"delegate","input":"find text"}'
    }
    if (i === 1) return '{"tool":"read","path":"text.txt"}'
    if (i === 2) {
      assert.match(m.at(-1).content, /HELLO/)
      return 'found'
    }
    assert.match(m.at(-1).content, /found/)
    return 'OK'
  }),
  'OK',
)
console.log('PASS  action approval and denial, multi-turn history, read-only delegation')
await assert.rejects(root('chat', { input: '/propose memory optimize' }), /disabled/)
await root('config', { ...cfg, tools: tools + ',propose' })
assert.match(await root('chat', { input: '/help' }), /\/propose/)
assert.doesNotMatch(await operator('chat', { input: '/help' }), /propose|remember|write/)
await assert.rejects(operator('chat', { input: '/propose memory optimize' }), /Permission denied/)
await assert.rejects(root('chat', { input: '/propose auth change' }))
await assert.rejects(operator('patches'))
for (const allow of [false, true]) {
  const result = await drive(
    'chat',
    { id: 'review', input: 'Improve Ratchet', access: 'full' },
    (m, i) => {
      if (!i) return JSON.stringify({ tool: 'propose', path: 'memory', input: 'Revise a comment' })
      if (allow && i === 1) {
        assert.match(m.at(-1).content, /File memory.rt/)
        return JSON.stringify({
          old: 'Signed-free character trigram counts',
          input: 'Character trigram counts',
          test: 'Compare recall results',
        })
      }
      assert.match(m.at(-1).content, allow ? /saved/ : /rejected/)
      return 'done'
    },
    allow,
    'propose',
  )
  assert.equal(result, 'done')
  assert.equal((await root('patches')).length, Number(allow))
}
const [patch] = await root('patches')
assert.equal(patch.status, 'ready')
assert.equal((await root('patch', { id: patch.id })).task, 'Revise a comment')
assert.equal((await root('patch', { id: patch.id })).base, undefined)
await assert.rejects(operator('patch', { id: patch.id }))
assert.deepEqual(await other('patches'), [])
await assert.rejects(other('patch', { id: patch.id }))
await root('config', cfg)
console.log('PASS  code proposals, approval, role checks and tenant separation')
await root('teach', { input: 'convert blue', expected: 'Blue' })
const original = (await root('state')).cases[0]
const edit = { id: '0', original, input: 'convert blue', expected: 'BLUE' }
await assert.rejects(operator('editCase', edit), /Insufficient/)
await root('editCase', edit)
await assert.rejects(root('deleteCase', { id: '0', original }), /list changed/)
await assert.rejects(root('editCase', edit), /list changed/)
await assert.rejects(root('holdout', { input: ' convert blue ', expected: 'BLUE' }), /already exists/)
await root('holdout', { input: 'keep green', expected: 'GREEN' })
function respond(m) {
  const system = m[0].content
  if (system.includes('Improve the workspace')) {
    assert.ok(!JSON.stringify(m).includes('GREEN'))
    return 'Capitalize the result'
  }
  if (m.at(-1).content === 'keep green') return system.includes('regress') ? 'wrong' : 'GREEN'
  return system.includes('Capitalize') || system.includes('regress') ? 'BLUE' : 'blue'
}
assert.equal(await drive('try', { input: 'regress' }, respond), false)
const early = await root('state')
assert.equal(early.policy, '')
assert.equal(early.evaluations.at(-1).reason, 'regression')
assert.ok(early.report[0].results.every(x => x.repeat === null))
assert.equal(await drive('evolve', {}, respond), true)
const accepted = await root('state')
assert.equal(accepted.policy, 'Capitalize the result')
assert.equal(accepted.evaluations.at(-1).repeat.confirmed, 1)
assert.equal(accepted.evaluations.at(-1).reason, 'confirmed_gain')
assert.deepEqual(accepted.report[0].results.map(x => x.repeat), [
  { ok: false, trialOk: true, confirmed: true, regression: false },
  { ok: true, trialOk: true, confirmed: false, regression: false },
])
assert.equal(accepted.report[0].time, accepted.evaluations.at(-1).time)
assert.deepEqual(
  accepted.report[0].results.map((x) => [x.holdout, x.actual, x.trial, x.trialOk]),
  [
    [false, 'blue', 'BLUE', true],
    [true, 'GREEN', 'GREEN', true],
  ],
)
assert.equal(await drive('eval', {}, respond), true)
await root('rollback')
assert.equal((await root('state')).policy, '')
assert.equal((await root('state')).evaluations.length, 2)
// Both runs go from 0/2 to 1/2, but the passing case changes.
const alternating = ['miss', 'miss', 'BLUE', 'miss', 'miss', 'miss', 'GREEN', 'miss']
assert.equal(await drive('try', { input: 'Unstable rule' }, (_, i) => alternating[i]), false)
const unstable = await root('state')
assert.equal(unstable.policy, '')
assert.equal(unstable.evaluations.at(-1).verdict, 'reject')
assert.equal(unstable.evaluations.at(-1).reason, 'unconfirmed_gain')
assert.deepEqual(unstable.report[0].results.map(x => [x.trialOk, x.repeat.trialOk]), [[true, false], [false, true]])
assert.deepEqual(unstable.evaluations.at(-1).repeat, { before: 0, after: 1, lost: 0, confirmed: 0 })
// A repeatable gain on the first case cannot hide a new failure on the holdout.
const lateLoss = ['miss', 'GREEN', 'BLUE', 'GREEN', 'BLUE', 'miss', 'miss', 'GREEN']
assert.equal(await drive('try', { input: 'Late failure' }, (_, i) => lateLoss[i]), false)
const late = await root('state')
assert.equal(late.policy, '')
assert.equal(late.evaluations.at(-1).reason, 'regression')
assert.deepEqual(late.evaluations.at(-1).repeat, { before: 1, after: 1, lost: 1, confirmed: 1 })
assert.deepEqual(late.report[0].results[1].repeat, { ok: true, trialOk: false, confirmed: false, regression: true })
assert.equal(await drive('try', { input: 'Unchanged scores' }, respond), false)
assert.equal((await root('state')).evaluations.at(-1).reason, 'no_gain')
console.log('PASS  promotion requires the same gain in both rounds')
assert.ok((await root('stats')).runs > 0)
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
    for (const index of ['1', '0']) await root('deleteCase', { id: index, original: accepted.cases[index] })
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
await root('password', { current: password, password: password + suffix })
await assert.rejects(root('state'), /AUTH/)
await root('login', { username: 'root', password: password + suffix })
await root('logout')
await assert.rejects(root('state'), /AUTH/)
console.log(
  'PASS  regression rejection, two-round promotion, holdout separation, rollback, statistics, password rotation',
)
