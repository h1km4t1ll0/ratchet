import assert from 'node:assert/strict'

// A tool request on the final turn is inert. Interactive chat shows its stop
// notice, but a scheduled report must not record that notice as a success.
export async function testFinalTurn(root, cfg, drive) {
  const id = 'incomplete-report'
  const session = { id: 'job-' + id }
  const input = 'Give the latest inventory'
  const call = () => JSON.stringify({ tool: 'list', path: '.' })
  const stopped = /^Hex stopped without a final answer/
  await root('config', { ...cfg, steps: '1' })
  await root('schedule', { id, input, minutes: '60' })
  try {
    assert.match(await drive('chat', { id: 'interactive-budget', input }, call), stopped)
    const request = { id, receipt: 'status' }
    const result = await drive('runJob', request, call)
    const last = (await root('state')).history.at(-1)
    assert.equal(last.id, id)
    assert.equal(last.ok, false, 'a stop notice is not a report')
    assert.match(last.result, /^Task failed\. Hex stopped without a final answer/)
    assert.deepEqual(result, { id, ok: false })
    const log = await root('messages', session)
    assert.deepEqual(log.map(m => m.role), ['user', 'error'])
    assert.match(log[1].content, stopped)
    assert.deepEqual(await drive('runJob', request, () => 'Complete'), { id, ok: true })
    assert.equal((await root('messages', session)).at(-1).content, 'Complete')
    assert.equal((await root('state')).history.at(-1).ok, true)
  } finally {
    await root('config', cfg)
    await root('unschedule', { id })
  }
  console.log('PASS  incomplete final turns fail the task and preserve the interactive stop notice')
}
