import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

export async function testJobs(root, other, operator, cfg) {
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
  const repairFile = name => readFileSync(new URL(`../../examples/repair/${name}.rt`, import.meta.url), 'utf8')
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
  // The executable can pass verification while returning no user-visible report.
  const silent = { script: 'fn run() { let _text = hex::load("text.txt"); }' }
  assert.match((await root('verifyScript', silent)).proof, /^[a-f0-9]{64}$/)
  await assert.rejects(root('previewScript', silent), /Add output/)
  await assert.rejects(root('createJob', { ...job, ...silent }), /Add output/)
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
  const pausedJob = await nextJob()
  await assert.rejects(root('editJob', { ...job, base: pausedJob, cron: 'bad' }))
  await assert.rejects(root('editJob', { ...job, base: pausedJob, script: vacuous }), /Hex blocked a generated helper/)
  assert.deepEqual(await nextJob(), pausedJob)
  await assert.rejects(root('editJob', { ...job, base: pausedJob, script: detached, proof: verified.proof }), disconnected)
  assert.deepEqual(await nextJob(), pausedJob)
  await root('editJob', { ...job, base: pausedJob, script: 'fn run() { hex::changes("."); }' })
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
  return { job, contract, verified, broken, nextJob }
}
