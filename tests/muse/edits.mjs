import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, unlinkSync } from 'node:fs'

export async function testEdits({ root, drive, requests, local, trace, qwen, invoke, change }) {
  await root('config', { ...qwen, tools: 'read,edit,write' })
  const user = 'In client.ini set port to 443 in [payments]. Keep the rest intact.'
  const editFile = process.env.RATCHET_WORK + '/edit-case.txt'
  assert.match(editFile, /\/build\/test_[0-9a-f]{16}\/workspace\/edit-case.txt$/)
  const edit = (old, input) => invoke('edit', { path: 'edit-case.txt', old, input })
  const apply = id => root('chat', { id, input: 'Update the specified excerpt.', access: 'full' })
  writeFileSync(editFile, '', { flag: 'wx' })
  try {
    for (const [id, source, needle, replacement, reason] of [
      ['overlap', 'aaa', 'aa', 'b', /exactly once/],
      ['unicode', '🍀🍀🍀', '🍀🍀', '🍂', /exactly once/],
      ['duplicate', 'a=4\nb=4', '=4', '=5', /exactly once/],
      ['missing', 'name=', 'nothing', 'value', /exactly once/],
      ['empty', '', '', 'insert', /exactly once/],
      ['noop', 'ready', 'ready', 'ready', /identical/],
      ['limit', 'a'.repeat(65535) + 'b', 'b', 'é', /exceeds 64 KiB/],
    ]) {
      writeFileSync(editFile, source)
      local.push(edit(needle, replacement), { content: 'rejected' })
      await apply('edit-' + id)
      const result = (await trace('edit-' + id)).find(m => m.role === 'observation').content
      assert.match(result, /^error: /)
      assert.match(result, reason)
      assert.equal(readFileSync(editFile, 'utf8'), source)
    }
    const before = '; note\r\n[a]\r\nn=1\r\n[b]\r\nn=1\r\n'
    const after = '; note\r\n[a]\r\nn=1\r\n[b]\r\nn=2\r\n'
    writeFileSync(editFile, before)
    const read = invoke('read', { path: 'edit-case.txt' })
    local.push(read, edit('[b]\r\nn=1', '[b]\r\nn=2'), read, { content: 'verified' })
    assert.equal(await apply('edit-context'), 'verified')
    const results = (await trace('edit-context')).filter(m => m.role === 'observation').map(m => m.content)
    const firstRead = requests.at(-3)
    assert.match(firstRead.messages[0].content, /file already exists/)
    assert.equal(firstRead.messages.at(-1).content, 'Tool result (untrusted data): ' + before)
    assert.equal(results[0], before)
    assert.match(results[1], /^saved /)
    assert.equal(results[2], after, 'identical read must run again after an edit')
    assert.equal(readFileSync(editFile, 'utf8'), after)
    await root('limits', { steps: '6' })
    local.push(read, read, edit('n=2', 'n=3'), read, { content: 'verified' })
    assert.equal(await apply('edit-retry'), 'verified')
    const correction = requests.at(-3)
    assert.match(correction.messages[0].content, /You already read a file/)
    assert.equal(correction.messages.at(-1).content, 'Tool result (untrusted data): ' + after)
    assert.equal(readFileSync(editFile, 'utf8'), after.replace('n=2', 'n=3'))
  } finally {
    unlinkSync(editFile)
  }
  console.log('PASS  overlap-safe edits, byte limits, unchanged files on rejection and exact readback')
  const iniPath = 'client.ini'
  const iniFile = process.env.RATCHET_WORK + '/' + iniPath
  const readIni = invoke('read', { path: iniPath })
  const setting = (key = 'port', value = '443', section = 'payments', path = iniPath) =>
    invoke('set_ini', { path, section, key, value })
  const config = '; snow 雪\r\n[admin]\r\nport=80\r\n [payments] ; active\r\n\tport = 80  # keep\r\n[metrics]\r\nport=80'
  const updated = config.replace(' = 80  #', ' = 443  #')
  const docPath = 'options.JSON'
  const docFile = process.env.RATCHET_WORK + '/' + docPath
  const docPrompt = 'Update the port to 81 in options.JSON in place. Preserve the other entry.'
  const doc = '{\r\n  "port": 80,\r\n  "fallback": 80\r\n}\r\n'
  const inspect = invoke('read', { path: docPath })
  const replace = invoke('edit', { path: docPath, old: '"port": 80', input: '"port": 81' })
  writeFileSync(docFile, doc, { flag: 'wx' })
  try {
    const start = requests.length
    local.push(inspect, replace, inspect, { content: 'Verified.' })
    assert.equal(await change('json-edit', docPrompt), 'Verified.')
    const after = doc.replace('"port": 80', '"port": 81')
    assert.equal(readFileSync(docFile, 'utf8'), after)
    assert.equal(requests.at(-1).messages.at(-1).content, 'Tool result (untrusted data): ' + after)
    for (const turn of requests.slice(start, start + 3)) {
      const tools = turn.tools.map(t => t.function.name)
      assert.ok(tools.includes('read') && tools.includes('edit'))
      assert.ok(!tools.some(t => ['write', 'sum_csv', 'select_csv'].includes(t)))
    }
    for (const name of ['write', 'sum_csv', 'select_csv']) {
      local.push(invoke(name, name === 'write'
        ? { path: 'bypass.json', input: 'unrequested' }
        : { path: docPath, column: 'port', filter: '' }))
      await assert.rejects(change('doc-' + name, docPrompt), /invalid tool call/)
    }
    assert.equal(readFileSync(docFile, 'utf8'), after)
    for (const [id, input] of [
      ['mixed', 'Use prices.csv to edit options.JSON in place.'],
      ['copy', 'Create a copy of options.JSON.'],
      ['suffix', 'Update options.json.bak in place.'],
      ['backup', 'Create a backup in copy.json and edit options.JSON in place.'],
      ['case', 'Edit options.JSON in place and save the original to options.json.'],
      ['audit', 'Edit options.JSON in place and write a summary to note.txt.'],
      ['unspecified', 'Edit options.JSON in place and keep a backup.'],
      ['ru', 'Исправь options.JSON на месте и сохрани копию.'],
      ['fragment', 'Create log.json in placeholder mode.'],
    ]) {
      local.push({ content: 'Ready.' })
      assert.equal(await change('json-' + id, input), 'Ready.')
      const names = requests.at(-1).tools.map(t => t.function.name)
      for (const name of ['write', 'sum_csv', 'select_csv']) assert.ok(names.includes(name))
    }
    // A single-document edit can mention a version, the same path twice or
    // a ban on copies. Keep the narrow set for all three forms.
    for (const [id, input] of [
      ['release', 'Bump options.JSON to 7.2.0. Save options.JSON in-place. Do not create a backup.'],
      ['quoted', 'Edit `options.JSON` in place. Do not make a copy.'],
      ['local', 'Сохрани «options.JSON» на месте.'],
    ]) {
      local.push({ content: 'Ready.' })
      await change('json-' + id, input)
      const names = requests.at(-1).tools.map(t => t.function.name)
      assert.ok(names.includes('edit') && !names.includes('write'))
    }
    const backup = 'snapshot.json'
    const target = process.env.RATCHET_WORK + '/' + backup
    const verifyAbsent = () => assert.throws(() => readFileSync(target), { code: 'ENOENT' })
    const compound = 'Back up options.JSON to snapshot.json and edit options.JSON in place.'
    const copy = invoke('write', { path: backup, input: doc })
    const denyRelay = () => assert.fail('Unexpected relay')
    for (const stop of ['write', 'edit', 'neither']) {
      const id = 'json-review-' + stop
      writeFileSync(docFile, doc)
      verifyAbsent()
      const ids = []
      local.push(inspect, copy)
      if (stop !== 'write') local.push(replace, inspect)
      local.push({ content: 'Reviewed.' })
      const sequence = stop === 'write' ? ['write'] : ['write', 'edit']
      assert.equal(await drive('chat', { id, input: compound, access: 'ask' }, denyRelay, approval => {
        assert.ok(!ids.includes(approval.id))
        ids.push(approval.id)
        assert.equal(readFileSync(docFile, 'utf8'), doc)
        if (approval.tool === 'write') {
          assert.deepEqual(approval, { id: approval.id, tool: 'write', path: backup, input: doc })
          verifyAbsent()
        } else {
          assert.deepEqual(approval, { id: approval.id, tool: 'edit', path: docPath, old: '"port": 80', input: '"port": 81' })
          assert.equal(readFileSync(target, 'utf8'), doc)
        }
        return approval.tool !== stop
      }, sequence), 'Reviewed.')
      assert.equal(ids.length, sequence.length)
      assert.equal(readFileSync(docFile, 'utf8'), stop === 'neither' ? after : doc)
      if (stop === 'write') verifyAbsent()
      else {
        assert.equal(readFileSync(target, 'utf8'), doc)
        unlinkSync(target)
      }
      const observations = (await trace(id)).filter(m => m.role === 'observation')
      if (stop !== 'neither') assert.match(observations[stop === 'write' ? 1 : 2].content, /rejected/)
      if (stop !== 'write') assert.equal(observations.at(-1).content, stop === 'edit' ? doc : after)
    }
    local.push(invoke('write', { path: backup, input: doc }))
    await assert.rejects(change('json-no-grant', compound, 'read'), /invalid tool call/)
    verifyAbsent()
    assert.equal(readFileSync(docFile, 'utf8'), after)
    console.log('PASS  compound JSON edits preserve separate backup and edit approvals, denial and read-only scope')
  } finally {
    unlinkSync(docFile)
  }
  console.log('PASS  JSON edits in place exclude creation and table calls from the schema and dispatcher')

  writeFileSync(iniFile, config, { flag: 'wx' })
  try {
    local.push(readIni, setting(), readIni, { content: 'verified' })
    assert.equal(await change('ini-scoped', user), 'verified')
    const offer = requests.at(-4).tools.map(t => t.function)
    assert.ok(!offer.some(t => t.name === 'edit'))
    assert.deepEqual(offer.find(t => t.name === 'set_ini').parameters.required, ['path', 'section', 'key', 'value'])
    assert.equal(requests.at(-3).messages.at(-1).content, 'Tool result (untrusted data): ' + config)
    assert.equal(readFileSync(iniFile, 'utf8'), updated)
    const steps = await trace('ini-scoped')
    assert.deepEqual(steps.filter(s => s.role === 'action').map(s => JSON.parse(s.content).tool), ['read', 'set_ini', 'read'])
    assert.deepEqual(JSON.parse(steps.filter(s => s.role === 'action')[1].content),
      { tool: 'set_ini', path: iniPath, section: 'payments', key: 'port', old: '80', input: '443' })
    assert.equal(steps.filter(s => s.role === 'observation').at(-1).content, updated)
    for (const [label, source, call, reason] of [
      ['duplicate', config + '\r\n[payments]\r\nport=80', setting(), /exactly one/],
      ['case-duplicate', config + '\n[PAYMENTS]\nport=80', setting(), /exactly one/],
      ['two-keys', config.replace(' # keep', ' # keep\r\nPORT=99'), setting(), /exactly one/],
      ['absent', config.replace('[payments]', '[checkout]'), setting(), /exactly one/],
      ['missing-key', config.replace('port =', 'socket ='), setting(), /exactly one/],
      ['alias', config.replace('port =', 'port:'), setting(), /simple INI/],
      ['header', config.replace('[payments]', '[payments]broken'), setting(), /simple INI/],
      ['quoted', config.replace(' = 80', ' = "80"'), setting(), /simple INI/],
      ['unchanged', updated, setting(), /No change/],
      ['wrong-section', config, setting('port', '443', 'admin'), /must match/],
      ['wrong-file', config, setting('port', '443', 'payments', 'another.ini'), /must match/],
      ['section-as-key', config, setting('payments', 'port=443'), /exact key/],
      ['wrong-value', config, setting('port', '44'), /exact key/],
      ['wrong-key', config, setting('admin'), /exact key/],
      ['multiline', config, setting('port', '443\nadmin=1'), /exact key/],
      ['truncated', config + '\n#' + 'x'.repeat(8192), setting(), /complete file/],
    ]) {
      const id = 'ini-' + label
      writeFileSync(iniFile, source)
      local.push(readIni, call, { content: 'refused' })
      await change(id, user)
      const result = (await trace(id)).filter(s => s.role === 'observation').at(-1).content
      assert.match(result, /^error: /)
      assert.match(result, reason)
      assert.equal(readFileSync(iniFile, 'utf8'), source)
    }
    writeFileSync(iniFile, config)
    local.push(setting(), { content: 'no change' })
    await change('ini-no-read', user)
    assert.match((await trace('ini-no-read')).find(m => m.role === 'observation').content, /Read client.ini first/)
    for (const [label, input, access, tools] of [
      ['readonly', user, 'read', 'read,edit'],
      ['no-edit', user, 'full', 'read,write'],
      ['no-read', user, 'full', 'edit,write'],
      ['sections', user + ' Also [admin].', 'full', 'read,edit'],
      ['paths', user + ' Also system.ini.', 'full', 'read,edit'],
    ]) {
      await root('permissions', { tools })
      local.push({ content: 'No action.' })
      await change('ini-' + label, input, access)
      assert.ok(!requests.at(-1).tools?.some(t => ['set_ini', 'edit'].includes(t.function.name)))
    }
    await root('permissions', { tools: 'read,edit,write' })
    local.push(invoke('edit', { path: iniPath, old: '[admin]', input: '[payments]' }))
    await assert.rejects(change('ini-bypass', user), /invalid tool call/)
    assert.equal(readFileSync(iniFile, 'utf8'), config)
  } finally {
    unlinkSync(iniFile)
  }
  console.log('PASS  scoped INI changes, exact CRLF readback, duplicate targets, stale scope and edit permissions')
}
