// Fast source layout and module checks, including suites behind opt-in flags.
import assert from 'node:assert/strict'
import { readFileSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { posix as path } from 'node:path'
import { compiled, modules, staticPath } from './assets.mjs'

const read = file => readFileSync(file, 'utf8')
const frontendRequire = createRequire(new URL('../frontend/package.json', import.meta.url))

export function checkPublicFile(file, dependency, load = read) {
  if (file.startsWith('tests/')) return
  const reason = 'Benchmark package leaked into ' + file
  assert.ok(!file.toLowerCase().includes(dependency), reason)
  if (!/\.(webp|png|woff2?)$/.test(file))
    assert.ok(!load(file).toLowerCase().includes(dependency), reason)
}

export function checkSize(file, source) {
  const count = source.split('\n').length - Number(source.endsWith('\n'))
  assert.ok(count <= 500, file + ' has ' + count + ' lines. Extract a responsibility into a named module before adding more.')
}

export function checkSources(files) {
  const code = files.filter(file => /\.(rt|ts|mjs|js|css|py|go|sql|psql|sh|swift|antt)$/.test(file)
    || file.startsWith('scripts/') || file === 'ratchet')
  for (const file of code) checkSize(file, read(file))
  console.log('PASS', code.length, 'source files within the 500-line limit')
}

// Resolve references against the files we will ship. An obsolete .js file
// left by an earlier checkout must never satisfy an import or a CSS URL.
export function checkAssets(files) {
  const sources = files.filter(file => file.startsWith('frontend/') && file.endsWith('.ts') && !file.endsWith('.d.ts'))
    .map(file => file.slice('frontend/'.length)).sort()
  assert.deepEqual(modules, sources, 'Track all TypeScript modules that scripts/web compiles')
  const scripts = modules.map(file => 'web/' + compiled(file))
  const assets = new Set([...files.filter(file => file.startsWith('web/')), ...scripts])
  checkProjections(assets)
  const index = read('web/index.html')
  const styles = checkStyles(assets, index)
  checkImports(scripts, index)
  console.log('PASS', scripts.length, 'reachable modules and', styles.length, 'stylesheets in browser and Kubernetes')
  return scripts
}

// Every folder needs its own volume because ConfigMap keys are flat.
function checkProjections(assets) {
  const manifest = read('kustomization.yaml')
  const deployment = read('deploy/ratchet.yaml')
  const folders = new Set()
  let group
  const projected = new Map()
  for (const line of manifest.split('\n')) {
    const name = line.match(/^  - name: ratchet-([\w-]+)$/)
    if (name) group = name[1]
    const entry = line.match(/^\s+- (web\/\S+)$/)
    if (!entry) continue
    assert.ok(!projected.has(entry[1]), 'Duplicated Kubernetes asset ' + entry[1])
    projected.set(entry[1], group)
  }
  assert.deepEqual(new Set(projected.keys()), assets, 'Keep Kubernetes assets in sync with web/')
  for (const file of assets) {
    const dir = path.dirname(file)
    const folder = dir === 'web' ? '' : dir.slice('web/'.length)
    assert.equal(projected.get(file), folder || 'ui', 'Wrong ConfigMap for ' + file)
    assert.ok(statSync(file).mode & 0o004, 'nginx cannot read ' + file)
    assert.ok(staticPath(file.slice(3)), 'Browser fixture cannot serve ' + file)
    folders.add(folder)
  }
  for (const folder of folders) {
    const name = folder || 'ui'
    const suffix = folder && '/' + folder
    assert.ok(statSync('web' + suffix).mode & 0o001, 'nginx cannot traverse web' + suffix)
    assert.ok(deployment.includes('- name: ' + name + '\n          configMap: {name: ratchet-' + name + '}'),
      'Missing ConfigMap volume for ' + name)
    assert.ok(deployment.includes('{name: ' + name + ', mountPath: /usr/share/nginx/html' + suffix + ', readOnly: true}'),
      'Missing read-only mount for ' + name)
  }
}

function checkStyles(assets, index) {
  const styles = [...index.matchAll(/rel="stylesheet" href="(\/[^"]+)"/g)].map(m => 'web' + m[1])
  assert.deepEqual([...styles].sort(), [...assets].filter(file => file.endsWith('.css')).sort())
  for (const file of styles) {
    for (const [, ref] of read(file).matchAll(/url\(['"]?([^'")]+)['"]?\)/g))
      assert.ok(assets.has(path.join(path.dirname(file), ref)), file + ' references ' + ref)
  }
  return styles
}

export function checkImports(scripts, index, load = read) {
  const ts = frontendRequire('typescript')
  assert.ok(index.includes('type="module" src="/app.js"'))
  const reachable = new Set()
  const stack = []
  function visit(file) {
    assert.ok(!stack.includes(file), 'Circular browser dependency: ' + [...stack, file].join(' -> '))
    if (reachable.has(file)) return
    assert.ok(scripts.includes(file), 'Unpublished import ' + file)
    stack.push(file)
    const refs = ts.preProcessFile(load(file), true, true).importedFiles
    for (const { fileName } of refs) {
      assert.match(fileName, /^\.{1,2}\//, file + ' needs a relative ES module path')
      visit(path.join(path.dirname(file), fileName))
    }
    stack.pop()
    reachable.add(file)
  }
  visit('web/app.js')
  assert.deepEqual(reachable, new Set(scripts), 'Unreachable browser modules')
}

// Syntax alone cannot detect a missing fixture when a scenario moves.
// Use the locked compiler for name resolution only. Node and Playwright
// provide their own runtime modules outside the frontend dependency tree.
export function checkBindings(suites) {
  const ts = frontendRequire('typescript')
  const program = ts.createProgram(suites, {
    allowJs: true, checkJs: true, noEmit: true, noUnusedLocals: true, types: [],
    target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
  })
  // Undefined names, missing exports, use before declaration and unused imports.
  const bindings = new Set([2304, 2552, 2305, 2459, 2724, 2448, 6133, 6192])
  const errors = []
  for (const file of suites) {
    const source = program.getSourceFile(file)
    for (const diagnostic of program.getSemanticDiagnostics(source)) {
      const { code, start, length } = diagnostic
      const missingRelative = code === 2307 && /^['"]\./.test(source.text.slice(start, start + length))
      if (bindings.has(code) || missingRelative) errors.push(diagnostic)
    }
  }
  if (errors.length) throw new Error(ts.formatDiagnostics(errors, {
    getCanonicalFileName: file => file, getCurrentDirectory: process.cwd, getNewLine: () => '\n',
  }))
  console.log('PASS', suites.length, 'test modules resolve local names and imports')
}
