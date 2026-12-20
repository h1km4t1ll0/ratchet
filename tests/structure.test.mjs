import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { staticPath } from './assets.mjs'
import { checkBindings, checkImports, checkPublicFile, checkSize } from './structure.mjs'

test('browser fixtures accept nested assets but reject non-public paths', () => {
  assert.equal(staticPath('/'), '/index.html')
  for (const path of ['/app.js', '/chat/feed.js', '/styles/tool-cases.css', '/locales/ru.json'])
    assert.equal(staticPath(path), path)
  for (const path of ['/../app.js', 'app.js', '/a//file.js', '/chat/../app.js', '/.env', '/locales/en_US.json',
    '/etc/passwd', '/chat/%2fapp.js', '/chat%5capp.js', '/app.js.map', '/notes.json', '/chat/run.ts'])
    assert.equal(staticPath(path), undefined, path)
})

test('only test adapters can refer to an optional benchmark package', () => {
  const inspect = file => checkPublicFile(file, 'fixtureagent', () => 'FixtureAgent')
  inspect('tests/live/adapter.py')
  inspect('web/image.webp')
  for (const file of ['README.md', 'docs/records.json', 'deploy/README.md', 'web/chat/view.js', 'src/main.rt',
    'web/FixtureAgent.png', 'tests-extra/info.txt'])
    assert.throws(() => inspect(file), /Benchmark package leaked/)
})

test('the source limit counts the final line with or without a newline', () => {
  for (const end of ['', '\n']) {
    const source = 'x\n'.repeat(499) + 'x' + end
    checkSize('module.ts', source)
    assert.throws(() => checkSize('module.ts', 'x\n' + source), /module\.ts has 501 lines/)
  }
})

test('an optional suite with a lost fixture or import fails before the long run', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ratchet-bindings-'))
  try {
    const file = join(dir, 'scenario.mjs')
    writeFileSync(file, "import { run } from './missing.mjs'\nexport const scenario = () => run(lostFixture)\n")
    assert.throws(() => checkBindings([file]), error => {
      assert.match(error.message, /Cannot find module '.\/missing\.mjs'/)
      assert.match(error.message, /Cannot find name 'lostFixture'/)
      return true
    })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('review builds get fresh nested modules without following links or copying other files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ratchet-review-'))
  try {
    const source = join(dir, 'src')
    const module = 'agent/local/dispatch.rt'
    mkdirSync(join(source, 'agent/local'), { recursive: true })
    writeFileSync(join(source, 'main.rt'), 'mod agent;')
    writeFileSync(join(source, module), 'first')
    writeFileSync(join(source, 'agent/private.txt'), 'excluded')
    symlinkSync('main.rt', join(source, 'alias.rt'))
    symlinkSync('agent', join(source, 'alias'))
    const stage = () => execFileSync(resolve('scripts/review-sources'), [join(dir, 'build')], {
      cwd: dir, encoding: 'utf8',
    }).trim()
    const first = stage()
    writeFileSync(join(source, module), 'second')
    const second = stage()
    assert.notEqual(first, second)
    assert.equal(readFileSync(join(first, module), 'utf8'), 'first')
    assert.equal(readFileSync(join(second, module), 'utf8'), 'second')
    for (const path of ['alias.rt', 'alias', 'agent/private.txt']) assert.ok(!existsSync(join(second, path)))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('an ES module can share a dependency but cannot route back through the UI entry point', () => {
  const html = '<script type="module" src="/app.js"></script>'
  const modules = new Map([
    ['web/app.js', "import './chat/feed.js'\nimport './shared.js'"],
    ['web/chat/feed.js', "import '../shared.js'"],
    ['web/shared.js', 'export const value = true'],
  ])
  const check = () => checkImports([...modules.keys()], html, file => modules.get(file))
  check()
  modules.set('web/shared.js', "import './app.js'")
  assert.throws(check, /web\/app\.js -> web\/chat\/feed\.js -> web\/shared\.js -> web\/app\.js/)
  modules.set('web/shared.js', "import './retired.js'")
  assert.throws(check, /Unpublished import web\/retired.js/)
})
