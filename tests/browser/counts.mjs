import assert from 'node:assert/strict'
import { base, requests } from './fixture.mjs'

export async function checkCountEditor(page, click, composer) {
  const noSend = requests.length
  const search = page.locator('#commandSearch')
  const selected = page.locator('#commandResults [aria-selected=true]')
  await composer.press('Control+/')
  await search.fill('/count')
  assert.equal(await selected.getAttribute('data-act'), 'countFile')
  await search.press('Enter')
  assert.ok((await composer.inputValue()).endsWith('Draft stays'))
  assert.equal(await page.locator('#countQuery').count(), 0)
  await composer.fill('')
  await composer.press('Control+/')
  await search.fill('/count')
  await search.press('Enter')
  const count = page.locator('#countQuery')
  await count.waitFor()
  const file = count.locator('[name=path]')
  assert.deepEqual(await count.locator('datalist option').evaluateAll(rows => rows.map(row => row.value)), ['inventory.csv', 'readme.txt'])
  for (const path of ['.hidden', 'a/../report', 'x'.repeat(513), 'α'.repeat(257), 'lost/']) {
    await file.fill(path)
    assert.equal(await count.evaluate(form => form.checkValidity()), false)
  }
  await file.fill('logs/Смена 08.txt')
  await count.locator('button[data-choice=unit]').click()
  await count.getByRole('option', { name: 'Blank lines (including whitespace)' }).click()
  const command = '/count blank logs/Смена 08.txt'
  assert.equal(await count.locator('output').innerText(), command)
  assert.ok(await page.locator('#modal').evaluate(d => d.scrollWidth <= d.clientWidth))
  await count.locator('[name=save]').click()
  assert.equal(await page.inputValue('#saveSkill textarea'), command)
  await page.fill('#saveSkill [name=id]', 'weekly_lines')
  await click('#saveSkill .primary')
  await page.waitForSelector('#saveSkill', { state: 'hidden' })
  await composer.fill('Draft stays')
  await click('[data-act=quickCommands]')
  await click('[data-act=applySkill][data-id=weekly_lines]')
  await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('clear the field'))
  assert.equal(await composer.inputValue(), 'Draft stays')
  assert.equal(await count.count(), 0)
  await composer.fill('')
  await click('[data-act=quickCommands]')
  await click('[data-act=applySkill][data-id=weekly_lines]')
  await count.waitFor()
  assert.equal(await file.inputValue(), 'logs/Смена 08.txt')
  assert.equal(await count.locator('select').inputValue(), 'blank')
  assert.equal(await composer.inputValue(), '')
  assert.ok(await page.locator('#modal').evaluate(d => d.scrollWidth <= d.clientWidth))
  await count.locator('.primary').click()
  assert.equal(await composer.inputValue(), command)
  assert.ok(await composer.evaluate(el => el === document.activeElement))
  await checkLateSkill(page, click, composer)
  assert.equal(requests.slice(noSend).includes('chat'), false)
  console.log('PASS  local count picker respects drafts and byte limits, including mobile keyboard search')
}

async function checkLateSkill(page, click, composer) {
  // A slow skill response may arrive after the user opens a new file editor.
  let release
  const gate = new Promise(resolve => { release = resolve })
  const requested = request => request.method() === 'POST' && request.postDataJSON().op === 'skill'
  const hold = async route => {
    if (requested(route.request())) await gate
    await route.fallback()
  }
  await composer.fill('')
  await page.route(base + '/api', hold)
  try {
    const started = page.waitForRequest(requested)
    await click('[data-act=quickCommands]')
    await click('[data-act=applySkill][data-id=weekly_lines]')
    await started
    await click('[data-act=quickCommands]')
    await click('[data-act=countFile]')
    await page.fill('#countQuery input', 'new draft.txt')
    const response = page.waitForResponse(r => requested(r.request()))
    release()
    await (await response).finished()
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    assert.equal(await page.inputValue('#countQuery input'), 'new draft.txt')
    assert.equal(await page.textContent('#countQuery output'), '/count lines new draft.txt')
    assert.equal(await composer.inputValue(), '')
    await page.keyboard.press('Escape')
  } finally {
    release()
    await page.unroute(base + '/api', hold)
  }
}
