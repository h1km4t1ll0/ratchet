import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, unlinkSync } from 'node:fs'

// Load the engine's stored events after the test files have been removed.
// Reviewing a receipt must not trigger another tool or model request.
export async function testReceiptUI(page, root) {
  await page.waitForSelector('#compose textarea')
  const open = async id => {
    await page.evaluate(key => { location.hash = '#/chats/' + key }, 'export-' + id)
    await page.waitForSelector('#feed .msg:not(.user)')
  }
  await page.setViewportSize({ width: 320, height: 650 })
  await open('utf8')
  const receipt = page.locator('#feed .export-receipt')
  await receipt.waitFor()
  assert.equal(await receipt.locator('summary bdi').innerText(), 'dispatch.txt')
  await receipt.locator('summary').press('Enter')
  assert.equal(await receipt.locator('pre').innerText(), '猫,雪')
  assert.deepEqual(await receipt.locator('.query-conditions li').allTextContents(), [
    'zone Equals east', 'units At least 10',
  ])
  assert.equal(await receipt.locator('[data-act=receiptSkill]').count(), 0)
  assert.ok(await receipt.evaluate(card => card.scrollWidth <= card.clientWidth))
  const calls = []
  page.on('request', request => {
    if (request.method() === 'POST') calls.push(request.postDataJSON().op)
  })
  await receipt.locator('[data-act=editCsv]').click()
  assert.equal(await page.inputValue('#csvQuery [name=filter]'), 'zone=east,units>=10')
  await page.locator('#csvQuery .primary').click()
  assert.equal(await page.inputValue('#compose textarea'), '/select_csv inventory.csv bin zone=east,units>=10')
  assert.equal(calls.includes('chat'), false)
  await page.fill('#compose textarea', '')
  for (const id of ['review-deny', 'swapped', 'no-readback']) {
    const loaded = page.waitForResponse(r => {
      if (r.request().method() !== 'POST') return false
      const req = r.request().postDataJSON()
      return req.op === 'messages' && req.id === 'export-' + id
    })
    await open(id)
    await loaded
    await page.waitForSelector('#feed .msg:not(.user) .pre:has-text("Hex stopped")')
    assert.equal(await receipt.count(), 0)
  }
  console.log('PASS  real export receipt survives reload and stays absent for denial, mismatched or missing reads')

  const tools = (await root('state')).config.tools
  const id = 'reviewed_bins'
  const base = '/select_csv inventory.csv bin zone=east,units>=10'
  const file = process.env.RATCHET_WORK + '/inventory.csv'
  assert.match(file, /\/build\/test_[0-9a-f]{16}\/workspace\/inventory\.csv$/)
  const current = 'bin,zone,units\nN2,east,10\nN1,west,75\n'
  writeFileSync(file, current, { flag: 'wx' })
  try {
    await root('permissions', { tools: 'read,write,skill' })
    await open('utf8')
    await receipt.waitFor()
    await page.reload()
    await receipt.waitFor()
    await receipt.locator('summary').press('Enter')
    const input = page.locator('#compose textarea')
    await input.fill('Keep this unsent note')
    await receipt.locator('[data-act=receiptSkill]').click()
    assert.equal(await page.inputValue('#saveSkill textarea'), base)
    await page.fill('#saveSkill [name=id]', id)
    await page.locator('#saveSkill .primary').click()
    await page.waitForSelector('#saveSkill', { state: 'hidden' })
    assert.equal(await root('skill', { id }), base)
    assert.equal(await input.inputValue(), 'Keep this unsent note')
    await input.fill('')
    await page.locator('[data-act=quickCommands]').click()
    await page.locator('[data-act=applySkill][data-id=' + id + ']').click()
    assert.equal(await page.textContent('#csvQuery output'), base)
    await page.locator('#csvQuery .primary').click()
    assert.equal(await input.inputValue(), base)
    assert.equal(calls.includes('chat'), false)
    await input.press('Enter')
    await page.waitForFunction(() =>
      [...document.querySelectorAll('#feed .msg:not(.user) .pre')].at(-1)?.textContent.trim() === 'N2')
    await page.waitForSelector('#compose .send[type=submit]')
    assert.equal(readFileSync(file, 'utf8'), current)
    assert.equal(await root('request'), null)
    await root('deleteSkill', { id, base })
    console.log('PASS  a saved receipt query preserves the draft and reads current rows only after sending')
  } finally {
    unlinkSync(file)
    await root('permissions', { tools })
  }
}
