// The test only observes the rendered state of a throwaway HTTPS site. No
// credentials, existing browser directories or external servers are involved.
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startProfile } from '../runtime/computer/browser-profile.mjs'

export const origin = 'https://fixture.invalid'
export const fixture = `<!doctype html><title>Offline fixture</title>
  <output></output>
  <button onclick="change(3600)">Sign in</button>
  <button onclick="change(0)">Sign out</button>
  <script>
    async function render() {
      const present = Boolean(await cookieStore.get('fixture'))
      document.querySelector('output').textContent = present ? 'Signed in' : 'Signed out'
    }
    function change(seconds) {
      document.cookie = 'fixture=yes; Secure; SameSite=Strict; Path=/; Max-Age=' + seconds
      render()
    }
    render()
  </script>`

function offline(options) {
  return {
    ...options,
    args: [...(options.args ?? []), '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND',
      '--disable-background-networking', '--disable-sync', '--use-mock-keychain', '--password-store=basic'],
  }
}

export async function runFixture(engine, options, bootstrap, action) {
  assert.ok(['sign-in', 'sign-out', 'signed-in', 'signed-out'].includes(action))
  const profile = await startProfile(engine, offline(options), origin, bootstrap)
  let save = false
  let sealed
  try {
    const { context } = profile
    await context.route('**/*', route => route.request().url() === origin + '/'
      ? route.fulfill({ contentType: 'text/html', body: fixture }) : route.abort())
    await context.routeWebSocket('**/*', socket => socket.close())
    const page = await context.newPage()
    page.setDefaultTimeout(5000)
    await page.goto(origin + '/')
    const expectStatus = text => page.getByText(text, { exact: true }).waitFor({ state: 'visible' })
    const signedIn = action === 'sign-out' || action === 'signed-in'
    await expectStatus(signedIn ? 'Signed in' : 'Signed out')
    if (action === 'sign-in' || action === 'sign-out') {
      await page.getByRole('button', { name: signedIn ? 'Sign out' : 'Sign in' }).click()
      await expectStatus(signedIn ? 'Signed out' : 'Signed in')
      save = true
    }
  } finally {
    sealed = await profile.close(save)
  }
  return sealed
}

function scope(tenant, name) {
  return createHash('sha256').update(JSON.stringify([tenant, name])).digest('hex')
}

export function freshFixture() {
  const key = randomBytes(32).toString('base64')
  return { profile: 'start', scope: scope('alpha', 'one'), key, sealed: '' }
}

export async function checkDenials(login) {
  assert.ok(login.sealed)
  // Denial must happen before Chromium launches, even with a valid archive.
  let attempted = false
  const stop = {
    launchPersistentContext() {
      attempted = true
      throw Error('Unexpected browser launch')
    },
  }
  for (const [site, changes] of [
    [origin, { key: freshFixture().key }],
    [origin, { scope: scope('beta', 'one') }],
    [origin, { scope: scope('alpha', 'two') }],
    ['https://other.invalid', {}],
  ]) {
    await assert.rejects(startProfile(stop, {}, site, { ...login, ...changes }))
    assert.equal(attempted, false)
  }
  await assert.rejects(startProfile(stop, {}, 'http://fixture.invalid', freshFixture()))
  assert.equal(attempted, false)
}

export async function checkProfile(engine, options) {
  const fresh = freshFixture()
  const login = { ...fresh, sealed: await runFixture(engine, options, fresh, 'sign-in') }
  await checkDenials(login)

  // Starting without the archive must be clean even while the signed-in
  // archive still exists. Each step opens and closes a new browser process.
  assert.ok((await runFixture(engine, options, fresh, 'signed-out')) === undefined)
  const logout = { ...fresh, sealed: await runFixture(engine, options, login, 'sign-out') }
  assert.ok(logout.sealed)
  assert.ok((await runFixture(engine, options, logout, 'signed-out')) === undefined)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const build = resolve('build')
  await mkdir(build, { recursive: true })
  const root = await mkdtemp(join(build, 'test-profile-'))
  try {
    process.env.HOME = process.env.TMPDIR = root
    const require = createRequire(new URL('../.toolchain/ui/package.json', import.meta.url))
    const { chromium } = require('playwright')
    const executablePath = process.env.RATCHET_TEST_CHROME
    await checkProfile(chromium, {
      ...(executablePath ? { executablePath } : { channel: 'chrome' }),
      env: { HOME: root, TMPDIR: root, PATH: process.env.PATH },
    })
    assert.ok(!(await readdir(root)).some(name => name.startsWith('ratchet-profile-')))
    console.log('PASS  Dedicated Chromium sign-in and logout survive restart, wrong key and scope denied')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}
