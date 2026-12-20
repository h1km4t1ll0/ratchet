import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { compiled, modules } from './assets.mjs'

const publish = (source, out) => execFileSync('sh', ['scripts/compose-web', source, out], { stdio: 'pipe' })
const scratch = t => {
  const dir = mkdtempSync(join(tmpdir(), 'ratchet-site-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('Compose publishes exactly the tracked static files and compiled modules', t => {
  const out = scratch(t)
  const compose = readFileSync('compose.yaml', 'utf8')
  assert.ok(!compose.includes('./web:/usr/share/nginx/html'))
  assert.match(compose, /sh \/opt\/ratchet\/compose-web \/opt\/ratchet \/usr\/share\/nginx\/html/)
  publish(process.cwd(), out)
  const files = execFileSync('git', ['ls-files', '-z', 'web'], { encoding: 'utf8' })
    .split('\0').filter(Boolean).map(file => file.slice(4))
  const expected = [...files, ...modules.map(compiled)].sort()
  const actual = readdirSync(out, { recursive: true }).filter(file => !lstatSync(join(out, file)).isDirectory())
  assert.deepEqual(actual.sort(), expected)
  for (const file of expected) {
    const published = join(out, file)
    assert.equal(lstatSync(published).mode & 0o777, 0o444, file)
    assert.deepEqual(readFileSync(published), readFileSync(join('web', file)), file)
  }
})

test('retired modules and private files stay outside the document root', t => {
  const root = scratch(t)
  const out = scratch(t)
  mkdirSync(join(root, 'web'))
  for (const file of ['index.html', 'app.js', 'retired.js', '.env', 'draft.txt'])
    writeFileSync(join(root, 'web', file), file)
  writeFileSync(join(root, 'kustomization.yaml'), '  - web/index.html\n  - web/app.js\n')
  publish(root, out)
  assert.deepEqual(readdirSync(out).sort(), ['app.js', 'index.html'])
  assert.equal(readFileSync(join(root, 'web/retired.js'), 'utf8'), 'retired.js')
  assert.throws(() => publish(root, out))
})

test('missing files, duplicate paths, traversal and links stop publication', t => {
  const root = scratch(t)
  mkdirSync(join(root, 'web'))
  writeFileSync(join(root, 'web/index.html'), 'ok')
  writeFileSync(join(root, 'private.js'), 'private')
  writeFileSync(join(root, 'web/app.js'), 'ok')
  symlinkSync('../private.js', join(root, 'web/linked.js'))
  symlinkSync('..', join(root, 'web/chat'))
  const manifest = join(root, 'kustomization.yaml')
  const valid = '  - web/index.html\n  - web/app.js\n'
  writeFileSync(join(root, 'web/other.js'), 'ok')
  writeFileSync(manifest, valid.trimEnd())
  publish(root, scratch(t))
  for (const entry of ['missing.js', 'index.html', '../private.js', 'linked.js', 'chat/private.js', 'other.js extra']) {
    writeFileSync(manifest, valid + '  - web/' + entry + '\n')
    assert.throws(() => publish(root, scratch(t)), entry)
  }
})
