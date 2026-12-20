import { skillTimer } from './skill-timer.mjs'
import assert from 'node:assert/strict'
import { symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export async function localTimer({ api, sql, ns, waitFor, cfg, restartEngine }) {
  const workspace = process.env.RATCHET_WORK
  const path = join(workspace, 'units.txt')
  const chat = 'warehouse'
  const input = 'How many boxes of 13 do I need for 39 items? Answer with just the number.'
  assert.equal(await api('chat', { id: chat, input }), '3')
  const plan = JSON.parse((await api('messages', { id: chat })).findLast(m => m.role === 'plan').content)
  assert.equal(plan.title, 'packs_of_13')
  await api('decidePlan', { id: chat, token: plan.token, decision: 'save' })
  const review = (input = 'units.txt') => api('previewLocalReport', {
    id: plan.title, proof: plan.proof, sourceKind: 'file', input, minutes: '180',
  })
  const enable = token => api('enableLocalReport', { token, decision: 'enable' })
  await writeFile(path, '40\n')
  await symlink(path, join(workspace, 'alias.txt'))
  for (const name of ['alias.txt', '../units.txt', './units.txt', 'nested/units.txt', 'missing.txt']) {
    await assert.rejects(review(name), /could not read/)
  }
  for (const data of ['A'.repeat(16385), '5\n6', '5\0', Buffer.from([255]), '-3']) {
    await writeFile(path, data)
    await assert.rejects(review())
  }
  await writeFile(path, '40\n')
  const first = await review()
  assert.equal(first.result, '4')
  await writeFile(path, '39\r\n')
  await assert.rejects(enable(first.token), /expired or changed/)
  await api('discardLocalReport', { token: first.token })
  const second = await review()
  assert.equal(second.result, '3')
  const id = await enable(second.token)
  assert.match(id, /^local-[a-f0-9]{32}$/)
  const rows = async () => (await api('state')).history.filter(r => r.id === id)
  const events = () => api('messages', { id: 'job-' + id })
  const manual = async () => api('runJob', { id, receipt: 'status', guard: (await api('state')).runGuards[id] })
  await restartEngine()
  await writeFile(path, '53')
  sql(`update ratchet_private.objects set value=jsonb_set(value::jsonb,'{next}','1')::text
    where space='${ns}' and key='jobs/${id}'`)
  await waitFor(async () => (await rows()).length > 0, 'File report after restart')
  const [row] = await rows()
  assert.equal(row.scheduledFor, 1)
  assert.equal(row.status, 'success')
  assert.equal(row.executable, plan.proof)
  assert.equal(row.result, '5')
  assert.equal((await events()).length, 1)
  assert.equal((await events())[0].content, row.result)
  assert.equal((await events())[0].runId, row.runId)
  // The workspace file browser lists the file independently of this report.
  const { files, ...state } = await api('state')
  assert.deepEqual(files, ['alias.txt', 'units.txt'])
  assert.doesNotMatch(JSON.stringify({ state, events: await events() }), /units\.txt/)
  await api('config', { ...cfg, tools: 'list' })
  await writeFile(path, '91\n')
  assert.deepEqual(await manual(), { id, ok: false })
  assert.equal((await rows()).at(-1).result, 'Task failed. File reading is disabled.')
  await api('config', cfg)
  assert.deepEqual(await manual(), { id, ok: true })
  assert.deepEqual((await rows()).map(r => r.result), ['5', 'Task failed. File reading is disabled.', '7'])
  assert.deepEqual((await events()).map(e => e.content), (await rows()).map(r => r.result))
  assert.equal((await api('stats')).usage.count, 0)
  console.log('PASS  local timer reads a new value after restart, enforces current permissions and never calls a model')
  await skillTimer({ api, sql, ns, waitFor, cfg, restartEngine, path, plan })
}
