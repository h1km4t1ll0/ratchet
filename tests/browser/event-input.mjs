import { readFileSync } from 'node:fs'
import { checkCalendarCopy } from './calendar-copy.mjs'
import assert from 'node:assert/strict'

// Both the browser fixture and the live runner use the same local export.
const data = [
  'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Private agenda//EN',
  'BEGIN:VEVENT', 'UID:secret-calendar-id', 'DTSTAMP:20261001T070100Z',
  'DTSTART:20261002T235000Z', 'DTEND:20261003T011000Z',
  'SUMMARY:private planning', 'LOCATION:private office',
  'URL:https://calendar.invalid/leak', 'ATTENDEE:mailto:person@calendar.invalid',
  'DESCRIPTION:<img src="https://calendar.invalid/tracker">',
  'END:VEVENT', 'END:VCALENDAR', '',
].join('\r\n')

export async function checkEventInput(page, liveProof) {
  const box = page.locator('#jobPlan')
  const field = box.locator('[name=input]')
  const open = box.locator('[data-act=openEventFile]')
  const discard = box.locator('[data-act=discardToolFile]')
  const card = box.locator('.file-input')
  const requests = []
  const listen = req => requests.push([req.url(), req.postData()])
  const pick = async text => {
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), open.press('Enter')])
    assert.equal(chooser.isMultiple(), false)
    await chooser.setFiles({ name: 'private-team.ics', mimeType: 'text/calendar', buffer: Buffer.from(text) })
  }
  const ops = () => requests.filter(([url]) => url.endsWith('/api')).map(([, body]) => JSON.parse(body))
    .filter(x => ['verifyTool', 'previewTool', 'previewEventMinutes'].includes(x.op)).map(x => [x.op, x.input])
  const size = page.viewportSize()
  await page.setViewportSize({ width: 320, height: 640 })
  await field.fill('unfinished duration')
  page.on('request', listen)
  try {
    await pick(data.replace('END:VEVENT', 'RRULE:FREQ=MONTHLY\r\nEND:VEVENT'))
    await box.locator('.hex-error:not(:empty)').waitFor()
    assert.equal(await card.isVisible(), false)
    assert.equal(await field.inputValue(), 'unfinished duration')
    await pick(data)
    await discard.waitFor()
    assert.ok(await discard.evaluate(btn => document.activeElement === btn))
    assert.equal(await card.locator('.file-content').textContent(), '80')
    assert.equal(await card.locator('.event-operand').textContent(), 'minutes_to_seconds(80)')
    assert.equal(await card.locator('.event-range').textContent(), '2026-10-02T23:50:00Z → 2026-10-03T01:10:00Z')
    const locale = await page.evaluate(() => localStorage.getItem('ratchet.language') || 'en')
    assert.match(locale, /^[a-z]{2}$/)
    const notice = 'Only Test run sends the minutes. The calendar stays on this device.'
    const expected = locale === 'en' ? notice : JSON.parse(readFileSync('web/locales/' + locale + '.json', 'utf8'))[notice]
    assert.equal(await card.locator('.file-send').innerText(), expected)
    assert.equal(await box.locator('[data-act=openToolFile]').isVisible(), false)
    assert.ok(await box.evaluate(form => form.scrollWidth <= form.clientWidth))
    assert.deepEqual(ops(), [])
    await box.locator('[data-act=verifyJob]').press('Enter')
    await box.locator('#jobSummary .build-ok').waitFor({ timeout: 180000 })
    assert.deepEqual(ops(), [['verifyTool', '']])
    await page.setViewportSize({ width: 1280, height: 800 })
    await box.locator('[data-act=testJob]').press('Space')
    const result = box.locator('.dry-run')
    await result.waitFor({ timeout: 180000 })
    const seconds = new Intl.NumberFormat(locale, { style: 'unit', unit: 'second', unitDisplay: 'long', useGrouping: false })
    assert.equal(await result.locator('.event-answer strong').textContent(), seconds.format(4800))
    assert.equal(await box.locator('#jobSummary .proof-info code').textContent(), liveProof)
    assert.equal(await box.locator('[data-act=captureToolCase]').count(), 0)
    assert.deepEqual(ops(), [['verifyTool', ''], ['previewEventMinutes', '80']])
    const privateData = /private-team|private office|private planning|secret-calendar|calendar\.invalid|unfinished duration|2026100|2026-10-0|VEVENT/
    assert.equal(privateData.test(JSON.stringify(requests)), false)
    assert.equal(await page.evaluate(rx => rx.test(JSON.stringify([localStorage, sessionStorage])), privateData), false)
    await discard.press('Enter')
    assert.ok(await field.evaluate(node => document.activeElement === node))
    assert.equal(await field.inputValue(), 'unfinished duration')
    assert.equal(await card.locator('.event-range').textContent(), '')
    assert.equal(await result.textContent(), '')
    assert.equal(await box.locator('#jobSummary .proof').count(), 0)

    // A second meeting has no DTEND. The explicit duration is sufficient.
    await page.setViewportSize({ width: 320, height: 640 })
    await pick(data.replace('DTEND:20261003T011000Z', 'DURATION:PT1H35M'))
    await discard.waitFor()
    assert.equal(await card.locator('.event-range').textContent(), '2026-10-02T23:50:00Z → 2026-10-03T01:25:00Z')
    assert.equal(await card.locator('.event-operand').textContent(), 'minutes_to_seconds(95)')
    assert.equal(await result.textContent(), '')
    assert.deepEqual(ops(), [['verifyTool', ''], ['previewEventMinutes', '80']])
    await box.locator('[data-act=testJob]').press('Enter')
    await result.waitFor({ timeout: 180000 })
    assert.equal(await result.locator('.event-answer strong').textContent(), seconds.format(5700))
    assert.equal(await box.locator('#jobSummary .proof-info code').textContent(), liveProof)
    assert.deepEqual(ops(), [['verifyTool', ''], ['previewEventMinutes', '80'], ['previewEventMinutes', '95']])
    assert.equal(privateData.test(JSON.stringify(requests)), false)
    assert.equal(JSON.stringify(requests).includes('PT1H35M'), false)
    assert.equal(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]).includes('PT1H35M')), false)
    await discard.press('Enter')
    assert.equal(await field.inputValue(), 'unfinished duration')
    await field.fill('')
  } finally {
    page.off('request', listen)
    await page.setViewportSize(size)
  }
  console.log('PASS  calendar export stays on device, explicit trial sends only minutes and detach restores the draft')
}

export async function checkHourInput(page, proof, inject) {
  const form = page.locator('#jobPlan')
  const open = form.locator('[data-act=openEventFile]')
  const error = form.locator('.hex-error:not(:empty)')
  const result = form.locator('.dry-run')
  const run = form.locator('[data-act=testJob]')
  const pick = async text => {
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), open.press('Enter')])
    await chooser.setFiles({ name: 'travel.ics', mimeType: 'text/calendar', buffer: Buffer.from(text) })
  }
  const requests = []
  const listen = r => requests.push([r.url(), r.postData()])
  const size = page.viewportSize()
  await page.setViewportSize({ width: 320, height: 640 })
  await form.locator('[name=input]').fill('private draft')
  page.on('request', listen)
  try {
    // 80 minutes cannot be represented in hours. Never round or reinterpret.
    await pick(data)
    await error.waitFor()
    assert.match(await error.innerText(), /60/)
    assert.equal(await form.locator('.file-input').isVisible(), false)
    assert.equal(await form.locator('[name=input]').inputValue(), 'private draft')
    await pick(data.replace('T011000Z', 'T015000Z'))
    await form.locator('.event-operand').filter({ hasText: 'hours_to_seconds(2)' }).waitFor()
    assert.equal(await form.locator('.file-content').textContent(), '120')
    assert.equal(await page.locator('[data-act=openEventFile]').isVisible(), false)
    assert.ok(await form.evaluate(f => f.scrollWidth <= f.clientWidth + 1))
    assert.deepEqual(requests, [])
    await run.press('Enter')
    await result.waitFor({ timeout: 180000 })
    assert.match(await result.locator('.event-answer strong').textContent(), /^7200\D+$/)
    assert.equal(await form.locator('#jobSummary .proof-info code').textContent(), proof)
    const calls = requests.filter(([url]) => url.endsWith('/api')).map(([, body]) => JSON.parse(body))
    assert.equal(calls.length, 1)
    assert.deepEqual(Object.keys(calls[0]).sort(), ['id', 'input', 'op', 'proof', 'receipt', 'script', 'unitMinutes'])
    const { id, input, op, proof: expected, receipt, unitMinutes } = calls[0]
    assert.deepEqual([id, input, op, expected, unitMinutes], ['hours_to_seconds', '120', 'previewEventMinutes', proof, '60'])
    assert.match(receipt, /^[0-9a-f]{64}$/)
    assert.doesNotMatch(JSON.stringify(requests), /travel\.ics|private|secret-calendar|calendar\.invalid|2026100|2026-10-0|VEVENT/)
    assert.equal(await form.locator('[data-act=captureToolCase],[data-act=scheduleTrial]').count(), 0)
    const beforeCopy = requests.length
    await checkCalendarCopy(page, form, inject)
    assert.equal(requests.length, beforeCopy)
    if (inject) {
      for (const fault of ['quantity', 'proof', 'output', 'private']) {
        inject(fault)
        await run.press('Enter')
        await error.waitFor()
        assert.equal(await result.textContent(), '')
        assert.equal(await form.locator('[data-act=copyEventResult]').count(), 0)
        assert.equal(await form.locator('#jobSummary .proof').count(), 0)
      }
    }
    await form.locator('[data-act=discardToolFile]').press('Enter')
    assert.equal(await form.locator('.event-operand').textContent(), '')
    assert.equal(await form.locator('[data-act=copyEventResult]').count(), 0)
    assert.equal(await form.locator('[name=input]').inputValue(), 'private draft')
    console.log('PASS  partial hours blocked locally, two whole hours use the pinned operand and preserve the draft')
  } finally {
    page.off('request', listen)
    await page.setViewportSize(size)
  }
}
