// Fast repository checks. Run from the repository root.
import './locales.mjs'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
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
execFileSync('python3', ['-B', '-m', 'unittest', 'discover', '-s', 'tests/live'], { stdio: 'inherit' })
execFileSync(process.execPath, ['--check', 'tests/live/model.mjs'])
execFileSync(process.execPath, ['--test', 'tests/frontend.mjs'], { stdio: 'inherit' })
console.log('PASS  repository layout, browser modules, Kubernetes assets, shell syntax and documentation links')
