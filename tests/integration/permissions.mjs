import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, unlinkSync } from 'node:fs'

export async function testPermissions(root, operator, drive, cfg, job) {
  await drive('chat', { id: 'job-' + job.id, input: 'What changed?' }, (messages) => {
    assert.ok(
      messages.some((m) => m.content.includes('Scheduled task report') && m.content.includes('No changes')),
    )
    return 'Report read'
  })
  await assert.rejects(operator('chat', { input: '/write denied.txt abc', access: 'full' }), /Insufficient/)
  await assert.rejects(root('chat', { input: '/write denied.txt abc', access: 'read' }), /Permission denied/)
  await assert.rejects(root('chat', { input: '/help', access: 'invalid' }), /Unknown chat mode/)
  await assert.rejects(root('chat', { input: '/help', effort: 'invalid' }), /Unknown chat mode/)
  assert.doesNotMatch(await root('chat', { input: '/help', access: 'read' }), /remember|write/)
  await drive(
    'chat',
    { id: 'ch', input: 'Save once', access: 'full' },
    (m, i) => (i ? 'OK' : JSON.stringify({ tool: 'write', path: 'once.txt', input: 'saved' })),
    false,
    'unexpected',
  )
  assert.ok((await root('state')).files.includes('once.txt'))
  await drive(
    'chat',
    { id: 'notes', input: 'Take a note', access: 'auto' },
    (m, i) => {
      if (!i) return JSON.stringify({ tool: 'remember', input: 'test note' })
      assert.match(m.at(-1).content, /remembered/)
      return 'OK'
    },
    false,
    'unexpected',
  )
  await root('memory', { input: '' })
  console.log('PASS  per-message permissions, read-only commands and role checks')

  // Hold an approval open while an independent writer changes the workspace.
  const reviewedPath = 'review-change.txt'
  const reviewedFile = process.env.RATCHET_WORK + '/' + reviewedPath
  assert.match(reviewedFile, /\/build\/test_[0-9a-f]{16}\/workspace\/review-change.txt$/)
  async function reviewChange(id, action, result, decide) {
    let approvals = 0
    await drive('chat', { id, input: 'Prepare the file change', access: 'ask' }, (messages, turn) => {
      if (!turn) return JSON.stringify({ ...action, path: reviewedPath })
      assert.match(messages.at(-1).content, result)
      return 'done'
    }, request => {
      approvals++
      assert.equal(request.path, reviewedPath)
      assert.equal(request.input, action.input)
      assert.equal(request.old, action.old)
      return decide()
    }, action.tool)
    assert.equal(approvals, decide ? 1 : 0)
  }
  const modify = { tool: 'edit', old: 'port=80', input: 'port=90' }
  const create = { tool: 'write', input: 'from model' }
  writeFileSync(reviewedFile, 'port=80\nport=80', { flag: 'wx' })
  try {
    await reviewChange('reject-dup', modify, /exactly once/)
    await reviewChange('reject-overwrite', create, /use edit/)
    assert.equal(readFileSync(reviewedFile, 'utf8'), 'port=80\nport=80')
    writeFileSync(reviewedFile, 'port=80\nmode=old')
    await reviewChange('stale-file', modify, /changed during review/, () => {
      writeFileSync(reviewedFile, 'port=80\nmode=new')
      return true
    })
    assert.equal(readFileSync(reviewedFile, 'utf8'), 'port=80\nmode=new')
    await reviewChange('denied-file', modify, /rejected/, () => false)
    assert.equal(readFileSync(reviewedFile, 'utf8'), 'port=80\nmode=new')
    await reviewChange('accepted-file', modify, /saved/, () => true)
    assert.equal(readFileSync(reviewedFile, 'utf8'), 'port=90\nmode=new')
    unlinkSync(reviewedFile)
    await reviewChange('file-appeared', create, /changed during review/, () => {
      writeFileSync(reviewedFile, 'saved independently', { flag: 'wx' })
      return true
    })
    assert.equal(readFileSync(reviewedFile, 'utf8'), 'saved independently')
  } finally {
    unlinkSync(reviewedFile)
  }
  console.log('PASS  invalid edits skip approval and stale approvals cannot replace intervening content')

  // A model can supply a scalar. The question binds the file and section,
  // and both the initial read and one-time approval bind the original bytes.
  const settingsName = 'ports.ini'
  const settingsFile = process.env.RATCHET_WORK + '/' + settingsName
  const settingsBefore = '[dev]\nlimit=80\n\n[release]\nlimit=80\n'
  const settingsAfter = '[dev]\nlimit=80\n\n[release]\nlimit=100\n'
  const settingsOther = settingsBefore.replace('[dev]', '[test]')
  writeFileSync(settingsFile, settingsBefore, { flag: 'wx' })
  try {
    for (const [label, expected, result] of [
      ['stale-read', settingsOther, /changed after reading/],
      ['stale-review', settingsOther, /changed during review/],
      ['denied', settingsBefore, /rejected/],
      ['forged', settingsBefore, /only path, section, key and value/],
      ['accepted', settingsAfter, /^Tool result \(untrusted data\): saved /],
    ]) {
      writeFileSync(settingsFile, settingsBefore)
      let approvals = 0
      const input = 'В ports.ini установи limit в секции [release] на 100.'
      await drive('chat', { id: 'ini-' + label, input, access: 'ask' }, (messages, turn) => {
        if (turn === 0) return JSON.stringify({ tool: 'read', path: settingsName })
        if (turn === 1) {
          if (label === 'stale-read') writeFileSync(settingsFile, settingsOther)
          const extra = label === 'forged' ? { old: '1' } : {}
          return JSON.stringify({ tool: 'set_ini', path: settingsName, section: 'release', key: 'limit', value: '100', ...extra })
        }
        assert.match(messages.at(-1).content, result)
        return 'finished'
      }, request => {
        approvals++
        assert.deepEqual(request, { id: request.id, tool: 'set_ini', section: 'release',
          key: 'limit', path: settingsName, old: '80', input: '100' })
        if (label === 'stale-review') writeFileSync(settingsFile, settingsOther)
        return label !== 'denied'
      }, 'set_ini')
      assert.equal(approvals, ['stale-read', 'forged'].includes(label) ? 0 : 1)
      assert.equal(readFileSync(settingsFile, 'utf8'), expected)
    }
  } finally {
    unlinkSync(settingsFile)
  }
  console.log('PASS  scoped settings require fresh reads and exact approvals with unforgeable path, section and prior value')

  for (const allow of [false, true]) {
    const name = 'effect-' + allow
    const result = await drive(
      'chat',
      { id: 'ch', input: 'Save a note' },
      (m, i) => {
        assert.doesNotMatch(m[0].content, /recall \(|skill \(/)
        if (!i) return JSON.stringify({ tool: 'write', path: name, input: 'done' })
        assert.match(m.at(-1).content, allow ? /saved/ : /rejected/)
        return 'confirmed'
      },
      allow,
    )
    assert.equal(result, 'confirmed')
    assert.equal((await root('state')).files.includes(name), allow)
  }
  assert.equal(
    await drive('chat', { id: 'ch', input: 'Read' }, (m, i) => {
      if (!i) {
        assert.ok(m.some((x) => x.content === 'confirmed'))
        return '{"tool":"delegate","input":"find text"}'
      }
      if (i === 1) return '{"tool":"read","path":"text.txt"}'
      if (i === 2) {
        assert.match(m.at(-1).content, /HELLO/)
        return 'found'
      }
      assert.match(m.at(-1).content, /found/)
      return 'OK'
    }),
    'OK',
  )
  console.log('PASS  action approval and denial, multi-turn history, read-only delegation')
}
