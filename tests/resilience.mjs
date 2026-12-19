import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, unlinkSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'

export async function testMemory(root, operator, other) {
  for (const op of ['memoryHistory', 'saveNote', 'restoreMemory', 'clearMemoryHistory'])
    await assert.rejects(operator(op, { input: 'no' }), /Insufficient/)
  await root('clearMemoryHistory')
  const base = (await root('state')).memoryRevision
  await root('memory', { input: 'old', base })
  await root('saveNote', { input: '  next\n  line  ' })
  await root('saveNote', { input: 'next line' })
  await assert.rejects(root('saveNote', { input: 'é'.repeat(2049) }))
  const history = await root('memoryHistory')
  assert.deepEqual(history.map(x => x.text), ['old', ''])
  assert.deepEqual(await other('memoryHistory'), [])
  const otherBase = (await other('state')).memoryRevision
  await assert.rejects(other('restoreMemory', { base: otherBase, id: history[0].id }))
  await assert.rejects(root('memory', { base, input: 'outdated' }), /Memory has changed/)
  await assert.rejects(root('restoreMemory', { base, id: history[0].id }), /Memory has changed/)
  const state = await root('state')
  assert.equal(state.memory, 'old\nnext line\n')
  await root('restoreMemory', { base: state.memoryRevision, id: history[0].id })
  assert.equal((await root('state')).memory, 'old')
  assert.equal((await root('memoryHistory'))[0].text, state.memory)
  await root('chat', { input: '/remember by-agent' })
  assert.equal((await root('memoryHistory'))[0].text, 'old')
  for (let i = 0; i < 13; i++) await root('memory', { input: 'version' + i })
  assert.equal((await root('memoryHistory')).length, 12)
  await root('clearMemoryHistory')
  assert.deepEqual(await root('memoryHistory'), [])
  assert.equal((await root('state')).memory, 'version12')
  await root('memory', { input: '' })
  console.log('PASS  memory journal, admin access, tenant boundaries, stale writes, restore and pruning')
}

export async function testLoop(root, drive, cfg) {
  const list = '{"tool":"list"}'
  const repeat = await drive('chat', { id: 'repeat', input: 'List files' }, (m, i) => {
    if (!i) return list
    if (i === 1) return '{"path":".","tool":"list"}'
    assert.match(m[0].content, /Duplicate lookup skipped/)
    assert.match(m.at(-1).content, /text.txt/)
    return 'complete'
  })
  assert.equal(repeat, 'complete')
  assert.equal((await root('messages', { id: 'repeat' })).filter(x => x.role === 'action').length, 1)
  await root('limits', { steps: '2' })
  const blocked = await drive('chat', { id: 'last', input: 'Use tools', access: 'full' }, (m, i) => {
    if (!i) return list
    assert.match(m[0].content, /Last step/)
    return '{"tool":"write","path":"forbidden.txt","input":"oops"}'
  })
  assert.match(blocked, /not executed/)
  assert.ok(!(await root('state')).files.includes('forbidden.txt'))
  await root('limits', { steps: '3' })
  assert.equal(await drive('chat', { id: 'parent', input: 'Delegate' }, (m, i) => {
    if (!i) return '{"tool":"delegate","input":"Check"}'
    assert.match(m[0].content, /Last step/)
    if (i === 1) return 'partial'
    assert.match(m.at(-1).content, /partial/)
    return 'parent result'
  }), 'parent result')
  await root('limits', { steps: '12' })
  for (const id of ['large0', 'large1']) await root('saveSkill', { id, input: id + '"'.repeat(8000) })
  assert.equal(await drive('chat', { id: 'long', input: 'Keep my question', access: 'full' }, (m, i) => {
    assert.equal(m.filter(x => x.role === 'system').length, 1)
    assert.equal(m[1].content, 'Keep my question')
    if (!i) return JSON.stringify({ tool: 'write', path: 'receipt.txt', input: 'keep' })
    if (i <= 10) return JSON.stringify({ tool: 'skill', input: 'large' + ((i - 1) % 2) })
    assert.match(m[0].content, /older exchanges omitted/)
    assert.equal(m[2].role, 'assistant')
    assert.match(m[3].content, /saved.*receipt.txt/)
    assert.match(m.at(-1).content, /large1/)
    assert.ok(Buffer.byteLength(JSON.stringify(m)) < 131072)
    return 'summarized'
  }), 'summarized')
  assert.equal((await root('messages', { id: 'long' })).filter(x => x.role === 'observation').length, 11)
  for (const id of ['large0', 'large1']) await root('deleteSkill', { id, base: id + '"'.repeat(8000) })
  await root('config', cfg)
  console.log('PASS  repeated lookup, reserved final answer, delegation budget, bounded context and intact trace')
}

export async function testShortRecall(root) {
  const pinned = '!Pinned instructions\n'
  const note = 'Use Go for the runner'
  await root('memory', { input: ['mango', 'going', 'CI: run tests', note, note, 'Review PR #3', 'R & D', 'Go2', pinned].join('\n') })
  for (const [input, expected] of [['Go', note], [' go ', note], ['ci', 'CI: run tests'], ['r', 'R & D'], ['PR', 'Review PR #3']]) {
    assert.equal(await root('recall', { input }), pinned + expected + '\n')
  }
  assert.equal(await root('recall', { input: 'zz' }), pinned)
  assert.equal(await root('recall', { input: '.' }), pinned)
  const many = Array.from({ length: 10 }, (_, n) => 'Go ' + n)
  await root('memory', { input: many.join('\n') })
  assert.equal(await root('recall', { input: 'go' }), many.slice(0, 8).join('\n') + '\n')
  await root('memory', { input: '' })
  console.log('PASS  short word recall, punctuation, pins, no embedded matches, deduplication and hit cap')
}

// Another authenticated session changes the record while the editor is open.
export async function testSkillEditors(page, click, root) {
  await page.waitForSelector('#compose')
  await page.setViewportSize({ width: 320, height: 550 })
  const id = 'deployment_notes'
  const first = 'Review the report'
  const second = 'Review the report carefully'
  const mine = 'Check the summary first'
  await root('saveSkill', { id, input: first })
  await page.goto(new URL('/#/skills/' + id, page.url()).href)
  assert.equal(await page.inputValue('#saveSkill textarea'), first)
  await page.fill('#saveSkill textarea', mine)
  await root('saveSkill', { id, base: first, input: second })
  await click('#saveSkill .primary')
  await page.waitForSelector('#saveSkill .hex-error:not(:empty)')
  assert.equal(await page.inputValue('#saveSkill textarea'), mine)
  assert.equal(await root('skill', { id }), second)
  await click('#saveSkill [data-act=copySkill]')
  const copy = 'release_notes'
  await page.fill('#saveSkill [name=id]', copy)
  await click('#saveSkill .primary')
  await page.waitForSelector('[data-act=deleteSkill][data-id=' + copy + ']')
  assert.equal(await root('skill', { id: copy }), mine)
  const del = '[data-act=deleteSkill][data-id=' + id + ']'
  await click(del)
  assert.equal(await page.innerText('#deleteSkill:visible pre'), second)
  await root('saveSkill', { id, base: second, input: first })
  await click('#deleteSkill .primary')
  await page.waitForSelector('#deleteSkill .hex-error:not(:empty)')
  assert.equal(await root('skill', { id }), first)
  await page.keyboard.press('Escape')
  await click(del)
  assert.equal(await page.innerText('#deleteSkill:visible pre'), first)
  await click('#deleteSkill .primary')
  await page.waitForSelector(del, { state: 'detached' })
  await assert.rejects(root('skill', { id }), /missing record/)
  await root('deleteSkill', { id: copy, base: mine })
  console.log('PASS  mobile skill deep link, concurrent edits, copy recovery and reviewed deletion')
}

export async function testQuerySkill(page, click, root) {
  const name = 'shipment.csv'
  const path = process.env.RATCHET_WORK + '/' + name
  assert.match(path, /\/build\/test_[0-9a-f]{16}\/workspace\/shipment\.csv$/)
  const id = 'weekly_shipment'
  const base = '/select_csv shipment.csv part count>=5,count<9'
  const input = page.locator('#compose textarea')
  await page.setViewportSize({ width: 320, height: 610 })
  await input.waitFor()
  writeFileSync(path, 'part,count\nU1,7\nU2,4\n', { flag: 'wx' })
  try {
    await click('[data-act=quickCommands]')
    await click('[data-act=csvQuery][data-id=select_csv]')
    await page.fill('#csvQuery [name=path]', name)
    await page.fill('#csvQuery [name=column]', 'part')
    await page.fill('#csvQuery [name=filter]', 'count>=5')
    await click('#csvQuery .filter-toggle')
    await click('#csvQuery .add-condition')
    await page.fill('#csvQuery .filter-row:last-child .filter-key', 'count')
    await page.selectOption('#csvQuery .filter-row:last-child select', '<')
    await page.fill('#csvQuery .filter-row:last-child .filter-value', '9')
    assert.equal(await page.textContent('#csvQuery output'), base)
    await click('[data-act=saveCsvSkill]')
    assert.equal(await page.inputValue('#saveSkill textarea'), base)
    await page.fill('#saveSkill [name=id]', id)
    await click('#saveSkill .primary')
    await page.waitForSelector('#saveSkill', { state: 'hidden' })
    assert.equal(await root('skill', { id }), base)
    for (const [stock, expected] of [['U1,7\nU2,4', 'U1'], ['U1,4\nU2,5\nU3,8\nU4,9', 'U2,U3']]) {
      const current = 'part,count\n' + stock + '\n'
      writeFileSync(path, current)
      await click('[data-act=quickCommands]')
      await click('[data-act=applySkill][data-id=' + id + ']')
      assert.equal(await page.textContent('#csvQuery output'), base)
      await click('#csvQuery .filter-toggle')
      assert.equal(await page.inputValue('#csvQuery .filter-row:last-child select'), '<')
      assert.equal(await input.inputValue(), '')
      await click('#csvQuery .primary')
      assert.equal(await input.inputValue(), base)
      await input.press('Enter')
      await page.waitForFunction(value =>
        [...document.querySelectorAll('#feed .msg:not(.user) .pre')].at(-1)?.textContent.trim() === value, expected)
      await page.waitForSelector('#compose .send[type=submit]')
      assert.equal(readFileSync(path, 'utf8'), current)
      assert.equal(await root('request'), null)
    }
    await root('deleteSkill', { id, base })
    console.log('PASS  mobile CSV skill executes on current data only after sending, without a model')
  } finally {
    unlinkSync(path)
  }
}

export async function testSettingUI(page, click, root) {
  const name = 'preview.ini'
  const path = process.env.RATCHET_WORK + '/' + name
  assert.match(path, /\/build\/test_[0-9a-f]{16}\/workspace\/preview\.ini$/)
  const before = '[public]\nsize=20\n[reports]\nsize=20\n'
  const after = '[public]\nsize=20\n[reports]\nsize=45\n'
  const answer = async action => {
    for (let attempt = 0; attempt < 120; attempt++) {
      const request = await root('request')
      if (request) {
        await root('answer', { id: request.id, input: typeof action === 'string' ? action : JSON.stringify(action) })
        return
      }
      await delay(80)
    }
    assert.fail('No operator request for the scoped edit')
  }
  writeFileSync(path, before, { flag: 'wx' })
  try {
    await page.setViewportSize({ width: 320, height: 610 })
    const text = page.locator('#compose textarea')
    await text.fill('In preview.ini set size in [reports] to 45. Keep the public settings.')
    await text.press('Enter')
    await answer({ tool: 'read', path: name })
    await answer({ tool: 'set_ini', path: name, section: 'reports', key: 'size', value: '45' })
    const card = page.locator('#modal .ini-review')
    await card.waitFor()
    assert.equal(readFileSync(path, 'utf8'), before)
    assert.deepEqual(await card.locator('dd').allTextContents(), ['[reports]', 'size'])
    assert.deepEqual(await card.locator('code').allTextContents(), ['20', '45'])
    assert.ok(await page.locator('#modal').evaluate(d => d.scrollWidth <= d.clientWidth))
    const preview = await card.innerHTML()
    await click('#modal [data-act=approve]')
    await answer({ tool: 'read', path: name })
    await answer('Saved.')
    await page.waitForSelector('#compose .send[type=submit]')
    await click('.ini-trace summary')
    assert.equal(await page.locator('.ini-trace .ini-review').innerHTML(), preview)
    assert.equal(readFileSync(path, 'utf8'), after)
  } finally {
    unlinkSync(path)
  }
  console.log('PASS  mobile INI approval and receipt match the same single-setting change')
}
