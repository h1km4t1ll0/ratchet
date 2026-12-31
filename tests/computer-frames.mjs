// Standalone offline check. Pass a prepared .toolchain/computer directory to use its locked dependencies.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'

const bundle = resolve(process.argv[2] || '.toolchain/computer')
assert.ok(readFileSync(bundle + '/installed').equals(readFileSync('runtime/computer/package-lock.json')))

async function exercise(watch) {
  const name = 'ratchet-frames-' + randomUUID()
  const child = spawn('docker', [
    'run', '--name', name, '--pull=never', '--rm', '-i', '--init', '--platform', 'linux/amd64', '--user', '1000:1000',
    '--network', 'none', '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges',
    '--pids-limit', '128', '--memory', '1250m', '--tmpfs', '/tmp:rw,exec,nosuid,size=700m',
    '-e', 'HOME=/tmp', '-e', 'AWS_EXECUTION_ENV=AWS_Lambda_nodejs22.x',
    '-v', bundle + '/node_modules:/opt/hex/node_modules:ro',
    '-v', resolve('runtime/computer/browser.mjs') + ':/opt/hex/browser.mjs:ro',
    '-v', resolve('runtime/computer/browser-agent.mjs') + ':/opt/hex/browser-agent.mjs:ro',
    '-v', resolve('runtime/computer/browser-network.mjs') + ':/opt/hex/browser-network.mjs:ro',
    '-w', '/opt/hex', 'ubuntu:24.04', '/opt/hex/node_modules/node-linux-x64/bin/node',
    'browser.mjs', '', '', ...(watch ? ['--watch'] : []),
  ])
  const done = once(child, 'close')
  const timer = setTimeout(() => {
    child.stdin.end()
    spawnSync('docker', ['stop', '--time', '2', name], { timeout: 8000, stdio: 'ignore' })
    child.kill('SIGKILL')
  }, 60000)
  const replies = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  const frames = createInterface({ input: child.stderr })[Symbol.asyncIterator]()
  let snapshot
  async function command(input) {
    child.stdin.write(JSON.stringify({ input, snapshot }) + '\n')
    const reply = JSON.parse((await replies.next()).value)
    assert.deepEqual(Object.keys(reply), ['text'])
    assert.doesNotMatch(reply.text, /RATCHET_FRAME/)
    snapshot = reply.text.match(/^Snapshot (s\d+)/)?.[1]
    assert.ok(snapshot)
    return reply.text
  }
  async function frame() {
    const { value } = await Promise.race([
      frames.next(),
      delay(8000, undefined, { ref: false }).then(() => assert.fail('Timed out waiting for a browser frame')),
    ])
    const prefix = 'RATCHET_FRAME '
    assert.ok(value?.startsWith(prefix), 'Expected a separate browser frame')
    assert.ok(value.length + 1 <= 524288)
    const bytes = Buffer.from(value.slice(prefix.length), 'base64')
    assert.ok(prefix + bytes.toString('base64') === value)
    assert.equal(bytes.readUInt16BE(), 0xffd8)
    assert.equal(bytes.readUInt16BE(bytes.length - 2), 0xffd9)
    return bytes
  }
  try {
    assert.equal((await replies.next()).value, 'ready')
    assert.match(await command('inspect'), /1 INPUT/)
    assert.match(await command('fill @e1 First'), /2 BUTTON @e2 button/)
    if (watch) {
      await frame() // The initial frame may predate the first command.
      const start = performance.now()
      const first = await frame()
      assert.match(await command('fill 1 Second'), /2 BUTTON/)
      await frame()
      assert.ok(first.equals(await frame()), 'Changing the masked field changed the frame')
      assert.match(await command('click 2'), /Second/)
      await frame()
      assert.ok(!first.equals(await frame()), 'The updated page did not reach the viewer')
      assert.ok(performance.now() - start >= 4700, 'Expected at most one frame per second')
    } else {
      assert.match(await command('click 2'), /First/)
      await delay(1500)
    }
    child.stdin.end()
    assert.deepEqual(await done, [0, null])
    assert.ok((await replies.next()).done)
    if (!watch) assert.ok((await frames.next()).done, 'The default adapter must emit no frames')
  } finally {
    child.stdin.end()
    try { await done } finally { clearTimeout(timer) }
  }
}

await exercise(false)
await exercise(true)
console.log('PASS  Isolated Chromium preserves tool replies, masks field changes and requires opt-in for frames')
