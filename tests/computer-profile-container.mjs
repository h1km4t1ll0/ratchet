// One offline round inside a disposable container. Only the parent test reads
// this private pipe. Browser output and profile data never reach the terminal.
import chromium from '@sparticuz/chromium'
import { chromium as engine } from 'playwright-core'
import assert from 'node:assert/strict'
import { readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { text } from 'node:stream/consumers'
import { checkDenials, runFixture } from './computer-profile.mjs'

try {
  assert.ok(!process.stdin.isTTY && !process.stdout.isTTY)
  const action = process.argv[2]
  const bootstrap = JSON.parse(await text(process.stdin))
  let sealed
  if (action === 'denials') {
    await checkDenials(bootstrap)
  } else {
    sealed = await runFixture(engine, {
      executablePath: await chromium.executablePath(),
      args: ['--disable-gpu', '--disable-dev-shm-usage', '--disable-quic', '--disable-extensions',
        '--force-webrtc-ip-handling-policy=disable_non_proxied_udp'],
    }, bootstrap, action)
  }
  assert.ok(!(await readdir(tmpdir())).some(name => name.startsWith('ratchet-profile-')))
  process.stdout.write(JSON.stringify({ sealed: sealed ?? '' }))
} catch {
  process.exitCode = 1
}
