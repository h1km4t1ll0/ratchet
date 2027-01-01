// Fast repository checks. Run from the repository root.
import './locales.mjs'
import { checkAssets, checkBindings, checkPublicFile, checkSources } from './structure.mjs'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

execFileSync('scripts/web', { stdio: 'inherit' })
const files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean)
const read = file => readFileSync(file, 'utf8')
checkSources(files)
// The optional benchmark dependency belongs only in its test adapter.
const reference = JSON.parse(read('tests/live/reference.json'))
assert.match(reference.package, /^[a-z][a-z0-9_]+$/)
assert.match(reference.revision, /^[a-f0-9]{40}$/)
assert.ok(files.includes('web/hex.webp'))
const modules = checkAssets(files)
for (const path of [...files, ...modules]) {
  checkPublicFile(path, reference.package)
  assert.doesNotMatch(path, /^(?:\.env$|(?:\.pgdata|\.tenants|\.toolchain|\.rattle|\.ratchet|build|workspace)\/)/)
  if (path.startsWith('web/') && path.endsWith('.js'))
    execFileSync(process.execPath, ['--input-type=module', '--check'], { input: read(path) })
  if (path.endsWith('.md')) {
    const doc = read(path)
    assert.equal(doc.match(/^```/gm)?.length % 2 || 0, 0, 'Unclosed code block in ' + path)
    for (const [, ref] of doc.matchAll(/(?:\]\(|<img src=")([^")\s]+)/g)) {
      if (/^(?:https?:|#)/.test(ref)) continue
      assert.ok(existsSync(resolve(dirname(path), ref.split('#')[0])), path + ' links to ' + ref)
    }
  }
  if (path === 'ratchet' || path.startsWith('scripts/') || path.startsWith('tests/live/')) {
    const shell = read(path).split('\n')[0]
    if (shell === '#!/bin/sh' || shell === '#!/bin/bash') execFileSync(shell.slice(2), ['-n', path])
  }
}
// Validate the mutation guard without a compiler. The full gate suite
// must still prove the original and reject every mutated implementation.
execFileSync('sh', ['tests/prove-cli.sh'], { stdio: 'inherit' })
execFileSync('sh', ['tests/logic-cache.sh'], { stdio: 'inherit' })
execFileSync('sh', ['tests/compare-cli-memory.sh'], { stdio: 'inherit' })
execFileSync('sh', ['tests/engine-env.sh'], { stdio: 'inherit' })
execFileSync(process.execPath, ['tests/discovery.mjs'], { stdio: 'inherit' })
execFileSync(process.execPath, ['tests/discovery-drom.mjs'], { stdio: 'inherit' })
execFileSync(process.execPath, ['tests/discovery-scout.mjs'], { stdio: 'inherit' })
execFileSync(process.execPath, ['tests/computer-network.mjs'], { stdio: 'inherit' })
execFileSync(process.execPath, ['tests/computer-checkpoint.mjs'], { stdio: 'inherit' })
execFileSync(process.execPath, ['tests/computer-capsule.mjs'], { stdio: 'inherit' })
execFileSync(process.execPath, ['tests/computer-profile-stdio.mjs'], { stdio: 'inherit' })
execFileSync('python3', ['-I', '-B', '-m', 'unittest', 'discover', '-s', 'tests', '-p', 'test_browser_*.py'], { stdio: 'inherit' })
if (spawnSync('rustc', ['--version']).error?.code === 'ENOENT')
  console.log('SKIP  synthetic ranking comparison requires rustc')
else execFileSync('python3', ['-I', '-B', 'tests/ranking_eval.py'], { stdio: 'inherit' })
execFileSync('python3', ['-I', '-B', 'tests/test_benchmark.py'], { stdio: 'inherit' })
for (const name of ['telegram', 'personal']) {
  execFileSync('python3', ['-B', '-m', 'unittest', 'discover', '-s', 'tests', '-p', 'test_' + name + '*.py'], { stdio: 'inherit' })
}
const gate = read('gate/src/lib.rt')
const mutate = (rule, edit) => spawnSync('sh', ['tests/gate-mutation.sh', rule, edit], { encoding: 'utf8' })
const mutations = read('tests/gate.sh').split('\n').filter(line => line.startsWith('expect_rejection '))
const rules = files.filter(path => path.startsWith('gate/src/') && path.endsWith('.rt'))
  .flatMap(path => Array.from(read(path).matchAll(/^\s*pub\s+fn\s+(\w+)\s*\(/gm), match => match[1]))
assert.ok(rules.length > 0, 'No public Rattle gate rules found')
const covered = new Set()
for (const line of mutations) {
  const parsed = /^expect_rejection (\w+) '([^']+)' /.exec(line)
  assert.ok(parsed, line)
  const [, rule, edit] = parsed
  const result = mutate(rule, edit)
  assert.equal(result.status, 0, line + '\n' + result.stderr)
  covered.add(rule)
}
assert.deepEqual(rules.filter(rule => !covered.has(rule)), [], 'Public gate rules without a rejection test')
console.log('PASS', mutations.length, 'mutations across', covered.size, 'gate rules preserve specifications and change one line of the intended body')
const dropConsent = 's/ && confirmed$//'
const example = mutate('permit', dropConsent)
assert.equal(example.status, 0, example.stderr)
assert.equal(example.stdout, gate.replace(/ && confirmed$/m, ''))
for (const [rule, edit] of [
  ['permit', 's/nonexistent/true/'],
  ['permit', '/ensures approved/s/confirmed/admin/'],
  ['permit', 's/top/other/'],
  ['permit', '/pub fn permit/s/admin/operator/'],
  ['hex_read', dropConsent],
  ['permit', '/ && confirmed$/d'],
]) {
  const result = mutate(rule, edit)
  assert.equal(result.status, 1, edit)
  assert.match(result.stderr, /exactly one changed body line/)
}
// The parser has no platform dependencies. The full runner needs Linux.
if (spawnSync('go', ['version']).error?.code === 'ENOENT')
  console.log('SKIP  runner request unit tests require Go')
else
  execFileSync('go', ['test', 'runtime/runner/request.go', 'runtime/runner/request_test.go'], { stdio: 'inherit' })
execFileSync('python3', ['-B', '-m', 'unittest', 'discover', '-s', 'tests/live'], { stdio: 'inherit' })
execFileSync('python3', ['-I', '-B', 'tests/test_codex_host.py'], { stdio: 'inherit' })
execFileSync('python3', ['-I', '-B', 'tests/test_mail_bridge.py'], { stdio: 'inherit' })
execFileSync('python3', ['-I', '-B', 'tests/test_browser_view.py'], { stdio: 'inherit' })
for (const name of ['develop_checkout', 'develop_session', 'develop_verify', 'develop', 'develop_recheck',
  'develop_watch', 'develop_chat', 'develop_chat_retry', 'develop_chat_restart', 'develop_chat_shutdown',
  'develop_chat_heartbeat', 'develop_chat_crash', 'develop_focused', 'develop_failures'])
  execFileSync('python3', ['-I', '-B', 'tests/test_' + name + '.py'], { stdio: 'inherit' })
// Some integration modules load only after several cold proofs. Reject
// syntax errors before bringing up any containers or waiting for the runner.
const suites = files.filter(path => path.startsWith('tests/') && path.endsWith('.mjs'))
for (const path of suites) execFileSync(process.execPath, ['--check', path], { stdio: 'inherit' })
console.log('PASS', suites.length, 'JavaScript test modules parse')
checkBindings(suites)
execFileSync(process.execPath, ['--test', 'tests/frontend.mjs', 'tests/structure.test.mjs',
  'tests/compose-web.test.mjs', 'tests/migration.test.mjs'], { stdio: 'inherit' })
console.log('PASS  repository layout, browser modules, Kubernetes assets, shell syntax and documentation links')
