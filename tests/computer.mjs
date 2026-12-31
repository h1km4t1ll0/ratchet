import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'

export async function testComputer(root, other, operator, drive) {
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
