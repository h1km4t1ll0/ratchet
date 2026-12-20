// Fast repository checks. Run from the repository root.
import './locales.mjs'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

execFileSync('scripts/web', { stdio: 'inherit' })
const files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean)
const read = file => readFileSync(file, 'utf8')
const manifest = read('kustomization.yaml')
assert.ok(files.includes('web/hex.webp'))
for (const dir of ['web', 'web/locales'])
  assert.ok(statSync(dir).mode & 0o001, 'nginx cannot traverse ' + dir)
const modules = files.filter(path => path.startsWith('frontend/') && path.endsWith('.ts') && !path.endsWith('.d.ts'))
  .map(path => path.replace('frontend/', 'web/').replace(/\.ts$/, '.js'))
assert.ok(modules.includes('web/app.js'))
for (const path of [...files, ...modules]) {
  assert.doesNotMatch(path, /^(?:\.env$|(?:\.pgdata|\.tenants|\.toolchain|\.rattle|\.ratchet|build|workspace)\/)/)
  if (path.startsWith('web/')) {
    assert.ok(statSync(path).mode & 0o004, 'nginx cannot read ' + path)
    assert.ok(manifest.split(/\s+/).includes(path), 'Missing Kubernetes asset: ' + path)
    if (path.endsWith('.js')) {
      execFileSync(process.execPath, ['--input-type=module', '--check'], { input: read(path) })
      for (const [, ref] of read(path).matchAll(/from ['"](\.\/[^'"]+)['"]/g))
        assert.ok(existsSync(resolve(dirname(path), ref)), path + ' imports ' + ref)
    }
  }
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
const gate = read('gate/src/lib.rt')
const mutate = (rule, edit) => spawnSync('sh', ['tests/gate-mutation.sh', rule, edit], { encoding: 'utf8' })
const mutations = read('tests/gate.sh').split('\n').filter(line => line.startsWith('expect_rejection '))
assert.ok(mutations.length > 0)
for (const line of mutations) {
  const parsed = /^expect_rejection (\w+) '([^']+)' /.exec(line)
  assert.ok(parsed, line)
  const [, rule, edit] = parsed
  const result = mutate(rule, edit)
  assert.equal(result.status, 0, line + '\n' + result.stderr)
}
console.log('PASS', mutations.length, 'gate mutations preserve specifications and change one line of the intended body')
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
// Some integration modules load only after several cold proofs. Reject
// syntax errors before bringing up any containers or waiting for the runner.
const suites = files.filter(path => path.startsWith('tests/') && path.endsWith('.mjs'))
for (const path of suites) execFileSync(process.execPath, ['--check', path], { stdio: 'inherit' })
console.log('PASS', suites.length, 'JavaScript test modules parse')
execFileSync(process.execPath, ['--test', 'tests/frontend.mjs'], { stdio: 'inherit' })
console.log('PASS  repository layout, browser modules, Kubernetes assets, shell syntax and documentation links')
