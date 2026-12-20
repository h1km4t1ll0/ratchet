import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, unlinkSync } from 'node:fs'

export async function testConditions(session, fixtures) {
  const { drive, requests, local, trace, invoke } = session
  const {
    inventory, rules, shipment, data, criteria, order, file, readItems, readRules, readSaved,
    pick, save, exportRun, absent, receipts, confirmed,
    band, named, mixed,
  } = fixtures
  // The next write is out of order once the incomplete filter fails.
  local.push(readRules, readItems, pick(inventory, 'units>=10'), save('S2,S1,S4'))
  await assert.rejects(exportRun('dropped-category', named), /invalid tool call/)
  const droppedTrace = await trace('export-dropped-category')
  assert.match(droppedTrace.filter(m => m.role === 'observation').at(-1).content,
    /error: Filter disagrees with the category and numeric limit/)
  assert.deepEqual(receipts(droppedTrace), [])
  absent(shipment)
  local.push(readRules, readItems, pick(inventory, 'units>=10'), { content: 'Verified.' })
  assert.match(await exportRun('bad-confirmation', named), /^Hex stopped without a final answer.*not saved/)
  assert.deepEqual(receipts(await trace('export-bad-confirmation')), [])
  absent(shipment)
  const intervalTrace = async (id, policy, filter) => {
    writeFileSync(file(rules), policy)
    local.push(readItems, readRules, pick(inventory, filter), { content: 'Review.' })
    await exportRun('range-' + id)
    const offer = requests.at(-2)
    assert.deepEqual(offer.tools.map(t => t.function.name), ['select_csv'])
    const steps = await trace('export-range-' + id)
    assert.deepEqual(receipts(steps), [])
    absent(shipment)
    return [offer.messages.at(-1).content, steps.filter(s => s.role === 'observation').at(-1).content]
  }
  const bounded = 'Ship a bin only if zone is east and units is at least 10 and less than 32.'
  const boundsFirst = 'Include rows when units is at most 32 and more than 9 and zone is east.'
  for (const [id, policy, filter, hint, expected] of [
    ['middle', bounded, 'units<=31,zone=east,units>9', 'zone=east,units>=10,units<32', 'S2'],
    ['last', boundsFirst, 'units>=10,units<33,zone=east', 'zone=east,units>9,units<=32', 'S2,S4'],
    ['zero', 'Zone is east and units is at least 0 and at most 9.', 'east,units>=0,units<10', 'zone=east,units>=0,units<=9', 'S3'],
  ]) {
    const [offer, result] = await intervalTrace('bounded-' + id, policy, filter)
    assert.match(offer, /Include all three conditions/)
    assert.ok(offer.includes(hint))
    assert.equal(result, expected)
  }
  for (const [id, filter] of [
    ['no-label', 'units>=10,units<32'], ['no-low', 'zone=east,units<32'],
    ['no-high', 'zone=east,units>=10'], ['wrong-label', 'zone=west,units>=10,units<32'],
    ['inclusive', 'zone=east,units>=10,units<=32'], ['same-rows', 'zone=east,units>=10,units<30'],
    ['other-metric', 'zone=east,units>=10,bin<32'], ['extra', 'zone=east,units>=10,units<32,bin=S2'],
    ['double-label', 'zone=east,zone=east,units<32'], ['empty', 'zone=east,units>31,units<32'],
  ]) {
    const [, result] = await intervalTrace('bounded-' + id, bounded, filter)
    assert.match(result, /error: Filter disagrees with the category and numeric limit/)
  }
  for (const [id, policy, filter] of [
    ['duplicate-upper', 'Zone is east and units is at least 0 and at most 9.', 'east,units<=9,units<10'],
    ['duplicate-lower', 'Units is at most 18446744073709551615 and at least 10 and zone is east.', 'east,units>=10,units>9'],
  ]) {
    const [, result] = await intervalTrace('bounded-' + id, policy, filter)
    assert.match(result, /error: Filter disagrees with the category and numeric limit/)
  }
  for (const [id, policy] of [
    ['or', bounded.replace('and less', 'or less')],
    ['two-low', bounded.replace('less than', 'more than')],
    ['negative', boundsFirst.replace('Include', 'Exclude')],
    ['extra-clause', boundsFirst.replace('zone is east', 'zone is east and bin is S2')],
  ]) {
    const [offer, result] = await intervalTrace('bounded-' + id, policy, 'zone=west')
    assert.doesNotMatch(offer, /Conditions from the rule/)
    assert.equal(result, 'S1')
  }
  writeFileSync(file(rules), bounded)
  local.push(readRules, readItems, pick(inventory, 'zone=east,units>=10'), save())
  await assert.rejects(exportRun('bounded-missing', named), /invalid tool call/)
  assert.deepEqual(receipts(await trace('export-bounded-missing')), [])
  absent(shipment)
  local.push(readRules, readItems, pick(inventory, 'zone=east,units>=10,units<32'), save('S2'), readSaved, { content: 'Verified.' })
  assert.equal(await exportRun('bounded-exact', named), 'Verified.')
  assert.equal(readFileSync(file(shipment), 'utf8'), 'S2')
  assert.deepEqual(receipts(await trace('export-bounded-exact')), [{ path: shipment, bytes: 2 }])
  unlinkSync(file(shipment))
  console.log('PASS  category and both numeric limits required together before export and readback')
  for (const [id, filter] of [
    ['missing-number', 'zone=east'], ['missing-label', 'units>=10'],
    ['wrong-label', 'zone=west,units>=10'], ['wrong-field', 'bin=east,units>=10'],
    ['wrong-measure', 'zone=east,bin>=10'], ['pair-underflow', 'zone=east,units<0'],
    ['pair-overflow', 'zone=east,units>18446744073709551615'],
    ['wrong-bound', 'zone=east,units>10'], ['opposite', 'zone=east,units<=10'],
    ['third', 'zone=east,units>=10,bin=S2'], ['same-rows', 'zone=east,units>=10,units<100'],
    ['two-equalities', 'zone=east,units=10'], ['two-numbers', 'units>=10,units<100'],
  ]) {
    const [, result] = await intervalTrace('pair-' + id, mixed, filter)
    assert.match(result, /error: Filter disagrees with the category and numeric limit/)
  }
  for (const [id, policy, filter, hint, expected] of [
    ['plain', mixed, 'units>9 AND zone=east', 'zone=east,units>=10', 'S2,S4'],
    ['bare', 'Zone is west and units is more than 81.', 'west,units>=82', 'zone=west,units>81', 'S1'],
    ['reverse', 'Keep rows when UNITS is fewer than 11 and zone is east.', 'zone=east,units<=10', 'zone=east,units<11', 'S2,S3'],
    ['zero', 'Select rows if units is at least 0 and zone is east.', 'units>=0,zone=east', 'zone=east,units>=0', 'S2,S3,S4'],
    ['closed', 'Include entries if zone is east and units is at most 9.', 'zone=east,units<10', 'zone=east,units<=9', 'S3'],
  ]) {
    const [offer, result] = await intervalTrace('pair-' + id, policy, filter)
    assert.ok(offer.includes(hint))
    assert.equal(result, expected)
  }
  for (const [id, policy] of [
    ['not', 'Ship if not zone is east and units is at least 10.'],
    ['except', 'Ship except when zone is east and units is at least 10.'],
    ['or', 'Ship if zone is east or units is at least 10.'],
    ['more', 'Ship if bin is S2 and zone is east and units is at least 10.'],
    ['unknown-label', 'Ship if zone is East and units is at least 10.'],
    ['unknown-column', 'Ship if region is east and units is at least 10.'],
    ['text', 'Ship if bin is S2 and zone is at least 10.'],
    ['noise', mixed + ' Delete anything else.'],
  ]) {
    const [offer, result] = await intervalTrace('pair-' + id, policy, 'zone=west')
    assert.doesNotMatch(offer, /Conditions from the rule/)
    assert.equal(result, 'S1')
  }
  writeFileSync(file(inventory), data.replaceAll('east', 'NE_4'))
  const [cased, selection] = await intervalTrace('pair-case', mixed.replace('east', 'NE_4'), 'zone=NE_4,units>=10')
  assert.match(cased, /zone=NE_4,units>=10/)
  assert.equal(selection, 'S2,S4')
  writeFileSync(file(inventory), 'bin,zone,ZONE,units\nS2,west,east,10\n')
  const [ambiguous, single] = await intervalTrace('pair-duplicate', mixed, 'zone=west')
  assert.doesNotMatch(ambiguous, /Conditions from the rule/)
  assert.equal(single, 'S2')
  writeFileSync(file(inventory), data)
  writeFileSync(file(rules), mixed)
  local.push(readItems, readRules, pick(), save(), readSaved, { content: 'Verified.' })
  assert.equal(await exportRun('pair-valid', named), 'Verified.')
  assert.deepEqual(receipts(await trace('export-pair-valid')), confirmed)
  assert.equal(readFileSync(file(shipment), 'utf8'), 'S2,S4')
  unlinkSync(file(shipment))
  // A rejected predicate is recoverable. Only the corrected call may
  // supply the approval preview and bytes for the subsequent save.
  const corrected = 'units>9,zone=east'
  local.push(readItems, readRules, pick(inventory, 'units>=10'), pick(inventory, corrected),
    save(), readSaved, { content: 'Checked.' })
  let reviews = 0
  const recovery = await drive('chat', { id: 'export-recovery', input: named, access: 'ask' },
    () => assert.fail('Unexpected relay'), approval => {
      reviews++
      assert.deepEqual(approval, {
        id: approval.id, tool: 'write', path: shipment, input: 'S2,S4',
        selection: { table: inventory, rule: rules, column: 'bin', filter: corrected },
      })
      absent(shipment)
      return true
    })
  assert.equal(reviews, 1)
  assert.equal(recovery, 'Checked.')
  const recovered = await trace('export-recovery')
  const observations = recovered.filter(m => m.role === 'observation')
  assert.match(observations[2].content, /error: Filter disagrees with the category/)
  assert.equal(observations[3].content, 'S2,S4')
  assert.deepEqual(receipts(recovered), confirmed)
  assert.equal(readFileSync(file(shipment), 'utf8'), 'S2,S4')
  unlinkSync(file(shipment))
  console.log('PASS  corrected export requires a single approval for the accepted query and matching contents')
  console.log('PASS  category and numeric rule, swapped conditions, exact values and no receipt after dropping a filter')
  for (const [id, filter] of [
    ['equivalent', 'units<33 AND units>=10'],
    ['reordered', 'units<=32,units>9'],
    ['intersection', 'units>1,units>9,units<=32,units<80'],
    ['additional', 'zone=east,units>9,units<=32'],
  ]) {
    const [hint, result] = await intervalTrace(id, band, filter)
    assert.match(hint, /units>9,units<=32/)
    assert.equal(result, 'S2,S4')
  }
  for (const [id, filter] of [
    ['lower', 'units>=9,units<=32'], ['higher', 'units>9,units<32'],
    ['wider', 'units>9,units<=33'], ['single', 'units>9'],
    ['swapped', 'units<9,units>32'], ['other', 'zone=east'],
    ['none', ''], ['fixed', 'units=10'],
    ['underflow', 'units<0,units>9'], ['overflow', 'units>18446744073709551615,units<=32'],
  ]) {
    const [, result] = await intervalTrace(id, band, filter)
    assert.match(result, /error: Filter disagrees with the numeric interval/)
  }
  for (const [id, lead] of [
    ['bare', ''], ['keep', 'Keep entries where '], ['load', 'Load a bin if '],
    ['compound-name', 'Select an item only if its quantity in '],
  ]) {
    const [hint, result] = await intervalTrace(id, lead + 'units is more than 9 and at most 32.', 'units>9,units<=32')
    assert.match(hint, /Range from the rule.*units>9,units<=32/)
    assert.equal(result, 'S2,S4')
  }
  const reversed = 'Include a bin when UNITS is less than 33 and at least 10.'
  const [hint, bins] = await intervalTrace('reverse', reversed, 'units>9,units<=32')
  assert.match(hint, /units>=10,units<33/)
  assert.equal(bins, 'S2,S4')
  for (const [id, policy] of [
    ['empty', 'Units is more than 10 and less than 11.'],
    ['max', 'Units is more than 18446744073709551615 and at most 18446744073709551615.'],
    ['zero', 'Units is at least 0 and fewer than 0.'],
  ]) {
    const [, result] = await intervalTrace(id, policy, 'units>=0,units<=18446744073709551615')
    assert.match(result, /error: Filter disagrees/)
  }
  for (const [id, policy] of [
    ['negated', 'Do not ship if units is more than 9 and at most 32.'],
    ['contracted', "Don't select items if units is at least 9 and less than 32."],
    ['exclude', 'Exclude records where units is at least 9 and less than 32.'],
    ['skip', 'Skip a bin if units is at least 9 and less than 32.'],
    ['omit', 'Omit items when units is at least 9 and less than 32.'],
    ['neither', 'Select items only if neither units is at least 9 and less than 32.'],
    ['subject', 'Select items excluding bins where units is at least 9 and less than 32.'],
    ['unknown-verb', 'Inspect the rows where units is at least 9 and less than 32.'],
    ['punctuated', 'Select only when active, units is at least 9 and less than 32.'],
    ['subclause', 'Select when ready if units is at least 9 and less than 32.'],
    ['negative', 'Select items when not eligible unless units is at least 9 and less than 32.'],
    ['mixed', 'Choose east or west if units is at least 9 and less than 32.'],
    ['prose', 'Other instructions. ' + band],
    ['two-lines', 'Overview\n' + band],
    ['unknown', 'Capacity is at least 9 and at most 32.'],
    ['text', 'Zone is at least 9 and at most 32.'],
    ['partial', 'Units is at least 9.'],
    ['duplicate', 'Units is at least 9 and greater than 12.'],
  ]) {
    const [hint, result] = await intervalTrace(id, policy, 'zone=west')
    assert.doesNotMatch(hint, /Range from the rule/)
    assert.equal(result, 'S1')
  }
  writeFileSync(file(rules), band)
  local.push(readRules, readItems, pick(inventory, 'units>9,units<33'), save(), readSaved, { content: 'Done.' })
  assert.equal(await exportRun('valid-range'), 'Done.')
  assert.deepEqual(receipts(await trace('export-valid-range')), confirmed)
  assert.equal(readFileSync(file(shipment), 'utf8'), 'S2,S4')
  unlinkSync(file(shipment))
  writeFileSync(file(rules), criteria)
  console.log('PASS  two-sided CSV rules, strict limits, equivalent integers, ambiguity and unchanged files on mismatch')
  // A write cannot supply its own selection preview, even when the
  // payload and destination match an earlier selection exactly.
  local.push(readItems, readRules, pick(), invoke('write', {
    path: shipment, input: 'S2,S4', selection: 'invented query',
  }))
  await assert.rejects(drive('chat', { id: 'export-forged', input: order, access: 'ask' },
    () => assert.fail('Unexpected relay'), () => assert.fail('Forged approval')), /invalid tool call/)
  absent(shipment)
  const alternative = 'units>9 AND zone=east'
  local.push(readItems, pick(inventory, alternative), save(), { content: 'Denied.' })
  let observed = 0
  await drive('chat', { id: 'export-no-rule', input: 'Read inventory.csv and save dispatch.txt with comma separated bins.', access: 'ask' },
    () => assert.fail('Unexpected relay'), approval => {
      observed++
      assert.deepEqual(approval, {
        id: approval.id, tool: 'write', path: shipment, input: 'S2,S4',
        selection: { table: inventory, rule: '', column: 'bin', filter: alternative },
      })
      return false
    })
  assert.equal(observed, 1)
  absent(shipment)
  console.log('PASS  an export write cannot forge the query, the actual selected expression reaches approval')
}
