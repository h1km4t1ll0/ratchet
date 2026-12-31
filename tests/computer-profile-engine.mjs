// Test-only Playwright entry point for the host fixture. Keep the adapter's
// routing decision and serve a local document in place of its network request.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { origin, fixture } from './computer-profile.mjs'

const require = createRequire(new URL('../.toolchain/ui/package.json', import.meta.url))
const engine = require('playwright').chromium

export const chromium = {
  async launchPersistentContext(directory, options) {
    assert.ok(options.args.includes('--proxy-bypass-list=<-loopback>;' + origin + ':443'))
    assert.equal(options.serviceWorkers, 'block')
    assert.equal(options.acceptDownloads, false)
    const executablePath = process.env.RATCHET_TEST_CHROME
    const context = await engine.launchPersistentContext(directory, {
      ...options, ...(executablePath ? { executablePath } : { channel: 'chrome' }), timeout: 15000,
      env: { HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, PATH: process.env.PATH },
      args: [...options.args.filter(arg => !arg.startsWith('--host-resolver-rules=')),
        '--host-resolver-rules=MAP * ~NOTFOUND', '--use-mock-keychain', '--password-store=basic'],
    })
    const route = context.route.bind(context)
    context.route = (glob, handle) => route(glob, r => handle({
      request: () => r.request(),
      abort: () => r.abort(),
      continue: () => r.request().url() === origin + '/'
        ? r.fulfill({ contentType: 'text/html', body: fixture }) : r.abort(),
    }))
    return context
  },
}
