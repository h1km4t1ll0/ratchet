import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { base } from './fixture.mjs'

const ru = JSON.parse(readFileSync('web/locales/ru.json'))

async function checkLabels(box, language, instants, blank) {
  const label = key => language === 'ru' ? ru[key] : key
  for (const [selector, key] of [
    ['.plan-head strong', 'Edit task'], ['.hex-bottom .primary', 'Save'],
    ['[data-act=verifyJob]', 'Verify without running'], ['[data-act=testJob]', 'Test run'],
    ['.proof summary strong', 'Verified by Rattle'], ['.proof summary span', 'Not executed'],
    ['details:has(#localTime) > summary', 'Edit schedule'], ['#timeLabel', 'Run time'],
  ]) assert.equal(await box.locator(selector).innerText(), label(key), selector)
  assert.equal(await box.locator('.plan-time small').innerText(), 'UTC+00:00 · ' + label('Fixed timezone'))
  const days = box.locator('.week-picks')
  assert.equal(await days.getAttribute('aria-label'), label('Days of the week'))
  const monday = days.locator('[data-id="1"]')
  const weekday = style => new Date('2024-01-01').toLocaleDateString(language, { weekday: style, timeZone: 'UTC' })
  assert.equal(await monday.innerText(), weekday('short'))
  assert.equal(await monday.getAttribute('aria-label'), weekday('long'))
  assert.equal(await monday.getAttribute('aria-pressed'), 'true')
  const preset = box.locator('.cron-picks button').first()
  assert.equal(await preset.innerText(), label('On weekdays'))
  assert.equal(await preset.getAttribute('aria-label'), label('On weekdays'))
  assert.equal(await preset.getAttribute('aria-pressed'), 'true')
  assert.equal(await box.locator('[name=cron]').inputValue(), '0 9 * * 1-5')
  assert.equal(await box.locator('#localTime').inputValue(), blank ? '' : '09:00')
  const next = box.locator('#nextDates')
  if (blank) {
    assert.equal(await box.locator('#freq').innerText(), label('Run time'))
    assert.equal(await next.innerText(), label('Choose a run time.'))
    return
  }
  assert.equal(await box.locator('#freq').innerText(), label('On weekdays') + ' · 09:00')
  assert.ok((await next.innerText()).startsWith(label('Upcoming runs')))
  const rows = next.locator('time')
  assert.deepEqual(await rows.evaluateAll(items => items.map(row => row.dateTime)), instants)
  const expected = await box.page().evaluate(({ language, instants }) => instants.map(instant => {
    const time = new Date(instant)
    const day = time.toLocaleDateString(language, {
      weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC',
    })
    return [day, time.toISOString().slice(11, 16)]
  }), { language, instants })
  assert.deepEqual(await rows.evaluateAll(items => items.map(row =>
    [row.querySelector('span').textContent, row.querySelector('strong').textContent])), expected)
}

export async function checkInlineRetention(page, click) {
  const box = page.locator('#chatEdit')
  const title = box.locator('[name=title]')
  const initial = await title.inputValue()
  const changed = 'My unsent title'
  await title.fill(changed)
  await click('#chatEdit > details:has([name=script]) > summary')
  const source = box.locator('[name=script]')
  const original = await source.inputValue()
  const script = 'fn run() { hex::post("My draft"); }'
  await source.fill(script)
  await click('#chatEdit [data-act=verifyJob]')
  await box.locator('#jobSummary .proof').waitFor()
  await click('#chatEdit .proof > summary')
  const schedule = '#chatEdit > details:has([name=cron]) > summary'
  await click(schedule)
  const clock = box.locator('#localTime')
  const initialTime = await clock.inputValue()
  const dates = box.locator('#nextDates time')
  await dates.nth(2).waitFor()
  const instants = await dates.evaluateAll(items => items.map(row => row.dateTime))
  const edits = []
  const runs = []
  const proofs = []
  const previews = []
  const handler = async route => {
    const req = route.request().postDataJSON()
    if (req.op === 'cronPreview') previews.push(req)
    if (['verifyScript', 'previewScript'].includes(req.op)) proofs.push(req)
    if (req.op === 'runJob') {
      runs.push(req)
      return route.fulfill({ json: { data: { id: req.id, ok: true } } })
    }
    if (req.op === 'editJob') {
      edits.push(req)
      return route.fulfill({ json: { error: 'Task changed. Reopen it before saving.' } })
    }
    return route.fallback()
  }
  await page.route(base + '/api', handler)
  try {
    const composer = page.locator('#compose textarea')
    const note = 'Unsent message, separate from the task'
    const digest = box.locator('#jobSummary .proof-info code')
    const proof = await digest.textContent()
    assert.match(proof, /^[a-f0-9]{64}$/)
    const size = page.viewportSize()
    await composer.fill(note)
    for (const [width, language, blank] of [[320, 'ru', false], [1280, 'en', false], [320, 'ru', true], [1280, 'en', true]]) {
      if (blank && language === 'ru') await clock.fill('')
      await page.setViewportSize({ width, height: 680 })
      await click('#top .language')
      await click('[data-language=' + language + ']')
      await page.waitForSelector('html[lang=' + language + ']')
      assert.equal(await composer.inputValue(), note)
      assert.equal(await box.count(), 1)
      assert.equal(await title.inputValue(), changed)
      assert.equal(await source.isVisible(), true)
      assert.equal(await source.inputValue(), script)
      assert.equal(await digest.isVisible(), true)
      assert.equal(await digest.textContent(), proof)
      assert.equal(await clock.isVisible(), true)
      await checkLabels(box, language, instants, blank)
    }
    assert.deepEqual([edits, runs, proofs, previews], [[], [], [], []])
    await composer.fill('')
    await page.setViewportSize(size)
    await click('.live-job [data-act=editInThread]')
    assert.equal(await title.inputValue(), changed)
    const response = page.waitForResponse(r => r.url() === base + '/api' && r.request().postDataJSON().op === 'messages')
    await click('.live-job [data-act=runJob]')
    await response
    await page.waitForFunction(() => document.querySelector('#toast').textContent === 'Report ready')
    assert.equal(await source.isVisible(), true)
    assert.equal(await source.inputValue(), script)
    assert.equal(await title.inputValue(), changed)
    await box.locator('#jobSummary .proof').waitFor()
    assert.equal(await page.locator('.live-job').count(), 1)
    assert.equal(await box.count(), 1)
    assert.deepEqual(edits, [])
    assert.deepEqual(runs, [{ op: 'runJob', id: await box.getAttribute('data-job'), receipt: 'status', guard: 'c'.repeat(32) }])
  } finally {
    await page.unroute(base + '/api', handler)
  }
  await clock.fill(initialTime)
  await dates.nth(2).waitFor()
  await click(schedule)
  await title.fill(initial)
  await source.fill(original)
  await click('#chatEdit > details:has([name=script]) > summary')
  console.log('PASS  reopening the inline editor and running the saved job keep its unsent draft and receipt')
}
