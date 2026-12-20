import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, unlinkSync } from 'node:fs'
import { testConditions } from './conditions.mjs'
import { testReceipts } from './receipts.mjs'

export async function testExports(session) {
  const { root, requests, local, trace, qwen, invoke, change } = session
  // Native exports must use the requested sources, one table result and
  // a separate readback. The model still requests every action.
  await root('config', { ...qwen, tools: 'read,edit,write', steps: '7' })
  const inventory = 'inventory.csv'
  const rules = 'shipping.md'
  const shipment = 'dispatch.txt'
  const data = 'bin,zone,units\nS2,east,10\nS3,east,9\nS1,west,82\nS4,east,32\n'
  const criteria = 'Only ship from the east zone with at least 10 units.'
  const order = 'Read shipping.md and inventory.csv. Create dispatch.txt with comma-separated bin names in order. Verify.'
  const file = name => process.env.RATCHET_WORK + '/' + name
  const readItems = invoke('read', { path: inventory })
  const readRules = invoke('read', { path: rules })
  const readSaved = invoke('read', { path: shipment })
  const pick = (path = inventory, filter = 'zone=east,units>=10') => invoke('select_csv', { path, column: 'bin', filter })
  const save = (input = 'S2,S4', path = shipment) => invoke('write', { path, input })
  const exportRun = (label, input = order, access = 'full') => change('export-' + label, input, access)
  const absent = name => assert.throws(() => readFileSync(file(name)), { code: 'ENOENT' })
  const receipts = rows => rows.filter(m => m.role === 'export_receipt').map(m => JSON.parse(m.content))
  const confirmed = [{ path: shipment, bytes: 5 }]
  writeFileSync(file(inventory), data, { flag: 'wx' })
  writeFileSync(file(rules), criteria, { flag: 'wx' })
  try {
    local.push(readRules, readItems, pick(), save(), readSaved, { content: 'Verified.' })
    assert.equal(await exportRun('done'), 'Verified.')
    const { csvReadback } = await import('../../web/chat/exports.js')
    const journal = await trace('export-done')
    assert.deepEqual(receipts(journal), confirmed)
    assert.deepEqual(journal.slice(-3).map(m => m.role), ['observation', 'export_receipt', 'assistant'])
    assert.equal(journal.at(-3).content, 'S2,S4')
    const at = journal.findIndex(m => m.role === 'action' && JSON.parse(m.content).tool === 'select_csv')
    assert.equal(csvReadback(journal, at), shipment)
    assert.equal(csvReadback(journal, at, 'another'), undefined)
    const turns = requests.slice(-6)
    assert.deepEqual(turns.map(q => q.tools?.map(t => t.function.name)),
      [['read'], ['read'], ['select_csv'], ['write'], ['read'], undefined])
    assert.deepEqual(turns.slice(0, 5).map(turn => turn.tools[0].function.parameters.properties.path.enum),
      [undefined, undefined, [inventory], [shipment], [shipment]])
    assert.doesNotMatch(JSON.stringify(turns[3].tools), /S2,S4|ship from/)
    assert.match(turns[2].messages.at(-1).content, /select_csv on inventory.csv/)
    const confirmation = turns[5].messages
    assert.deepEqual(confirmation.map(m => m.role), ['system', 'user', 'assistant', 'tool'])
    assert.match(confirmation[0].content, /Tools are unavailable/)
    assert.match(confirmation[0].content, /saved file matches the selection byte for byte/)
    assert.doesNotMatch(confirmation[0].content, /S2,S4|dispatch.txt/)
    assert.equal(confirmation[1].content, order)
    assert.doesNotMatch(JSON.stringify(confirmation), /ship from|S1,west/)
    const [lastRead] = confirmation[2].tool_calls
    assert.equal(lastRead.function.name, 'read')
    assert.equal(JSON.parse(lastRead.function.arguments).path, shipment)
    assert.equal(confirmation[3].tool_call_id, lastRead.id)
    assert.match(confirmation[3].content, /^Tool result \(untrusted data\): S2,S4/)
    assert.deepEqual(journal.filter(m => m.role === 'action').map(m => JSON.parse(m.content).tool),
      ['read', 'read', 'select_csv', 'write', 'read'])
    assert.match(turns[5].messages.at(-1).content, /Readback matches/)
    assert.doesNotMatch(JSON.stringify(turns), /export_receipt/)
    local.push({ content: 'No export.' })
    await change('export-done', 'Answer without tools.')
    assert.deepEqual(receipts(await trace('export-done')), confirmed)
    assert.doesNotMatch(JSON.stringify(requests.at(-1).messages), /export_receipt|"bytes":5/)
    assert.equal(requests.at(-1).messages.at(-2).content, 'Verified.')
    assert.equal(readFileSync(file(shipment), 'utf8'), 'S2,S4')
    assert.equal(readFileSync(file(inventory), 'utf8'), data)
    assert.equal(readFileSync(file(rules), 'utf8'), criteria)
    unlinkSync(file(shipment))
    writeFileSync(file(rules), 'Ship east bins with more than 9 and fewer than 32 units.')
    local.push(readItems, readRules, pick(inventory, 'zone=east,units>9,units<32'), save('S2'), readSaved, { content: 'Checked.' })
    assert.equal(await exportRun('strict'), 'Checked.')
    assert.equal(readFileSync(file(shipment), 'utf8'), 'S2')
    const select = requests.at(-4)
    assert.match(select.tools[0].function.parameters.properties.filter.description, /<, <=, > and >=/)
    assert.match(select.messages.at(-1).content, /Fewer than means < and more than means >/)
    assert.deepEqual(receipts(await trace('export-strict')), [{ path: shipment, bytes: 2 }])
    unlinkSync(file(shipment))
    writeFileSync(file(rules), criteria)
    // Same column, two endpoints. Compare complete integer intervals, even
    // if no input row exposes a one-off error in one of the conditions.
    const band = 'Ship a bin only if units is greater than 9 and at most 32.'
    // The display column and the numeric condition are independent.
    // An uncooperative provider can ignore the function schema.
    const rangeFilter = 'units>=10,units<33'
    const project = column => invoke('select_csv', { path: inventory, column, filter: rangeFilter })
    const projection = async (id, fields, column, expected) => {
      const input = 'Read shipping.md and inventory.csv. Save dispatch.txt containing ' + fields +
        ', comma-separated in file order.'
      local.push(readRules, readItems, project(column), { content: 'Review.' })
      await exportRun('field-' + id, input)
      const turn = requests.at(-2)
      const args = turn.tools[0].function.parameters.properties
      assert.deepEqual(args.column.enum, expected ? [expected] : undefined)
      assert.deepEqual(args.path.enum, [inventory])
      assert.equal(args.filter.enum, undefined)
      if (expected) assert.ok(turn.messages.at(-1).content.includes('Set column to ' + expected + '.'))
      assert.doesNotMatch(JSON.stringify(args), /S2|S4|Ship a bin/)
      const steps = await trace('export-field-' + id)
      assert.deepEqual(receipts(steps), [])
      absent(shipment)
      return steps.filter(m => m.role === 'observation').at(-1).content
    }
    writeFileSync(file(rules), band)
    assert.match(await projection('wrong', 'only the matching bins', 'units', 'bin'), /error: Column differs/)
    assert.equal(await projection('right', 'the selected BINS', 'bin', 'bin'), 'S2,S4')
    assert.equal(await projection('numeric', 'only units', 'units', 'units'), '10,32')
    for (const [id, fields] of [
      ['many', 'bins and units'], ['or', 'bin or zone'], ['negated', 'everything except bins'],
      ['qualifier', 'zones for bins'], ['unknown', 'names'], ['delimiter', 'bin,zone'],
    ]) assert.equal(await projection(id, fields, 'units'), '10,32')
    writeFileSync(file(inventory), 'units,Bin\n10,A\n32,B\n')
    assert.equal(await projection('case', 'matching bins', 'Bin', 'Bin'), 'A,B')
    writeFileSync(file(inventory), 'units,Bin,bins\n10,A,Q\n32,B,Z\n')
    assert.equal(await projection('ambiguous', 'bins', 'units'), '10,32')
    writeFileSync(file(inventory), data)
    const named = 'Read inventory.csv and shipping.md. Create dispatch.txt containing only bins, comma-separated.'
    local.push(readItems, readRules, project('bin'), save(), readSaved, { content: 'Done.' })
    assert.equal(await exportRun('project', named), 'Done.')
    assert.deepEqual(receipts(await trace('export-project')), confirmed)
    assert.equal(readFileSync(file(shipment), 'utf8'), 'S2,S4')
    unlinkSync(file(shipment))
    console.log('PASS  explicit CSV projection, reversed headers, plural ambiguity and independent dispatch enforcement')
    const mixed = 'Ship a bin only if zone is east and units is at least 10.'
    writeFileSync(file(rules), mixed)
    for (const source of [inventory, rules]) {
      const label = 'after-write-' + (source === inventory ? 'table' : 'rule')
      local.push(readRules, readItems, pick(), save(), () => {
        assert.equal(readFileSync(file(shipment), 'utf8'), 'S2,S4')
        writeFileSync(file(source), 'Intervening change')
        return readSaved
      }, { content: 'Saved and verified.' })
      const answer = await exportRun(label, named)
      const history = await trace('export-' + label)
      assert.deepEqual(receipts(history), [])
      assert.match(answer, /^Hex stopped without a final answer.*not verified/)
      assert.match(history.filter(m => m.role === 'observation').at(-1).content, /sources changed/)
      assert.equal(readFileSync(file(source), 'utf8'), 'Intervening change')
      assert.equal(readFileSync(file(shipment), 'utf8'), 'S2,S4')
      unlinkSync(file(shipment))
      writeFileSync(file(source), source === inventory ? data : mixed)
    }
    console.log('PASS  changes to either input after saving prevent a stale readback receipt')

    const fixtures = {
      inventory, rules, shipment, data, criteria, order, file, readItems, readRules, readSaved,
      pick, save, exportRun, absent, receipts, confirmed,
    }
    await testConditions(session, { ...fixtures, band, named, mixed })
    await testReceipts(session, fixtures)
  } finally {
    unlinkSync(file(inventory))
    unlinkSync(file(rules))
  }
  console.log('PASS  CSV export staging, exact copy, source drift, readback mismatch and restricted calls')
}
