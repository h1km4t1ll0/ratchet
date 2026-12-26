import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { proofTimeout } from '../custom.mjs'
import { restart } from '../integration/tool-restart.mjs'
import { localTimer } from './local-timer.mjs'

let url = process.env.TEST_API
const ns = process.env.RATCHET_TEST_ENGINE
const db = process.env.TEST_DATABASE
assert.match(ns, /^test_[0-9a-f]{16}$/)
assert.match(db, /^[0-9a-f]{64}$/)
assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/api$/)
let session = ''
async function api(op, args = {}) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { Cookie: session, 'Content-Type': 'application/json', 'X-Ratchet': '1' },
    body: JSON.stringify({ op, ...args }),
    signal: AbortSignal.timeout(proofTimeout),
  })
  const cookie = res.headers.get('set-cookie')
  if (cookie) session = cookie.split(';')[0]
  const payload = await res.json()
  if (payload.error || !res.ok) throw Error(payload.error || res.status)
  return payload.data
}
function sql(query) {
  return execFileSync('docker', ['exec', '-i', db, 'psql', '-qAt', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', 'ratchet'],
    { input: query, encoding: 'utf8', timeout: 15000 }).trim()
}
const id = 'weekly'
const current = async () => (await api('state')).jobs.find(j => j.id === id)
const pending = () => sql(`select value from ratchet_private.objects where space='${ns}' and key='pending-runs/weekly'`)
const writes = () => Number(sql("select count(*) from public.scan_test where key='snapshot/weekly/0'"))
const messages = () => api('messages', { id: 'job-' + id })
const history = async () => (await api('state')).history
async function waitFor(test, label) {
  const end = Date.now() + 55000
  while (!(await test())) {
    assert.ok(Date.now() < end, label)
    await delay(400)
  }
}
async function recover() {
  // Keep the fault active until the old process has stopped.
  await restart(api, url, address => { url = address })
  sql("update public.receipt_test set mode='normal'")
  await waitFor(() => !pending(), 'Pending receipt was not delivered')
  assert.deepEqual((await api('state')).pendingRuns, [])
}
await waitFor(() => api('me').then(m => m.setup).catch(() => false), 'Engine setup')
await api('bootstrap', { username: 'admin', password: randomBytes(22).toString('hex') })
assert.deepEqual((await api('state')).mcpServers, [])
const cfg = { provider: 'offline', model: '', tools: 'read,list', steps: '8', token: '' }
await api('config', cfg)
await api('createJob', {
  id, title: 'Folder check', offset: '0',
  cron: `0 ${(new Date().getUTCHours() + 6) % 24} * * *`,
  script: 'fn run() { hex::changes("."); hex::post("Scan complete"); }',
})
const { executable } = await current()
assert.match(executable, /^[0-9a-f]{64}$/)
assert.equal(writes(), 0)
sql(`update ratchet_private.objects set value=jsonb_set(value::jsonb,'{next}','1')::text
  where space='${ns}' and key='jobs/weekly'`)
await waitFor(() => sql('select is_called from public.publication_attempts') === 't', 'Scheduled publication')
assert.deepEqual((await api('state')).pendingRuns, [id])
const first = JSON.parse(pending())
const next = (await current()).next
assert.ok(next > Date.now())
assert.equal(first.phase, 'recorded')
assert.equal(first.executable, executable)
assert.equal(first.scheduledFor, 1)
assert.match(first.result, /Initial scan[\s\S]*Scan complete$/)
assert.equal(writes(), 1)
assert.deepEqual(await messages(), [])
assert.deepEqual(await history(), [])
await recover()
const [row] = await history()
assert.equal(row.runId, first.runId)
assert.equal(row.executable, executable)
assert.equal(row.status, 'success')
assert.equal(row.recovered, true)
assert.equal(row.result, first.result)
assert.equal((await messages())[0].content, first.result)
assert.equal((await messages())[0].runId, row.runId)
assert.equal((await current()).next, next)
assert.equal(writes(), 1)
console.log('PASS  real timer, reviewed runner and database rollback after chat insert, one snapshot and one recovered report')

await api('pauseJob', { id })
sql("update public.receipt_test set mode='record'")
await assert.rejects(api('runJob', { id, receipt: 'status' }), /Report delivery interrupted/)
const second = JSON.parse(pending())
assert.notEqual(first.runId, second.runId)
assert.equal(second.phase, 'reserved')
assert.equal(second.scheduledFor, 0)
assert.equal(writes(), 2)
await api('config', { ...cfg, tools: 'read' })
await recover()
const uncertain = (await history()).at(-1)
assert.equal(uncertain.runId, second.runId)
assert.equal(uncertain.status, 'unknown')
assert.equal(uncertain.ok, false)
assert.equal(uncertain.recovered, true)
assert.match(uncertain.result, /could not be confirmed/)
assert.equal((await messages()).at(-1).runId, second.runId)
assert.equal((await messages()).at(-1).role, 'error')
assert.equal((await current()).next, 0)
assert.equal(writes(), 2)
console.log('PASS  interrupted outcome stays unknown across restart and permission revocation without a second scan')

// Separate explicit runs get a new identity and use the latest permissions.
assert.deepEqual(await api('runJob', { id, receipt: 'status' }), { id, ok: false })
const last = (await history()).at(-1)
assert.equal(last.status, 'failed')
assert.equal(last.recovered, false)
assert.match(last.result, /Tool list is disabled/)
assert.equal((await current()).next, 0)
assert.equal(writes(), 2)
const tokens = [first.runId, second.runId, last.runId]
assert.equal(new Set(tokens).size, 3)
assert.deepEqual((await history()).map(r => r.runId), tokens)
assert.deepEqual((await messages()).map(r => r.runId), tokens)
assert.equal((await api('stats')).usage.count, 0)
console.log('PASS  distinct manual attempt blocked by revoked access, three receipts in both views and no model usage')

// Simulate response loss at the caller. The request, including the guard
// read before the click, is byte-for-byte identical after engine restart.
await api('config', cfg)
const revision = async () => (await api('state')).runGuards[id]
const guard = await revision()
assert.match(guard, /^[0-9a-f]{32}$/)
const attempt = { id, receipt: 'status', guard }
await api('runJob', attempt)
const changed = await revision()
assert.notEqual(changed, guard)
assert.equal(writes(), 3)
const fourth = (await history()).at(-1)
assert.equal(fourth.ok, true)
await restart(api, url, address => { url = address })
assert.equal(await revision(), changed)
await assert.rejects(api('runJob', attempt), /already ran. No new run started/)
assert.equal(writes(), 3)
assert.equal((await history()).length, 4)
assert.equal((await messages()).length, 4)
assert.equal((await history()).at(-1).runId, fourth.runId)
assert.equal(await revision(), changed)
assert.equal((await current()).next, 0)
assert.equal(pending(), '')
assert.deepEqual(await api('runJob', { ...attempt, guard: changed }), { id, ok: true })
assert.equal(writes(), 4)
assert.equal((await messages()).length, 5)
assert.equal((await history()).length, 5)
assert.notEqual((await history()).at(-1).runId, fourth.runId)
assert.equal((await api('stats')).usage.count, 0)
console.log('PASS  same manual request after restart cannot repeat a snapshot, a fresh explicit action can')

await localTimer({ api, sql, ns, waitFor, cfg, restartEngine: () => restart(api, url, address => { url = address }) })
