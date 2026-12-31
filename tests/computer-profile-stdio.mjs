// Exercise the adapter as a separate process. Only Chromium and Playwright
// are replaced. Bootstrap, routing, sealing and restore use production code.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { copyFile, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { text } from 'node:stream/consumers'

const origin = 'https://fixture.invalid'
const pin = '192.0.2.1'
const start = { profile: 'start', scope: 'a'.repeat(64), key: randomBytes(32).toString('base64'), sealed: '' }
const save = { profile: 'save-exit' }
const marker = 'private synthetic profile marker'

// The marker is flushed only on close. A snapshot reveals its presence,
// never its contents. No browser binary or real user directory is involved.
const playwright = `
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

function context(directory) {
  const file = directory && join(directory, 'fixture')
  const reopened = file && existsSync(file) && readFileSync(file, 'utf8') === '${marker}'
  const title = !file ? 'Ephemeral' : reopened ? 'Reopened' : 'Fresh'
  const info = { title, text: '', top: 0, bottom: 0, rows: [], serial: 0 }
  return {
    on() {}, route() {}, routeWebSocket() {}, pages() { return [] },
    newPage() {
      return {
        on() {}, setDefaultTimeout() {}, setContent() {},
        evaluateHandle() { return { evaluate: fn => fn({ info }), dispose: async () => {} } },
      }
    },
    async close() {
      if (!file) return
      writeFileSync(file, '${marker}')
      // Force both save and restore to cross multiple pipe reads.
      writeFileSync(join(directory, 'opaque'), randomBytes(96 * 1024))
    },
  }
}
export const chromium = {
  launch() { return { newContext: () => context(), close() {} } },
  launchPersistentContext: directory => context(directory),
}
`

async function install(root) {
  for (const name of ['browser', 'browser-network', 'browser-agent', 'browser-profile', 'browser-capsule']) {
    await copyFile('runtime/computer/' + name + '.mjs', join(root, name + '.mjs'))
  }
  for (const [name, source] of [
    ['@sparticuz/chromium', "export default { executablePath: () => 'unused' }"],
    ['playwright-core', playwright],
  ]) {
    const folder = join(root, 'node_modules', name)
    await mkdir(folder, { recursive: true })
    await writeFile(join(folder, 'package.json'), JSON.stringify({ type: 'module', exports: './index.js' }))
    await writeFile(join(folder, 'index.js'), source)
  }
}

async function adapter(root, { bootstrap, title, persist = false, site = origin, flags = ['--profile'] }) {
  const child = spawn(process.execPath, ['browser.mjs', site, pin, ...flags], {
    cwd: root, env: { HOME: root, TMPDIR: root }, timeout: 5000,
  })
  const done = once(child, 'close')
  const diagnostics = text(child.stderr)
  const replies = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  const line = request => (typeof request === 'string' ? request : JSON.stringify(request)) + '\n'
  async function reply() {
    const { value, done } = await replies.next()
    assert.ok(!done, 'Expected another adapter reply')
    assert.ok(!value.includes(start.key) && !value.includes(marker), 'Private bootstrap or profile data leaked')
    if (bootstrap?.sealed) assert.ok(!value.includes(bootstrap.sealed), 'Bootstrap archive echoed')
    return value
  }
  try {
    if (bootstrap) child.stdin.write(line(bootstrap))
    if (!title) {
      child.stdin.end()
      assert.deepEqual(await done, [1, null])
      assert.ok((await replies.next()).done, 'Invalid startup produced output before rejection')
      return
    }

    assert.ok(await reply() === 'ready')
    child.stdin.write(line('{' + start.key))
    assert.deepEqual(JSON.parse(await reply()), { text: 'Invalid browser action.' })
    for (const request of [
      start, { input: JSON.stringify(save) }, { input: 'save-exit' },
      { ...save, snapshot: 's1' }, ...(bootstrap ? [] : [save]),
    ]) {
      child.stdin.write(line(request))
      const result = JSON.parse(await reply())
      assert.deepEqual(Object.keys(result), ['text'])
      assert.match(result.text, /unavailable|stale/i)
    }
    child.stdin.write(line({ input: 'inspect' }))
    const snapshot = JSON.parse(await reply())
    assert.deepEqual(Object.keys(snapshot), ['text'])
    assert.ok(snapshot.text.startsWith('Snapshot s1 ') && snapshot.text.includes('Page "' + title + '"'))

    child.stdin.end(persist ? line(save) : '')
    let sealed
    if (persist) {
      const result = JSON.parse(await reply())
      assert.deepEqual(Object.keys(result), ['sealed'])
      sealed = result.sealed
      assert.ok(typeof sealed === 'string' && Buffer.from(sealed, 'base64').length > 65536)
    }
    assert.ok((await replies.next()).done, 'Unexpected output after shutdown')
    assert.deepEqual(await done, [0, null])
    return sealed
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill()
    await done
    assert.ok(await diagnostics === '', 'Unexpected adapter stderr')
    assert.ok(!(await readdir(root)).some(name => name.startsWith('ratchet-profile-')))
  }
}

const build = resolve('build')
await mkdir(build, { recursive: true })
const root = await mkdtemp(join(build, 'test-profile-stdio-'))
try {
  await install(root)
  await adapter(root, { flags: [], title: 'Ephemeral' })
  await adapter(root, {}) // EOF before bootstrap
  await adapter(root, { bootstrap: '{' + start.key })
  await adapter(root, { bootstrap: { ...start, key: start.key + '!' } })
  await adapter(root, { bootstrap: start, flags: ['--profile', '--checkpoint'] })
  const sealed = await adapter(root, { bootstrap: start, title: 'Fresh', persist: true })
  const saved = { ...start, sealed }
  await adapter(root, { bootstrap: { ...saved, key: randomBytes(32).toString('base64') } })
  await adapter(root, { bootstrap: { ...saved, scope: 'b'.repeat(64) } })
  await adapter(root, { bootstrap: saved, site: 'https://other.invalid' })
  await adapter(root, { bootstrap: saved, title: 'Reopened' })
  await adapter(root, { bootstrap: start, title: 'Fresh' })
  console.log('PASS  Browser stdio isolates startup, private profile save and restart from ordinary actions')
} finally {
  await rm(root, { recursive: true, force: true })
}
