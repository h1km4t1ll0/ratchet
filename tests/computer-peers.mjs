import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'

// Only create accounts in the disposable engine started by scripts/test.
function engineAddress() {
  const name = process.env.RATCHET_TEST_ENGINE
  assert.equal(process.env.RATCHET_TEST_COMPUTER, '1')
  assert.match(name || '', /^test_[0-9a-f]{16}$/)
  const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', timeout: 10000 }).trim()
  const engine = docker('inspect', '--type', 'container', '-f', '{{.Id}}', name)
  assert.match(engine, /^[0-9a-f]{64}$/)
  const address = docker('port', engine, '7000/tcp')
  assert.match(address, /^127\.0\.0\.1:\d+$/)
  const url = 'http://' + address + '/api'
  assert.equal(url, process.env.TEST_API)
  return { engine, url }
}

async function login(url, account) {
  let cookie = ''
  async function send(op, args = {}) {
    const response = await fetch(url, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
      headers: { 'X-Ratchet': '1', 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ op, ...args }),
    })
    if (op === 'login') cookie = response.headers.get('set-cookie')?.split(';')[0] || ''
    const { data, error } = await response.json()
    if (!response.ok || error) throw Error(error || response.status)
    return data
  }
  await send('login', account)
  const identity = await send('me')
  assert.equal(identity.authenticated, true)
  assert.equal(identity.tenant, account.tenant)
  assert.equal(identity.username, account.username)
  assert.equal(identity.role, 'admin')
  return send
}

export async function withComputerPeers(root, run) {
  const { engine, url } = engineAddress()
  const account = tenant => ({ tenant, username: 'bridge-peer', password: randomBytes(22).toString('hex') })
  const member = account('default')
  const collision = account('default-computer-browser')
  const owner = await root('me')
  assert.equal(owner.tenant, member.tenant)
  assert.equal(owner.role, 'admin')
  assert.notEqual(owner.username, member.username)
  assert.equal((await root('state')).config.provider, 'relay')
  await root('addMember', { ...member, role: 'admin' })
  try {
    const peer = await login(url, member)
    // scripts/test removes accounts, sessions and audit rows by installation.
    // Only poll this tenant's queues. Never create objects or chat events there.
    await root('createTenant', collision)
    const outsider = await login(url, collision)
    try {
      await run({ engine, peer, outsider, relogin: () => login(url, member) })
    } finally {
      await outsider('logout')
    }
  } finally {
    await root('removeMember', { username: member.username })
  }
}

// While the controller holds a heartbeat, wait for the real mailbox to
// exist. Accept either path so the original broker fails on the API leak,
// not on a missing file. Never read or modify the queued command here.
export async function checkQueuedIsolation({ engine, outsider }) {
  const wait = `
    i=0
    until test -f /app/.ratchet/default-computer.browser.request ||
          test -f /app/.ratchet/default-computer-browser-request; do
      i=$((i + 1))
      test "$i" -lt 80 || exit 1
      sleep 0.05
    done`
  await promisify(execFile)('docker', ['exec', engine, 'sh', '-ec', wait], { timeout: 5000 })
  assert.equal(await outsider('request'), null, 'A tenant could read another workspace’s queued browser command')
}

// A second administrator can review a shared device request. Neither a
// different tenant nor the same workspace's operator may decide it.
export async function peerReview(root, operator, { peer, outsider }, task, renew) {
  let done = false
  const turn = root('chat', task).then(() => null, error => error).finally(() => { done = true })
  async function pending(op) {
    for (let i = 0; i < 100 && !done; i++) {
      const request = await root(op)
      if (request) return request
      await delay(50)
    }
    throw Error('Missing computer ' + op)
  }
  try {
    const request = await pending('request')
    await root('answer', { id: request.id, input: JSON.stringify({ tool: 'computer', input: 'inspect' }) })
    const review = await pending('approval')
    assert.equal(review.tool, 'computer')
    assert.equal(review.input, 'inspect')
    assert.deepEqual(await peer('approval'), review)
    assert.equal(await outsider('approval'), null)
    const decision = { id: review.id }
    await assert.rejects(outsider('approve', decision), /already closed/i)
    await assert.rejects(operator('approve', decision), /permissions/i)
    if (renew) await renew()
    await peer(renew ? 'approve' : 'deny', decision)
    await assert.rejects(root('approve', decision), /already closed/i)
    // A buggy approval must not strand the suite waiting for a model reply.
    const error = await Promise.race([turn, delay(8000, null, { ref: false })])
    assert.ok(error instanceof Error, 'Unexpected success after denial or grant change')
    assert.match(error.message, renew ? /disconnected/i : /rejected/i)
  } finally {
    if (!done) {
      await root('stop')
      await turn
    }
  }
}
