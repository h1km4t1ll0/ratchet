import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, unlinkSync } from 'node:fs'

// The caller has selected the offline provider. Only a workspace read is enabled.
export async function testDirectCounts(root, operator, other, viewer) {
  const path = 'Shift 04.log'
  const file = process.env.RATCHET_WORK + '/' + path
  const body = 'PRIVATE-ROW\r\n\r\n\u2003\n☀ α\n'
  const count = (id, unit, who = operator, name = path) =>
    who('chat', { id, input: '/count ' + unit + ' ' + name, access: 'read' })
  const history = id => root('messages', { id })
  assert.equal((await root('state')).config.provider, 'offline')
  assert.match(await operator('chat', { input: '/help' }), /\/count /)
  writeFileSync(file, body)
  try {
    for (const [unit, n] of Object.entries({
      lines: 4, blank: 2, nonblank: 2, words: 3, bytes: Buffer.byteLength(body), scalars: [...body].length,
    })) {
      const id = 'manual-' + unit
      assert.equal(await count(id, unit), String(n))
      const events = await history(id)
      assert.deepEqual(events.map(m => m.role), ['user', 'action', 'observation', 'count_receipt', 'assistant'])
      assert.deepEqual(JSON.parse(events[1].content), { tool: 'read', path })
      assert.equal(events[2].content, String(n))
      assert.deepEqual(JSON.parse(events[3].content), { path, unit, bytes: Buffer.byteLength(body), count: n })
      assert.equal(events[4].content, String(n))
      assert.doesNotMatch(JSON.stringify(events), /PRIVATE-ROW/)
    }
    assert.equal(readFileSync(file, 'utf8'), body)
    await assert.rejects(count('manual-other', 'lines', other))
    await assert.rejects(count('manual-viewer', 'lines', viewer))
    for (const input of ['/count', '/count lines', '/count empty ' + path, '/count lines ../notes',
      '/count words /etc/passwd', '/count words .secret', '/count lines a\nb', '/count words a\\b']) {
      await assert.rejects(root('chat', { id: 'manual-bad', input }), /\/count/)
    }
    await assert.rejects(root('chat', { input: '/count lines ' + path, intent: 'schedule' }), /\/count/)
    await assert.rejects(count('manual-failed', 'lines', root, 'link'), /link/)
    writeFileSync(file, 'x'.repeat(65536))
    assert.equal(await count('manual-bytes', 'bytes'), '65536')
    writeFileSync(file, 'x'.repeat(65537))
    await assert.rejects(count('manual-failed', 'lines'), /65536/)
    writeFileSync(file, '')
    assert.equal(await count('manual-lines', 'lines'), '0')
    const records = (await history('manual-lines')).filter(e => e.role === 'count_receipt')
    assert.deepEqual(records.map(e => JSON.parse(e.content).count), [4, 0])
    await root('permissions', { tools: 'search' })
    assert.doesNotMatch(await operator('chat', { input: '/help' }), /\/count /)
    await assert.rejects(count('manual-failed', 'lines'), /disabled/)
    assert.equal((await history('manual-failed')).some(e => ['assistant', 'count_receipt'].includes(e.role)), false)
  } finally {
    unlinkSync(file)
    await root('permissions', { tools: 'read,search' })
  }
  console.log('PASS  offline file counts reuse ordinary read permissions and keep source text out of chat')
}

// Exercise the deployed browser path with no provider and a read-only operator.
export async function testCountUI(page, click) {
  const name = 'Daily report.txt'
  const file = process.env.RATCHET_WORK + '/' + name
  const calls = []
  page.on('request', request => {
    if (request.method() !== 'POST') return
    const data = request.postDataJSON()
    if (data.op === 'chat') calls.push([data.input, data.access])
  })
  writeFileSync(file, 'PRIVATE-FIRST\r\n\r\n\t\nPRIVATE-LAST')
  try {
    await page.setViewportSize({ width: 320, height: 640 })
    const input = page.locator('#compose textarea')
    const receipts = page.locator('#feed .file-count')
    await click('[data-act=quickCommands]')
    await click('[data-act=countFile]')
    assert.equal(await page.locator('#countQuery [name=save]').count(), 0)
    await page.fill('#countQuery input', name)
    await click('#countQuery .primary')
    assert.equal(await input.inputValue(), '/count lines ' + name)
    assert.equal(calls.length, 0)
    await input.press('Enter')
    await receipts.getByText('Lines · 4', { exact: true }).waitFor()
    await page.waitForSelector('#compose .send[type=submit]')
    writeFileSync(file, 'PRIVATE-CHANGED\n')
    await receipts.locator('[data-act=reuseCount]').click()
    assert.equal(await page.inputValue('#countQuery input'), name)
    await click('#countQuery .primary')
    assert.equal(calls.length, 1)
    await input.press('Enter')
    await receipts.getByText('Lines · 1', { exact: true }).waitFor()
    assert.equal(await receipts.count(), 2)
    assert.deepEqual(calls, Array(2).fill(['/count lines ' + name, 'read']))
    assert.doesNotMatch(await page.innerText('#feed'), /PRIVATE-/)
    assert.ok(await receipts.evaluateAll(rows => rows.every(el => el.scrollWidth <= el.clientWidth)))
  } finally {
    unlinkSync(file)
  }
  console.log('PASS  mobile operator can review and repeat an offline count on a changed file')
}

export async function testCountSkill(page, click, root) {
  const name = 'daily shift.log'
  const file = process.env.RATCHET_WORK + '/' + name
  const id = 'shift_report'
  const base = '/count lines ' + name
  const input = page.locator('#compose textarea')
  const chats = []
  page.on('request', request => {
    if (request.method() === 'POST' && request.postDataJSON().op === 'chat') chats.push(request.postDataJSON().input)
  })
  await page.setViewportSize({ width: 320, height: 640 })
  await input.waitFor()
  await click('[data-act=quickCommands]')
  await click('[data-act=countFile]')
  await page.fill('#countQuery input', name)
  await click('#countQuery [name=save]')
  assert.equal(await page.inputValue('#saveSkill textarea'), base)
  await page.fill('#saveSkill [name=id]', id)
  await click('#saveSkill .primary')
  await page.waitForSelector('#saveSkill', { state: 'hidden' })
  assert.equal(await root('skill', { id }), base)
  assert.deepEqual(chats, [])
  writeFileSync(file, 'PRIVATE-FIRST\n', { flag: 'wx' })
  try {
    for (const [source, expected] of [['PRIVATE-FIRST\n', '1'], ['PRIVATE-CHANGED\n\n', '2']]) {
      writeFileSync(file, source)
      await click('[data-act=quickCommands]')
      await click('[data-act=applySkill][data-id=' + id + ']')
      assert.equal(await page.textContent('#countQuery output'), base)
      assert.equal(await input.inputValue(), '')
      assert.equal(chats.length, Number(expected) - 1)
      await click('#countQuery .primary')
      assert.equal(await input.inputValue(), base)
      await input.press('Enter')
      await page.locator('.file-count').getByText('Lines · ' + expected, { exact: true }).waitFor()
      await page.waitForSelector('#compose .send[type=submit]')
      assert.equal(readFileSync(file, 'utf8'), source)
    }
    assert.deepEqual(chats, [base, base])
    assert.equal(await root('skill', { id }), base)
    assert.doesNotMatch(await page.innerText('#feed'), /PRIVATE-/)
    await root('deleteSkill', { id, base })
  } finally {
    unlinkSync(file)
  }
  console.log('PASS  saved count query stores only the command and rereads the file on explicit send')
}
