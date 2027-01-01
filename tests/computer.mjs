import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { checkQueuedIsolation, peerReview, withComputerPeers } from './computer-peers.mjs'
import { testPrivateComputer } from './computer-private.mjs'

// Exercise the real test-engine bridge with a synthetic foreground controller.
// No saved profile, credentials, site or browser process is needed here.
async function profileBridge(root, other, operator, drive, peers) {
  const { engine, peer, outsider } = peers
  const label = 'Chromium profile · https://fixture.invalid · 12345678'
  const child = spawn('docker', ['exec', '-i', '-e', 'RATCHET_TENANT=default', engine,
    '/app/bin/ratchet', 'bridge', 'browser', label], { stdio: ['pipe', 'pipe', 'ignore'], timeout: 45000 })
  const closed = once(child, 'close')
  const local = { grant: '', until: 0 }
  const release = c => ({ grant: c.repeat(24), until: Date.now() + 60000 })
  let state = local, pings = 0, hold = null
  const resume = Promise.withResolvers()
  const short = 'd'.repeat(24)
  let received, replied, rechecked, takeoverReply, takeoverCheck
  const calls = []
  const probes = []
  const reader = createInterface({ input: child.stdout })
  reader.on('line', async line => {
    if (child.stdin.writableEnded) return
    const request = JSON.parse(line)
    if (request.ping) {
      pings++
      if (hold) {
        hold.resolve()
        hold = null
        await resume.promise
        if (child.stdin.writableEnded) return
      }
      // Start the short grant on publication, independent of the ping interval.
      if (state.grant === short && !state.until) state.until = Date.now() + 2300
      if (takeoverReply && !takeoverCheck) takeoverCheck = Date.now()
      if (replied && !rechecked) rechecked = Date.now()
      child.stdin.write(JSON.stringify(state) + '\n')
      return
    }
    calls.push(request)
    if (request.grant === short) {
      received = Date.now()
      await delay(Math.max(0, state.until + 80 - received))
      if (child.stdin.writableEnded) return
      replied = Date.now()
      const text = 'Snapshot s3 · scroll 0/0\nPage "Fixture"\nVisible text "expired content"'
      child.stdin.write(JSON.stringify({ text }) + '\n')
      return
    }
    // The mailbox is occupied until this reply. The tenant named
    // default-computer-browser used to alias the default browser's queue.
    probes.push(await outsider('request').catch(error => error))
    if (child.stdin.writableEnded) return
    // Take over and grant a different share while the first read is pending.
    // A plausible late result must not reach the model or the conversation.
    if (calls.length === 1) {
      state = release('b')
      takeoverReply = Date.now()
    }
    const text = calls.length === 1
      ? 'Snapshot s1 · scroll 0/0\nPage "Fixture"\nVisible text "private late content"'
      : 'Snapshot s2 · scroll 0/0\nPage "Fixture"\nVisible text "approved sample"'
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
  async function staysHidden(candidate, beats) {
    const target = pings + beats
    state = candidate
    for (let i = 0; i < 80 && pings < target; i++) {
      if (child.exitCode !== null) throw Error('Profile bridge stopped')
      assert.deepEqual(await root('devices'), [])
      await delay(75)
    }
    assert.ok(pings >= target, 'Expected a live bridge while rejecting a retired grant')
    assert.deepEqual(await peer('devices'), [])
  }
  async function rejectStale(send, task) {
    // An accidentally accepted selector can otherwise hold the workspace
    // for the entire relay timeout, even after the test client gives up.
    let done = false
    const turn = send('chat', task).then(() => null, error => error).finally(() => { done = true })
    try {
      const error = await Promise.race([turn, delay(5000, null, { ref: false })])
      assert.ok(error instanceof Error, 'A stale device reached the relay')
      assert.match(error.message, /disconnected/)
    } finally {
      if (!done) await root('stop')
    }
  }
  try {
    await listed('')
    assert.deepEqual(await peer('devices'), [])
    state = release('c')
    const pending = await listed(state.grant)
    assert.equal((await peer('devices'))[0]?.device, pending.device)
    assert.deepEqual(await outsider('devices'), [])
    await peerReview(root, operator, peers, {
      id: 'profile-review', input: 'Inspect the sample', device: pending.device,
    }, async () => {
      state = release('a')
      await listed(state.grant)
    })
    assert.equal(calls.length, 0, 'An approval from the previous grant reached the adapter')
    const first = await listed(state.grant)
    assert.notEqual(first.device, pending.device)
    assert.equal((await peer('devices'))[0]?.device, first.device)
    assert.deepEqual(await other('devices'), [])
    await assert.rejects(operator('devices'))
    const task = { id: 'profile-bridge', input: 'Inspect the sample', device: first.device }
    const inspect = JSON.stringify({ tool: 'computer', input: 'inspect' })
    const staleRead = args => assert.rejects(drive('chat', args, (_, i) => {
      assert.equal(i, 0, 'A stale response reached the model')
      return inspect
    }, true, 'computer'), /stopped|timed out|disconnected/i)
    // Older brokers deleted the request before calling the adapter. Stop
    // at a ping so the outsider also probes the queue before consumption.
    hold = Promise.withResolvers()
    await Promise.race([hold.promise, delay(3000, null, { ref: false })])
    assert.equal(hold, null, 'Missing bridge heartbeat')
    const results = await Promise.allSettled([
      staleRead(task),
      checkQueuedIsolation(peers).finally(resume.resolve),
    ])
    for (const result of results) if (result.status === 'rejected') throw result.reason
    assert.equal(calls.length, 1)
    assert.deepEqual(probes, [null])
    assert.equal(calls[0].grant, 'a'.repeat(24))
    assert.ok(takeoverReply <= takeoverCheck && takeoverCheck < calls[0].expires,
      'Takeover must reject a timely reply before the request times out')
    assert.doesNotMatch(JSON.stringify(await root('messages', task)), /private late content/)
    const second = await listed(state.grant)
    assert.notEqual(first.device, second.device)
    assert.equal((await peer('devices'))[0]?.device, second.device)
    await rejectStale(root, task)
    await rejectStale(peer, task)
    const reply = await drive('chat', { ...task, device: second.device }, (m, i) => {
      if (!i) return inspect
      assert.match(m.at(-1).content, /approved sample/)
      return 'OK'
    }, true, 'computer')
    assert.equal(reply, 'OK')
    assert.deepEqual(probes, [null, null])
    assert.equal(calls[1].grant, 'b'.repeat(24))
    assert.doesNotMatch(JSON.stringify(await peer('messages', task)), /private late content|approved sample/)
    state = local
    await listed('')
    assert.deepEqual(await peer('devices'), [])
    await rejectStale(root, { ...task, device: second.device })
    assert.equal(calls.length, 2)

    // Keep returning the original grant, including its original deadline.
    // The broker must discard a late snapshot even without an explicit takeover.
    state = { grant: short, until: 0 }
    const expiring = await listed(short)
    const last = { ...task, id: 'profile-expiry', device: expiring.device }
    await staleRead(last)
    assert.equal(calls.length, 3)
    assert.equal(calls[2].grant, short)
    assert.ok(received < expiring.until && expiring.until < replied, 'The grant must expire in flight')
    assert.ok(replied <= rechecked && rechecked < calls[2].expires, 'The independent command deadline must still be valid')
    assert.doesNotMatch(JSON.stringify(await root('messages', last)), /expired content/)
    await listed('')
    assert.deepEqual(await peer('devices'), [])

    // A previous grant cannot return with a longer lifetime, even after
    // an intervening different grant and an explicit local heartbeat.
    await staysHidden(local, 1)
    await staysHidden({ grant: calls[1].grant, until: second.until + 60000 }, 2)
    state = release('e')
    const fresh = await listed(state.grant)
    assert.equal((await peer('devices'))[0]?.device, fresh.device)
    assert.notEqual(fresh.device, second.device)
    // Extending a currently active deadline is not another reviewed grant.
    state = { ...state, until: fresh.until + 60000 }
    await listed('')
    await staysHidden(state, 2)
    await staysHidden(local, 1)
    assert.equal(calls.length, 3)
  } finally {
    resume.resolve()
    child.stdin.end()
    await closed
  }
  console.log('PASS  Two admins, queued and dispatched mailbox isolation, renewal, expiry and replay rejection')
}

export async function testComputer(root, other, operator, drive) {
  await withComputerPeers(root, async peers => {
    await profileBridge(root, other, operator, drive, peers)
    await testPrivateComputer(root, other, operator, peers)
    await temporaryBrowser(root, other, operator, drive, peers)
  })
}

async function temporaryBrowser(root, other, operator, drive, peers) {
  const child = spawn('scripts/computer', ['browser'], {
    stdio: ['ignore', 'inherit', 'inherit'], env: { ...process.env, RATCHET_TENANT: 'default' },
  })
  try {
    let device
    for (let i = 0; i < 180 && !device; i++) {
      await delay(500)
      if (child.exitCode !== null) throw Error('Bridge exited')
      device = (await root('devices'))[0]?.device
    }
    assert.ok(device?.startsWith('browser-'))
    assert.equal((await peers.peer('devices'))[0]?.device, device)
    assert.deepEqual(await peers.outsider('devices'), [])
    assert.deepEqual(await other('devices'), [])
    await assert.rejects(operator('devices'))
    const task = { id: 'computer-test', input: 'Inspect the field', device }
    await assert.rejects(other('chat', task), /disabled|disconnected/)
    await assert.rejects(operator('chat', task), /permissions/)
    await assert.rejects(root('chat', { ...task, access: 'read' }))
    await peerReview(root, operator, peers, { ...task, id: 'temporary-review' })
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
