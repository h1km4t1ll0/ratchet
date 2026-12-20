import { removeTool } from './remove-tool.mjs'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'

// scripts/test owns this ephemeral namespace. Pin the container ID and the
// current loopback mapping before restarting only the disposable engine.
export async function restart(root, url, reconnect) {
  const name = process.env.RATCHET_TEST_ENGINE
  assert.match(name, /^test_[0-9a-f]{16}$/)
  const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', timeout: 60000 }).trim()
  const id = docker('inspect', '--type', 'container', '-f', '{{.Id}}', name)
  assert.match(id, /^[0-9a-f]{64}$/)
  const endpoint = () => {
    const address = docker('port', id, '7000/tcp')
    assert.match(address, /^127\.0\.0\.1:\d+$/)
    return 'http://' + address + '/api'
  }
  assert.equal(endpoint(), url)
  const start = () => docker('inspect', '-f', '{{.State.StartedAt}}', id)
  const before = start()
  docker('restart', id)
  assert.notEqual(start(), before)
  // Docker may assign a different ephemeral port after a restart.
  reconnect(endpoint())
  for (let i = 0; i < 15; i++) {
    try {
      await root('me')
      return
    } catch (error) {
      if (i === 14) throw error
      await delay(400)
    }
  }
}

export async function testToolRestart(root, cfg, url, reconnect) {
  const cases = [
    ['restart_text', 'Поместится ли в 12 байт: Привет', /^Да\./, 'Does this fit in 12 bytes: Привет!', /^No\./, 'false'],
    ['restart_time', 'Convert 3 hours to minutes', /^180 minutes$/, 'Сколько минут в 8 часах?', /^480 мин$/, '480'],
  ]
  await root('config', { ...cfg, provider: 'offline' })
  const usage = (await root('stats')).usage.count
  const approved = new Map()
  try {
    for (const [id, input, expected] of cases) {
      assert.match(await root('chat', { id, input }), expected)
      const rows = await root('messages', { id })
      const plan = JSON.parse(rows.findLast(row => row.role === 'plan').content)
      assert.match(plan.proof, /^[0-9a-f]{64}$/)
      await root('decidePlan', { id, token: plan.token, decision: 'save' })
      approved.set(id, plan)
    }
    await restart(root, url, reconnect)
    assert.equal((await root('state')).config.provider, 'offline')
    for (const [id, , , input, expected, observation] of cases) {
      const plan = approved.get(id)
      const result = await root('chat', { id, input })
      assert.match(result, expected)
      const rows = (await root('messages', { id })).slice(-4)
      assert.deepEqual(rows.map(row => row.role), ['user', 'action', 'observation', 'assistant'])
      assert.deepEqual(JSON.parse(rows[1].content), { tool: 'run_tool', path: plan.title, proof: plan.proof })
      assert.equal(rows[2].content, observation)
      assert.equal(rows[3].content, result)
      console.log('PASS  offline rerun after engine restart', plan.title, plan.proof, result)
    }
    assert.equal((await root('stats')).usage.count, usage)
  } finally {
    for (const { title } of approved.values()) await removeTool(root, title)
    await root('config', cfg)
  }
}
