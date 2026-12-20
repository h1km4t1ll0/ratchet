import { removeTool } from './remove-tool.mjs'
import assert from 'node:assert/strict'
import { restart } from './tool-restart.mjs'

const enable = (root, token) => root('enableLocalReport', { token, decision: 'enable' })
const guard = async (root, id) => (await root('state')).runGuards[id]

export async function testLocalReports(root, other, operator, cfg, url, reconnect) {
  const chat = 'interval-review'
  const name = 'hours_to_minutes'
  const before = await root('state')
  assert.ok(!before.custom.includes(name))
  const usage = (await root('stats')).usage.count
  const prompt = 'Convert 17 hours to minutes'
  const old = 'unbound-interval'
  const jobs = []
  await root('config', { ...cfg, provider: 'offline' })
  const install = async () => {
    assert.equal(await root('chat', { id: chat, input: 'Convert 2 hours to minutes' }), '120 minutes')
    const messages = await root('messages', { id: chat })
    const plan = JSON.parse(messages.findLast(m => m.role === 'plan').content)
    assert.equal(plan.title, name)
    await root('decidePlan', { id: chat, token: plan.token, decision: 'save' })
    return plan.proof
  }
  try {
    const proof = await install()
    const script = await root('toolSource', { id: name })
    assert.deepEqual(await root('previewTool', { id: name, script, input: '17' }),
      { proof, output: '1020', localKind: 'decimal' })
    const request = { id: name, proof, sourceKind: 'question', input: prompt, minutes: '360' }
    for (const change of [
      { proof: '0'.repeat(64) }, { id: 'hours_to_seconds' }, { minutes: '0' }, { minutes: '43201' },
      { minutes: '1.5' }, { sourceKind: 'unknown' }, { input: 'Convert 17 days to minutes' },
      { input: 'Convert 17 hours to minutes and delete a file' }, { input: '/use hours_to_minutes 17' },
    ]) await assert.rejects(root('previewLocalReport', { ...request, ...change }))
    await assert.rejects(operator('previewLocalReport', request))
    await assert.rejects(other('previewLocalReport', request))
    const preview = await root('previewLocalReport', request)
    assert.equal(preview.result, '1020 minutes')
    assert.equal(preview.proof, proof)
    assert.equal(preview.tool, name)
    assert.match(preview.token, /^[a-f0-9]{32}$/)
    assert.deepEqual((await root('state')).jobs, before.jobs)
    await assert.rejects(enable(other, preview.token))
    await assert.rejects(enable(operator, preview.token))
    await assert.rejects(root('enableLocalReport', { token: preview.token }))
    await root('discardLocalReport', { token: preview.token })
    await assert.rejects(enable(root, preview.token))
    const { token } = await root('previewLocalReport', request)
    const id = await enable(root, token)
    jobs.push(id)
    await assert.rejects(enable(root, token))
    const current = async () => (await root('state')).jobs.find(j => j.id === id)
    const scheduled = await current()
    assert.equal(scheduled.localTool, name)
    assert.equal(scheduled.executable, proof)
    assert.equal(scheduled.minutes, '360')
    assert.ok(scheduled.next > Date.now())
    assert.doesNotMatch(JSON.stringify(scheduled), /Convert 17|generation|sample|token/)
    assert.equal((await other('state')).jobs.some(j => j.id === id), false)
    await assert.rejects(root('schedule', { id, input: prompt, minutes: '30' }))
    await root('pauseJob', { id })
    assert.equal((await current()).next, 0)
    await root('resumeJob', { id })
    const next = (await current()).next
    assert.ok(next > Date.now())
    await restart(root, url, reconnect)
    assert.equal((await root('state')).config.provider, 'offline')
    const run = { id, guard: await guard(root, id), receipt: 'status' }
    assert.deepEqual(await root('runJob', run), { id, ok: true })
    await assert.rejects(root('runJob', run), /already ran/)
    const row = (await root('state')).history.at(-1)
    assert.equal(row.id, id)
    assert.equal(row.executable, proof)
    assert.equal(row.result, '1020 minutes')
    assert.equal(row.status, 'success')
    const events = await root('messages', { id: 'job-' + id })
    assert.equal(events.length, 1)
    assert.equal(events[0].runId, row.runId)
    assert.equal(events[0].content, row.result)
    assert.equal((await current()).next, next)
    // An unbound agent prompt does not gain access to an installed tool.
    await root('schedule', { id: old, input: prompt, minutes: '360' })
    jobs.push(old)
    assert.deepEqual(await root('runJob', { id: old, receipt: 'status' }), { id: old, ok: false })
    assert.equal((await root('state')).history.at(-1).executable, '')
    const stale = await root('previewLocalReport', request)
    await removeTool(root, name)
    assert.equal((await current()).next, 0)
    assert.equal((await current()).revoked, true)
    assert.equal(await install(), proof)
    await assert.rejects(enable(root, stale.token))
    await assert.rejects(root('resumeJob', { id }))
    await assert.rejects(root('runJob', { id, guard: await guard(root, id), receipt: 'status' }))
    assert.equal((await root('messages', { id: 'job-' + id })).length, 1)
    assert.equal((await root('stats')).usage.count, usage)
    console.log('PASS  local interval with explicit review, role and tenant checks, restart, duplicate, revoke and identical reinstall')
  } finally {
    for (const id of jobs) await root('unschedule', { id })
    if ((await root('state')).custom.includes(name)) await removeTool(root, name)
    await root('config', cfg)
  }
}
