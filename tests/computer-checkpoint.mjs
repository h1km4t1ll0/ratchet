// Exercise the JSON-line boundary with no browser, network or local profile.
import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import { browserProtocol } from '../runtime/computer/browser-agent.mjs'

const origin = 'https://fixture.invalid'
const url = origin + '/Path_1/~section-2.0/'
const allowed = value => new URL(value).origin === origin
const capture = { checkpoint: 'capture' }
const restore = { checkpoint: 'restore', url, top: 87 }
const failure = { text: 'Browser checkpoint unavailable. Inspect the paired page and try again.' }

function fixture(options = {}) {
  let current = options.url ?? url
  let top = options.top ?? 86.9
  let navigate
  const calls = []
  const page = {
    on(event, handler) {
      assert.equal(event, 'framenavigated')
      navigate = () => handler(page)
    },
    mainFrame: () => page,
    url: () => current,
    async goto(target, config) {
      calls.push(['goto', target, config])
      if (options.error) throw new Error('PRIVATE')
      current = options.destination ?? target
      top = 0
      navigate()
      return {
        ok: () => !options.failed,
        url: () => current,
        request: () => ({ redirectedFrom: () => options.redirect ? {} : null }),
      }
    },
    async evaluate(fn, value) {
      calls.push(['evaluate', value])
      if (options.changed) { current = origin + '/other'; navigate() }
      const window = {
        get scrollY() { return top },
        scrollTo({ top: y, behavior }) {
          calls.push(['scrollTo', y, behavior])
          if (!options.clamped) top = y
        },
      }
      return runInNewContext('(' + fn + ')(value)', { window, value })
    },
    async evaluateHandle() {
      calls.push(['inspect'])
      if (options.race) { current = origin + '/changed'; navigate() }
      const info = { title: 'Visible', text: 'Example', top, bottom: 900, rows: [], serial: 0 }
      return { evaluate: async fn => fn({ info }), dispose: async () => {} }
    },
  }
  return { send: browserProtocol(page, allowed, options.disabled ? '' : origin), calls }
}

for (const disabled of [true, false]) {
  const { send, calls } = fixture({ disabled })
  const invalid = [{ ...capture, input: 'inspect' }, { ...capture, snapshot: 's1' },
    { ...restore, input: 'inspect' }, { ...restore, extra: true }, { checkpoint: 'other' },
    { checkpoint: 'restore', url }, { checkpoint: null }, { ...capture, top: 0 }]
  if (disabled) invalid.push(capture, restore)
  for (const command of invalid) assert.deepEqual(await send(command), failure)
  assert.deepEqual(calls, [])
  assert.match((await send({ input: 'inspect' })).text, /^Snapshot s1 /)
  assert.match((await send({ input: 'checkpoint capture' })).text, /stale|unavailable/i)
}

for (const target of [null, 8, 'about:blank', origin, 'http://fixture.invalid/', 'https://other.invalid/',
  'https://u:p@fixture.invalid/', 'https://fixture.invalid:443/', origin + '.evil/', ...[
    '//', '/a//b', '/./', '/..', '/abc/../', '/%2E', '/a?query', '/#fragment', '/hello world',
    '/a\\b', '/é', '/bad\n', '/' + 'x'.repeat(1024 - origin.length),
  ].map(path => origin + path)]) {
  const { send, calls } = fixture({ url: target ?? 'about:blank' })
  assert.deepEqual(await send({ ...restore, url: target }), failure)
  assert.deepEqual(await send(capture), failure)
  assert.deepEqual(calls, [])
}
for (const top of [-1, 10000001, 1.1, null, false, '3', {}, NaN, Infinity]) {
  const { send, calls } = fixture()
  assert.deepEqual(await send({ ...restore, top }), failure)
  assert.deepEqual(calls, [])
}
for (const options of [{ top: -1 }, { top: 10000001 }, { changed: true }]) {
  assert.deepEqual(await fixture(options).send(capture), failure)
}
for (const options of [{ error: true }, { failed: true }, { destination: origin + '/oops' },
  { redirect: true }, { clamped: true }, { race: true }, { changed: true }]) {
  assert.deepEqual(await fixture(options).send(restore), failure)
}

const local = fixture()
assert.deepEqual(await local.send(capture), { url, top: 87 })
assert.deepEqual(local.calls, [['evaluate', undefined]])
for (const [target, top] of [[origin + '/', 0], [url, 87], [origin + '/' + 'z'.repeat(1023 - origin.length), 10000000]]) {
  const { send, calls } = fixture()
  await send({ input: 'inspect' })
  const result = await send({ ...restore, url: target, top })
  assert.ok(result.text.startsWith('Snapshot s2 · scroll ' + top + '/'))
  assert.match((await send({ input: 'scroll down', snapshot: 's1' })).text, /stale/i)
  assert.deepEqual(calls.filter(([op]) => op !== 'evaluate'), [
    ['inspect'], ['goto', target, { waitUntil: 'domcontentloaded', timeout: 12000 }],
    ['scrollTo', top, 'instant'], ['inspect'],
  ])
}
console.log('PASS  Opt-in browser checkpoint validates exact targets and scroll, returning a fresh snapshot')
