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
    .filter(x => x.op === 'verifyTool' || x.op === 'previewTool').map(x => [x.op, x.input])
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
    assert.equal(await card.locator('.event-range').textContent(), '2026-10-02T23:50:00Z → 2026-10-03T01:10:00Z')
    assert.match(await card.locator('.file-send').innerText(), /Only Test run sends the minutes/)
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
    assert.equal(await result.textContent(), liveProof ? '4800' : '80')
    if (liveProof) assert.equal(await box.locator('#jobSummary .proof-info code').textContent(), liveProof)
    assert.equal(await box.locator('[data-act=captureToolCase]').count(), 0)
    assert.deepEqual(ops(), [['verifyTool', ''], ['previewTool', '80']])
    const privateData = /private-team|private office|private planning|secret-calendar|calendar\.invalid|unfinished duration|2026100|2026-10-0|VEVENT/
    assert.equal(privateData.test(JSON.stringify(requests)), false)
    assert.equal(await page.evaluate(rx => rx.test(JSON.stringify([localStorage, sessionStorage])), privateData), false)
    await discard.press('Enter')
    assert.ok(await field.evaluate(node => document.activeElement === node))
    assert.equal(await field.inputValue(), 'unfinished duration')
    assert.equal(await card.locator('.event-range').textContent(), '')
    assert.equal(await result.textContent(), '')
    assert.equal(await box.locator('#jobSummary .proof').count(), 0)
    await field.fill('')
  } finally {
    page.off('request', listen)
    await page.setViewportSize(size)
  }
  console.log('PASS  calendar export stays on device, explicit trial sends only minutes and detach restores the draft')
}
