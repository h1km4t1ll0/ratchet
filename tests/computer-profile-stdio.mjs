// Exercise the adapter as a separate process. Only Chromium and Playwright
// are replaced. Bootstrap, routing, sealing and restore use production code.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { watch } from 'node:fs'
import { copyFile, mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { text } from 'node:stream/consumers'

const origin = 'https://fixture.invalid'
const pin = '192.0.2.1'
const start = { profile: 'start', scope: 'a'.repeat(64), key: randomBytes(32).toString('base64'), sealed: '' }
const save = { profile: 'save-exit' }
const marker = 'private synthetic profile marker'
const now = Date.now()
const id = randomBytes(12).toString('hex')
const local = { input: 'inspect' }
const inspect = { ...local, snapshot: '', grant: id, expires: now + 3000 }
const initial = { ...inspect, expires: now + 2998 }
const pending = { ...inspect, expires: now + 2999 }
const grant = { profile: 'grant', grant: id, started: now - 1000, until: now + 59000 }
const revoke = { profile: 'revoke', grant: id }

// The marker is flushed only on close. A snapshot reveals its presence,
// never its contents. No browser binary or real user directory is involved.
const playwright = `
import { randomBytes } from 'node:crypto'
import { appendFileSync, existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'

let clock = ${now}
Date.now = () => {
  if (existsSync('advance')) {
    clock = Number(readFileSync('advance', 'utf8'))
    unlinkSync('advance')
  }
  // Advance after the current check, before the next promise continuation.
  if (existsSync('tick')) {
    const next = Number(readFileSync('tick', 'utf8'))
    unlinkSync('tick')
    queueMicrotask(() => { clock = next })
  }
  return clock
}

// Hold the first inspection until the adapter receives a complete revoke
// line. For deadline tests advance only the child's clock, inside the read.
async function pageRead() {
  appendFileSync('reads', '.')
  if (!existsSync('delay')) return
  const until = readFileSync('delay', 'utf8')
  unlinkSync('delay')
  if (until === 'revoke') {
    await new Promise(resolve => {
      let buffer = ''
      function received(data) {
        buffer += data
        if (!buffer.endsWith('\\n') || !buffer.includes('"revoke"')) return
        process.stdin.off('data', received)
        resolve()
      }
      process.stdin.on('data', received)
      writeFileSync('blocked', 'ready')
    })
  }
  // Give the adapter a turn to enqueue the second line before expiring.
  await setImmediate()
  if (until !== 'revoke') clock = Number(until)
}

function context(directory) {
  const file = directory && join(directory, 'fixture')
  const reopened = file && existsSync(file) && readFileSync(file, 'utf8') === '${marker}'
  const title = !file ? 'Ephemeral' : reopened ? 'Reopened' : 'Fresh'
  const info = { title, text: '', top: 0, bottom: 0, rows: [], serial: 0 }
  return {
    on() {}, route() {}, routeWebSocket() {}, pages() { return [] },
    newPage() {
      return {
        on() {}, setDefaultTimeout() {}, setContent() {}, goto() {},
        async evaluateHandle() {
          await pageRead()
          return {
            evaluate: fn => fn({ info }),
            async dispose() {
              // The old handle is retired just before the protocol's final check.
              if (existsSync('delivery')) renameSync('delivery', 'tick')
            },
          }
        },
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

async function adapter(root, { bootstrap, title, persist = false, site = origin, flags = ['--profile'], exercise }) {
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
    assert.ok(!value.includes(start.key) && !value.includes(marker) && !value.includes(id), 'Private data leaked')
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
    if (exercise) {
      const send = (...messages) => child.stdin.write(messages.map(line).join(''))
      const denied = async () => {
        const result = JSON.parse(await reply())
        assert.ok(result?.text === '@handoff' && Object.keys(result).length === 1, 'Expected a private handoff')
      }
      const visible = async () => assert.ok(JSON.parse(await reply()).text.startsWith('Snapshot '), 'Expected a snapshot')
      const stale = async () => {
        assert.ok(/^Stale browser snapshot/.test(JSON.parse(await reply()).text), 'Expected a stale snapshot')
      }
      await exercise({ send, denied, visible, stale, reads: async () => (await stat(join(root, 'reads'))).size })
    }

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

async function takeover({ send, denied, visible, reads }) {
  const before = await reads()
  send(inspect, grant, local, { ...inspect, grant: 'b'.repeat(24) },
    { ...inspect, expires: grant.started + 3000 }, { ...inspect, expires: now + 3001 })
  for (let i = 0; i < 5; i++) await denied()
  assert.equal(await reads(), before, 'Denied requests reached the page')
  send(initial, initial)
  await visible()
  await denied()

  await queueInspections(send)
  send(revoke, inspect)
  await denied()
  await denied()
  await denied()
  assert.equal(await reads(), before + 2, 'A stale or queued request reached the page')
  send(local)
  await visible()
}

// Hold the first read while the second one is queued under the same grant.
async function queueInspections(send) {
  const blocked = join(root, 'blocked')
  await writeFile(blocked, '')
  await writeFile(join(root, 'delay'), 'revoke')
  const watcher = watch(blocked)
  try {
    send(pending, inspect)
    await once(watcher, 'change', { signal: AbortSignal.timeout(2000) })
  } finally {
    watcher.close()
  }
}

async function replacement({ send, denied, visible, reads }) {
  const before = await reads()
  const next = randomBytes(12).toString('hex')
  send(grant)
  await queueInspections(send)
  send(revoke, { ...grant, grant: next, until: grant.started + 300000 }, inspect)
  await denied()
  await denied()
  await denied()
  assert.equal(await reads(), before + 1, 'A replacement grant inherited a queued read')
  send({ ...initial, grant: next })
  await visible()
  // An unrelated packet must not consume the replacement's fresh snapshot.
  send(inspect, { ...pending, grant: next, input: 'open ' + origin + '/', snapshot: 's2' })
  await denied()
  await visible()
  // Replaying the original grant after replacement must not restore access.
  send({ ...revoke, grant: next }, grant, inspect)
  await denied()
  assert.equal(await reads(), before + 3)
  send(revoke, local)
  await visible()
}

function rejectedGrant(signal) {
  return async ({ send, denied, visible, reads }) => {
    const before = await reads()
    send(signal, local)
    await denied()
    // Even if the adapter clock catches up, the rejected signal stays inert.
    await writeFile(join(root, 'advance'), String(now + 100))
    const fresh = { ...inspect, expires: now + 3100 }
    send({ ...fresh, input: 'scroll down', snapshot: 's1', expires: now + 3099 }, fresh, save)
    await denied()
    await denied()
    await denied()
    assert.equal(await reads(), before, 'A rejected grant reached the page')
    send(revoke, local)
    await visible()
    // A replay with a corrected time window cannot recover this grant.
    send(grant, fresh)
    await denied()
    assert.equal(await reads(), before + 1)
    send(revoke, local)
    await visible()
  }
}

async function restart({ send, denied, reads }) {
  const before = await reads()
  send(inspect)
  await denied()
  assert.equal(await reads(), before, 'Restart restored a previous grant')
}

function expiredSnapshot(stage) {
  return async ({ send, denied, visible, stale, reads }) => {
    send(grant, initial)
    await visible()
    const before = await reads()
    const delivery = stage === 'delivery'
    await writeFile(join(root, stage), String(pending.expires))
    send(delivery ? pending : { ...pending, input: 'open ' + origin + '/', snapshot: 's2' })
    await denied()
    const after = before + Number(delivery)
    assert.equal(await reads(), after)
    // Neither the old view nor a hidden successful read may authorize a retry.
    const expires = pending.expires + 3000
    send({ ...inspect, input: 'open ' + origin + '/', snapshot: delivery ? 's3' : 's2', expires: expires - 1 })
    await stale()
    assert.equal(await reads(), after)
    // A request timeout alone still permits a fresh inspection.
    send({ ...inspect, expires })
    await visible()
    send(revoke, local)
    await visible()
  }
}

async function rollback({ send, denied, visible, reads }) {
  send(grant, initial)
  await visible()
  const before = await reads()
  await writeFile(join(root, 'advance'), String(now - 10))
  send(pending) // The issue time is now in the future.
  await denied()
  await writeFile(join(root, 'advance'), String(now))
  send(inspect)
  await denied()
  assert.equal(await reads(), before)
  send(revoke, local)
  await visible()
  // An old grant arriving after takeover must not discard the local view.
  send(inspect, { input: 'open ' + origin + '/', snapshot: 's3' })
  await denied()
  await visible()
}

function expiry(share, deadline) {
  return async ({ send, denied, visible, reads }) => {
    const before = await reads()
    await writeFile(join(root, 'delay'), String(deadline))
    send(share, pending, inspect)
    await denied()
    await denied()
    assert.equal(await reads(), before + 1, 'Expected one in-flight read and no queued read')
    if (deadline === share.until) {
      send({ ...inspect, expires: deadline + 3000 })
      await denied()
    }
    send(revoke, local)
    await visible()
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
  const sealed = await adapter(root, { bootstrap: start, title: 'Fresh', persist: true, exercise: takeover })
  const saved = { ...start, sealed }
  await adapter(root, { bootstrap: { ...saved, key: randomBytes(32).toString('base64') } })
  await adapter(root, { bootstrap: { ...saved, scope: 'b'.repeat(64) } })
  await adapter(root, { bootstrap: saved, site: 'https://other.invalid' })
  await adapter(root, { bootstrap: saved, title: 'Reopened', exercise: restart })
  await adapter(root, { bootstrap: start, title: 'Fresh' })
  const expiring = { ...grant, started: now - 58000, until: now + 2000 }
  await adapter(root, { bootstrap: start, title: 'Fresh', exercise: expiry(expiring, expiring.until) })
  await adapter(root, { bootstrap: start, title: 'Fresh', exercise: expiry(grant, inspect.expires) })
  await adapter(root, { bootstrap: start, title: 'Fresh', exercise: replacement })
  for (const exercise of [rollback, expiredSnapshot('tick'), expiredSnapshot('delivery')]) {
    await adapter(root, { bootstrap: start, title: 'Fresh', exercise })
  }
  for (const signal of [
    { ...grant, started: now - 60000, until: now },
    { ...grant, started: now + 1, until: now + 60001 },
    { ...grant, until: grant.started + 360000 },
  ]) {
    const sealed = await adapter(root, {
      bootstrap: start, title: 'Fresh', persist: true, exercise: rejectedGrant(signal),
    })
    await adapter(root, { bootstrap: { ...start, sealed }, title: 'Reopened', exercise: restart })
  }
  console.log('PASS  Browser stdio isolates startup, private profile save and restart from ordinary actions')
  console.log('PASS  Profile takeover and deadlines suppress pending reads and queued inspections')
  console.log('PASS  Clock rollback blocks reuse and timed-out snapshots cannot authorize retries')
  console.log('PASS  Rejected grants allow local recovery and explicit save after revocation')
} finally {
  await rm(root, { recursive: true, force: true })
}
