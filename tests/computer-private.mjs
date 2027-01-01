import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { checkQueuedIsolation } from './computer-peers.mjs'

const label = 'Chromium profile · https://private.invalid · 87654321'
const local = { grant: '', until: 0 }
const nonce = () => randomBytes(12).toString('hex')

// Keep browser traffic synthetic. The test engine performs all authentication,
// request routing and approval checks, including validation after dispatch.
function controller(engine) {
  const child = spawn('docker', ['exec', '-i', '-e', 'RATCHET_TENANT=default', engine,
    '/app/bin/ratchet', 'bridge', 'browser', label], { stdio: ['pipe', 'pipe', 'ignore'], timeout: 45000 })
  const closed = once(child, 'close')
  let state = local, beats = 0, pending, failure, count = 0, holding = false
  child.stdin.on('error', error => { failure ??= error })
  const write = value => child.stdin.write(JSON.stringify(value) + '\n')
  createInterface({ input: child.stdout }).on('line', line => {
    if (child.stdin.writableEnded) return
    try {
      const request = JSON.parse(line)
      if (request.ping) {
        assert.equal(request.private, 1, 'Expected a session-aware bridge')
        beats++
        if (!holding) write(state)
      } else {
        assert.ok(!pending, 'Unexpected concurrent adapter request')
        pending = request
        count++
      }
    } catch (error) {
      failure = error
      child.stdin.end()
    }
  })
  async function wait(name, read) {
    const deadline = Date.now() + 5000
    do {
      if (failure) throw failure
      if (child.exitCode !== null || child.signalCode) throw Error('Private bridge stopped')
      const result = await read()
      if (result) return result
      await delay(50)
    } while (Date.now() < deadline)
    throw Error('Missing private browser ' + name)
  }
  return {
    wait,
    async publish(value) {
      state = value
      const before = beats
      await wait('heartbeat', () => beats > before)
    },
    async pauseHeartbeat() {
      holding = true
      const before = beats
      await wait('paused heartbeat', () => beats > before)
      return () => {
        holding = false
        write(state)
      }
    },
    async inspect() { return wait('inspection', () => pending) },
    get inspections() { return count },
    reply(text) {
      assert.ok(pending && Date.now() < pending.expires, 'The fixture must reply before the command deadline')
      pending = undefined
      write({ text })
    },
    async close() {
      child.stdin.end()
      await closed
      if (failure) throw failure
    },
  }
}

function publicFields(value, grant) {
  for (const key of ['pin', 'challenge', 'session', 'ticket', 'cookie', 'owner']) {
    assert.ok(!Object.hasOwn(value, key), 'Private metadata in public response')
  }
  for (const code of [grant.pin, grant.challenge]) {
    assert.ok(!JSON.stringify(value).includes(code), 'Pairing code in public response')
  }
}

async function forbiddenTarget(send, fields) {
  const task = { id: 'private-forbidden', input: 'Inspect the sample', ...fields }
  const turn = send('chat', task).then(() => null, error => error)
  const error = await Promise.race([turn, delay(3000, false, { ref: false })])
  if (error === false) await send('stop')
  assert.ok(error instanceof Error, 'An unpaired session could select the browser')
  assert.match(error.message, /disconnected|permissions/i)
}

async function hidden(send, fields) {
  const rows = await send('devices', fields)
  assert.ok(Array.isArray(rows) && rows.length === 0, 'Unpaired session saw a device or pairing code')
}

async function pair(bridge, owner, others, sibling) {
  await bridge.publish(local)
  await bridge.wait('local control', async () => !(await owner('devices')).length)
  const { username } = await owner('me')
  const challenge = nonce()
  await bridge.publish({ ...local, pair: username, challenge, reviewUntil: Date.now() + 30000 })
  const review = await bridge.wait('pairing code', async () =>
    (await owner('devices')).find(row => row.device === 'pairing'))
  const code = /^Chromium pairing · [a-f0-9]{16}$/
  assert.ok(code.test(review.label))
  assert.equal(review.until, 0, 'A pairing code must not be selectable')
  assert.ok(!JSON.stringify(review).includes(challenge))
  const pin = review.label.slice(-16)
  await forbiddenTarget(owner, { device: 'pairing' })
  for (const send of others) await hidden(send, { username })
  if (sibling) {
    const alternate = (await sibling('devices')).find(row => row.device === 'pairing')
    assert.ok(code.test(alternate?.label))
    assert.ok(alternate.label !== review.label, 'Two sessions received the same pairing code')
  }
  const grant = { grant: nonce(), until: Date.now() + 60000, owner: username, challenge, pin }
  await bridge.publish(grant)
  const active = await bridge.wait('device', async () =>
    (await owner('devices')).find(row => row.device === 'browser-' + grant.grant))
  assert.equal(active.label, label)
  assert.equal(active.until, grant.until)
  publicFields(active, grant)
  const copied = { tenant: 'default', username, owner: username, device: active.device, challenge, pin }
  const blocked = sibling ? [...others, sibling] : others
  for (const send of blocked) {
    await hidden(send)
    await hidden(send, copied)
    await forbiddenTarget(send, copied)
  }
  return { owner, blocked, grant, copied }
}

// Try a known ID from an unrelated session. A hidden request must also be
// protected against answers, approvals and denials sent directly to the API.
async function exclusive(bridge, pairing, op) {
  const { owner, blocked, grant, copied } = pairing
  const current = await bridge.wait(op, () => owner(op))
  publicFields(current, grant)
  for (const send of blocked) {
    const args = { ...copied, id: current.id, input: 'Untrusted answer' }
    assert.ok(await send(op) === null, 'Unpaired session saw a private queue')
    assert.ok(await send(op, copied) === null, 'Spoofed username exposed a private queue')
    for (const action of op === 'request' ? ['answer'] : ['approve', 'deny']) {
      await assert.rejects(send(action, args), /closed|not found|no such file|cannot load|already received|permissions/i)
    }
  }
  assert.equal((await owner(op))?.id, current.id, 'Unpaired session changed the pending request')
  return current
}

async function inspection(bridge, root, pairing, phase, peers) {
  const { owner, grant, copied } = pairing
  const id = 'private-' + phase
  const revoke = phase !== 'approved'
  if (revoke) assert.equal(grant.owner, 'bridge-peer', 'Never revoke the root test session')
  let done = false
  const turn = owner('chat', { id, device: copied.device, input: 'Inspect the sample' })
    .then(value => ({ value }), error => ({ error })).finally(() => { done = true })
  try {
    const prompt = await exclusive(bridge, pairing, 'request')
    await owner('answer', { id: prompt.id, input: JSON.stringify({ tool: 'computer', input: 'inspect' }) })
    const review = await exclusive(bridge, pairing, 'approval')
    assert.equal(review.tool, 'computer')
    assert.equal(review.input, 'inspect')
    assert.match(review.id, /^p-[0-9a-f]{32}$/)
    let deadline
    if (phase === 'queued') {
      // Revoke only after approval has produced an actual command file.
      // The waiter must recheck the session before dispatch, not time out.
      const resume = await bridge.pauseHeartbeat()
      deadline = Date.now() + 3000
      try {
        await owner('approve', { id: review.id })
        await checkQueuedIsolation(peers)
        await root('revokeSessions', { username: grant.owner })
      } finally {
        resume()
      }
    } else {
      await owner('approve', { id: review.id })
      const command = await bridge.inspect()
      assert.equal(command.input, 'inspect')
      assert.ok(command.grant === grant.grant)
      publicFields(command, grant)
      if (revoke) {
        await root('revokeSessions', { username: grant.owner })
        bridge.reply('Snapshot s2 · scroll 0/0\nPage "Fixture"\nVisible text "revoked private result"')
      } else {
        bridge.reply('Snapshot s1 · scroll 0/0\nPage "Fixture"\nVisible text "approved private result"')
        const observed = await exclusive(bridge, pairing, 'request')
        assert.match(observed.messages.at(-1).content, /approved private result/)
        await owner('answer', { id: observed.id, input: 'OK' })
      }
    }
    const result = await Promise.race([turn, delay(5000, {}, { ref: false })])
    if (revoke) {
      if (deadline) {
        assert.equal(bridge.inspections, 2, 'The revoked queued command reached the adapter')
        assert.ok(Date.now() < deadline, 'Queued revocation must fail before the command timeout')
      }
      assert.match(result.error?.message ?? '', /AUTH|disconnected|profile request stopped/i)
      await assert.rejects(owner('devices'), /AUTH/)
    } else assert.equal(result.value, 'OK')
    const messages = await root('messages', { id })
    assert.doesNotMatch(JSON.stringify(messages), /private result|Untrusted answer/)
    if (revoke) assert.ok(!messages.some(row => row.role === 'observation'))
  } finally {
    if (!done) await root('stop')
  }
}

export async function testPrivateComputer(root, other, operator, peers) {
  const { engine, peer, relogin } = peers
  const sibling = await relogin()
  const bridge = controller(engine)
  try {
    const first = await pair(bridge, root, [peer, other])
    await assert.rejects(operator('devices'), /permissions/i)
    await forbiddenTarget(operator, first.copied)
    await inspection(bridge, root, first, 'approved')
    // Replaying the same confirmation under a fresh selector still needs
    // a fresh review. Hold each state for a full heartbeat before checking.
    const replay = { ...first.grant, grant: nonce(), until: Date.now() + 60000 }
    await bridge.publish(local)
    await bridge.publish(replay)
    await bridge.publish(replay)
    await hidden(root)
    await forbiddenTarget(root, { device: 'browser-' + replay.grant })
    const second = await pair(bridge, peer, [root, other], sibling)
    await forbiddenTarget(root, first.copied)
    await inspection(bridge, root, second, 'revoked')
    await assert.rejects(sibling('devices'), /AUTH/)
    // Keep serving exactly the same active grant after revocation. A fresh
    // login under that name must not inherit the original session's access.
    const fresh = await relogin()
    await hidden(fresh)
    await forbiddenTarget(fresh, second.copied)
    const third = await pair(bridge, fresh, [root, other])
    await inspection(bridge, root, third, 'queued', peers)
    peers.peer = await relogin()
    await forbiddenTarget(peers.peer, third.copied)
    for (const send of [root, peers.peer, other]) {
      await hidden(send)
      assert.ok(await send('approval') === null)
      assert.ok(await send('request') === null)
    }
    await bridge.publish(local)
    const last = await pair(bridge, root, [peers.peer, other])
    let result
    const waiting = root('chat', { id: 'relay-takeover', input: 'Inspect the sample', device: last.copied.device })
      .then(value => { result = { value } }, error => { result = { error } })
    try {
      await bridge.wait('pending private request', () => root('request'))
      await bridge.publish(local)
      await bridge.wait('release after takeover', () => result)
      assert.match(result.error?.message ?? '', /profile request stopped|disconnected/i)
      assert.equal(await root('request'), null)
    } finally {
      if (!result) await root('stop')
      await waiting
    }
    assert.equal(bridge.inspections, 2, 'Only the two approved inspections may reach the browser')
  } finally {
    await bridge.close()
  }
  console.log('PASS  Session-specific pairing, private approvals and relay, revocation before and during inspection')
}
