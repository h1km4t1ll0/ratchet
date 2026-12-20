import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'

// The previous test installed a real packing program. A skill supplies an
// exact instruction, never permission to execute a command or choose a model.
export async function skillTimer({ api, sql, ns, waitFor, cfg, restartEngine, path, plan }) {
  const skill = 'morning-shipment'
  const text = 'How many boxes of 13 do I need for the items in units.txt? Return only the number.'
  const settings = { ...cfg, tools: 'read,list,skill' }
  const save = (input, base = '', reports) => api('saveSkill', { id: skill, input, base, reports })
  const inspect = () => api('inspectReportSkill', { id: skill })
  const enable = token => api('enableLocalReport', { token, decision: 'enable' })
  await api('config', settings)
  await save('/read units.txt')
  assert.equal(await inspect(), null)
  await save(text + ' Send the results.', '/read units.txt')
  assert.equal(await inspect(), null)
  await save(text.replace('13', '15'), text + ' Send the results.')
  assert.equal(await inspect(), null)
  await save(text, text.replace('13', '15'))
  const saved = await inspect()
  assert.match(saved.version, /^[a-f0-9]{32}$/)
  assert.deepEqual(saved, { version: saved.version, instruction: text, file: true, tool: plan.title, proof: plan.proof })
  const preview = (overrides = {}) => api('previewLocalReport', {
    id: plan.title, proof: plan.proof, minutes: '180', sourceKind: 'skill',
    input: skill, skillVersion: saved.version, ...overrides,
  })
  for (const change of [{ skillVersion: undefined }, { skillVersion: '1'.repeat(32) }, { id: 'packs_of_15' },
    { input: 'other' }, { proof: 'a'.repeat(64) }]) await assert.rejects(preview(change))
  await writeFile(path, '14')
  const review = await preview()
  assert.equal(review.result, '2')
  const id = await enable(review.token)
  assert.match(id, /^local-[a-f0-9]{32}$/)
  const latest = async () => (await api('state')).history.filter(r => r.id === id).at(-1)
  const current = async () => (await api('state')).jobs.find(j => j.id === id)
  const manual = async () => api('runJob', { id, receipt: 'status', guard: (await api('state')).runGuards[id] })
  assert.equal((await current()).sourceKind, 'skill')
  assert.doesNotMatch(JSON.stringify(await current()), /morning-shipment|units\.txt|skillVersion/)
  await restartEngine()
  // Use a quantity with a new result after the restart.
  await writeFile(path, '27\n')
  sql(`update ratchet_private.objects set value=jsonb_set(value::jsonb,'{next}','1')::text
    where space='${ns}' and key='jobs/${id}'`)
  await waitFor(async () => !!(await latest()), 'Skill report due after restart')
  const row = await latest()
  assert.equal(row.status, 'success')
  assert.equal(row.executable, plan.proof)
  assert.equal(row.scheduledFor, 1)
  assert.equal(row.result, '3')
  for (const [tools, error] of [['read', /Skill access is disabled/], ['skill', /File reading is disabled/]]) {
    await api('config', { ...cfg, tools })
    assert.deepEqual(await manual(), { id, ok: false })
    assert.match((await latest()).result, error)
  }
  await api('config', settings)
  const pending = await preview()
  const impact = () => api('skillReports', { id: skill })
  const replacement = 'Convert 7 hours to minutes'
  assert.equal(await impact(), id)
  await save(text, text)
  assert.equal((await inspect()).version, saved.version)
  await assert.rejects(save(replacement, text), /Linked reports changed/)
  await assert.rejects(api('deleteSkill', { id: skill, base: text, input: text }), /Linked reports changed/)
  // A stale editor must not cancel an unreviewed report even if the
  // number, tool, skill, interval and instruction all still match.
  const second = await enable((await preview()).token)
  assert.equal(await impact(), [id, second].sort().join(','))
  await assert.rejects(save(replacement, text, id), /Linked reports changed/)
  await api('unschedule', { id: second })
  assert.equal(await impact(), id)
  await assert.rejects(save(replacement, text, second), /Linked reports changed/)
  assert.equal((await inspect()).version, saved.version)
  assert.ok(!(await current()).revoked)
  await save(replacement, text, await impact())
  assert.equal(await impact(), '')
  assert.equal((await current()).next, 0)
  assert.equal((await current()).revoked, true)
  await save(text, 'Convert 7 hours to minutes')
  assert.notEqual((await inspect()).version, saved.version)
  await assert.rejects(enable(pending.token))
  await assert.rejects(preview(), /changed/)
  await assert.rejects(manual(), /revoked/)
  await assert.rejects(api('resumeJob', { id }), /revoked/)
  assert.equal((await api('messages', { id: 'job-' + id })).length, 3)
  assert.equal((await api('stats')).usage.count, 0)
  console.log('PASS  pinned skill after restart, live file, scheduler, separate permission checks, edit and revert')
}
