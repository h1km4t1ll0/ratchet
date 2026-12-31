import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'

// Exercise the real test-engine bridge with a synthetic foreground controller.
// No saved profile, credentials, site or browser process is needed here.
async function profileBridge(root, other, operator, drive) {
  const engine = process.env.RATCHET_TEST_ENGINE
  assert.match(engine || '', /^test_[a-f0-9]{16}$/)
  const label = 'Chromium profile · https://fixture.invalid · 12345678'
  const child = spawn('docker', ['exec', '-i', '-e', 'RATCHET_TENANT=default', engine,
    '/app/bin/ratchet', 'bridge', 'browser', label], { stdio: ['pipe', 'pipe', 'ignore'], timeout: 30000 })
  const closed = once(child, 'close')
  const local = { grant: '', until: 0 }
  const release = c => ({ grant: c.repeat(24), until: Date.now() + 60000 })
  let state = local, pings = 0, revoked = false
  const calls = []
  const reader = createInterface({ input: child.stdout })
  reader.on('line', line => {
    if (child.stdin.writableEnded) return
    const request = JSON.parse(line)
    if (request.ping) {
      pings++
      child.stdin.write(JSON.stringify(state) + '\n')
      return
    }
    calls.push(request)
    // Take over and grant a different share while the first read is pending.
    // A plausible late result must not reach the model or the conversation.
    if (!revoked) {
      revoked = true
      state = release('b')
    }
    const text = calls.length === 1 ? 'Snapshot s1 · private late content' : 'Snapshot s2 · approved sample'
    child.stdin.write(JSON.stringify({ text }) + '\n')
  })
  async function listed(grant) {
    for (let i = 0; i < 80; i++) {
      if (child.exitCode !== null) throw Error('Profile bridge stopped')
      const row = (await root('devices')).find(d => d.label === label)
      if (pings && (grant ? row?.device === 'browser-' + grant && row.until === state.until : !row)) return row
      await delay(75)
    }
    throw Error('Unexpected profile grant status')
  }
  try {
    await listed('')
    state = release('a')
    const first = await listed(state.grant)
    assert.deepEqual(await other('devices'), [])
    await assert.rejects(operator('devices'))
    const task = { id: 'profile-bridge', input: 'Inspect the sample', device: first.device }
    const inspect = JSON.stringify({ tool: 'computer', input: 'inspect' })
    await assert.rejects(drive('chat', task, (_, i) => {
      assert.equal(i, 0, 'A stale response reached the model')
      return inspect
    }, true, 'computer'), /stopped|timed out|disconnected/i)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].grant, 'a'.repeat(24))
    assert.doesNotMatch(JSON.stringify(await root('messages', task)), /private late content/)
    const second = await listed(state.grant)
    assert.notEqual(first.device, second.device)
    await assert.rejects(root('chat', task), /disconnected/)
    const reply = await drive('chat', { ...task, device: second.device }, (m, i) => {
      if (!i) return inspect
      assert.match(m.at(-1).content, /approved sample/)
      return 'OK'
    }, true, 'computer')
    assert.equal(reply, 'OK')
    assert.equal(calls[1].grant, 'b'.repeat(24))
    state = local
    await listed('')
    await assert.rejects(root('chat', { ...task, device: second.device }), /disconnected/)
    assert.equal(calls.length, 2)
  } finally {
    child.stdin.end()
    await closed
  }
  console.log('PASS  Dedicated browser discovery, changed grant during approved inspection and stale device rejection')
}

export async function testComputer(root, other, operator, drive) {
  await profileBridge(root, other, operator, drive)
  const child = spawn('scripts/computer', ['browser'], { stdio: ['ignore', 'inherit', 'inherit'] })
  try {
    let device
    for (let i = 0; i < 180 && !device; i++) {
      await delay(500)
      if (child.exitCode !== null) throw Error('Bridge exited')
      device = (await root('devices'))[0]?.device
    }
    assert.ok(device?.startsWith('browser-'))
    assert.deepEqual(await other('devices'), [])
    await assert.rejects(operator('devices'))
    const task = { id: 'computer-test', input: 'Inspect the field', device }
    await assert.rejects(other('chat', task), /disabled|disconnected/)
    await assert.rejects(operator('chat', task), /permissions/)
    await assert.rejects(root('chat', { ...task, access: 'read' }))
    const request = (input) => JSON.stringify({ tool: 'computer', input })
    await assert.rejects(
      drive('chat', { ...task, access: 'full' }, () => request('inspect'), false, 'computer'),
      /rejected/,
    )
    const output = await drive(
      'chat',
      task,
      (m, i) => {
        if (!i) return request('inspect')
        if (i === 1) {
          assert.match(m.at(-1).content, /1 INPUT @e1 textbox "Note"/)
          return request('fill @e1 Internal test')
        }
        if (i === 2) {
          assert.doesNotMatch(m.at(-1).content, /Internal test/)
          assert.match(m.at(-1).content, /2 BUTTON @e2 button "Show"/)
          return request('click 2')
        }
        assert.match(m.at(-1).content, /Internal test/)
        return 'OK'
      },
      true,
      'computer',
    )
    assert.equal(output, 'OK')
    assert.doesNotMatch(JSON.stringify(await root('messages', task)), /Internal test/)
  } finally {
    child.kill('SIGINT')
  }
  console.log('PASS  isolated Chromium inspect/fill/click, confirmation, redaction and tenant checks')
}
