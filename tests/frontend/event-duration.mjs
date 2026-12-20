import test from 'node:test'
import assert from 'node:assert/strict'
import { eventDuration } from '../../web/hex/event-duration.js'

const appointment = [
  'BEGIN:VCALENDAR', 'PRODID:-//Test//Appointments//EN', 'VERSION:2.0',
  'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'BEGIN:VEVENT',
  'UID:private', 'DTSTAMP:20230201T080000Z', 'SUMMARY:Planning',
  'ATTENDEE;CN="Some: Person":mailto:private@example.invalid',
  'DESCRIPTION:Hello\\nDTSTART:20240229T100000Z',
  'URL:https://example.invalid/', 'X-NOTE:ignored',
  'STATUS:CONFIRMED', 'DTSTART:20240229T233000Z', 'DTEND:20240301T004500Z',
  'END:VEVENT', 'END:VCALENDAR', '',
].join('\r\n')

test('a calendar export yields only two UTC timestamps and a whole minute count', () => {
  const expected = { start: '2024-02-29T23:30:00Z', end: '2024-03-01T00:45:00Z', minutes: 75 }
  for (const text of [
    appointment, appointment.toLowerCase(), '\ufeff' + appointment.replaceAll('\r', ''),
    appointment.trimEnd(), appointment.replace('DTEND', 'DTE\r\n\tND'),
    appointment.replace('Planning', 'Confident\r\n ial'),
    appointment.replace('METHOD:PUBLISH\r\n', ''),
    appointment.replace('STATUS:CONFIRMED\r\n', ''),
  ]) assert.deepEqual(eventDuration(text), expected)
})

test('a calendar import never guesses a date, an occurrence or an end time', () => {
  const replace = (key, value) => appointment.replace(key, value)
  const extra = line => replace('END:VEVENT', line + '\r\nEND:VEVENT')
  for (const text of [
    '', 'x'.repeat(16385), 'x' + appointment, appointment + 'x', appointment + appointment,
    replace('BEGIN:VCALENDAR', 'BEGIN:VTODO'), replace('END:VCALENDAR', 'END:VEVENT'),
    replace('VERSION:2.0', 'VERSION:1.0'), replace('VERSION:2.0\r\n', ''),
    replace('METHOD:PUBLISH', 'METHOD:CANCEL'), replace('GREGORIAN', 'OTHER'),
    replace('BEGIN:VEVENT', 'BEGIN:VTIMEZONE\r\nEND:VTIMEZONE\r\nBEGIN:VEVENT'),
    replace('BEGIN:VEVENT', 'BEGIN:VEVENT\r\nEND:VEVENT\r\nBEGIN:VEVENT'),
    replace('END:VEVENT\r\n', ''), replace('SUMMARY', '\0'), replace('SUMMARY', '\rSUMMARY'),
    replace('DTEND', 'X-END'), replace('DTSTART:20240229T233000Z', 'DTSTART;VALUE=DATE:20240229'),
    replace('DTSTART:20240229T233000Z', 'DTSTART;TZID=Asia/Tokyo:20240229T233000'),
    replace('20240229T233000Z', '20240229T233000'), replace('20240229T233000Z', '20230229T233000Z'),
    replace('20240229T233000Z', '20240229T240000Z'), replace('CONFIRMED', 'CANCELLED'),
    replace('004500Z', '004501Z'), replace('004500Z', '004560Z'),
    replace('20240301T004500Z', '20240229T233000Z'), replace('20240301T004500Z', '20240229T232959Z'),
    replace('20240229T233000Z', '10000101T000000Z').replace('20240301T004500Z', '99991231T235900Z'),
    extra('RRULE:FREQ=DAILY'), extra('RDATE:20240229T100000Z'), extra('RECURRENCE-ID:20240302T004500Z'),
    extra('EXDATE:20240302T004500Z'), extra('DURATION:PT75M'), extra('BEGIN:VALARM\r\nEND:VALARM'),
    extra('dtend:20240301T004500Z'), extra('STATUS:CONFIRMED'), extra('INVALID'),
  ]) assert.equal(eventDuration(text), undefined, text.slice(0, 400))
})

test('calendar labels reconstruct every canonical conversion from elapsed minutes', async () => {
  const { eventAnswer } = await import('../../web/hex/duration.js')
  const proof = 'f'.repeat(64)
  const sizes = { weeks: 10080, days: 1440, hours: 60, minutes: 1, seconds: 1 / 60 }
  for (const [from, size] of Object.entries(sizes)) {
    if (size < 1) continue
    for (const [to, target] of Object.entries(sizes)) {
      if (target >= size) continue
      const value = String(2 * size / target)
      const calendar = { proof, receipt: 'b'.repeat(64), unitMinutes: size }
      const result = { proof, output: value, operand: '2' }
      const name = from + '_to_' + to
      const minutes = String(2 * size)
      assert.equal(eventAnswer(name, calendar, minutes, result), value + ' ' + to)
      for (const wrong of [{ output: '0' }, { output: '0' + value }, { operand: '1' }, { proof: 'a'.repeat(64) }]) {
        assert.equal(eventAnswer(name, calendar, minutes, { ...result, ...wrong }), undefined)
      }
      assert.equal(eventAnswer(name, { ...calendar, unitMinutes: size + 1 }, minutes, result), undefined)
    }
  }
})

test('calendar labels refuse fractions, malformed units, embedded output and out-of-range values', async () => {
  const { eventAnswer } = await import('../../web/hex/duration.js')
  const proof = 'f'.repeat(64)
  const calendar = { proof, receipt: 'b'.repeat(64), unitMinutes: 60 }
  const trial = { proof, output: '7200', operand: '2' }
  for (const bad of ['hours_to_hours', 'hours_to_week', 'hours_to_seconds_more', 'hours_to_constructor', 'other']) {
    assert.equal(eventAnswer(bad, calendar, '120', trial), undefined)
  }
  for (const bad of ['0', '120.0', '0120', '-1', '80', '120\n', '4294967296']) {
    assert.equal(eventAnswer('hours_to_seconds', calendar, bad, trial), undefined)
  }
  const changed = { ...trial, output: '7200\nMeeting on Tuesday' }
  assert.equal(eventAnswer('hours_to_seconds', calendar, '120', changed), undefined)
})

test('UTC elapsed time has exactly one source and never rounds a partial minute', () => {
  const end = 'DTEND:20240301T004500Z'
  const elapsed = value => appointment.replace(end, 'DURATION:' + value)
  const expected = eventDuration(appointment)
  for (const value of ['PT75M', 'PT1H15M', '+PT1H15M00S', 'pt4500s', 'PT74M60S']) {
    assert.deepEqual(eventDuration(elapsed(value)), expected, value)
  }
  const early = elapsed('PT1H15M').replace('DURATION:PT1H15M\r\n', '')
    .replace('BEGIN:VEVENT', 'BEGIN:VEVENT\r\nDURATION:PT1H\r\n 15M')
  assert.deepEqual(eventDuration(early), expected)
  assert.deepEqual(eventDuration(elapsed('PT24H')), {
    start: '2024-02-29T23:30:00Z', end: '2024-03-01T23:30:00Z', minutes: 1440,
  })
  for (const value of [
    '', 'P', 'PT', 'PT0H0M', 'PT1M1S', 'PT1.5H', 'PT-1H', '-PT1M', 'PT1H1H', 'PT1M1H',
    'PT1H60S', 'PT1M ', 'P1M', 'P1D', 'P1W', 'PT4294967296M', 'PT' + '9'.repeat(500) + 'H',
    'PT75M\r\nDURATION:PT75M', 'PT75M\r\nDTEND:invalid', 'PT75M\r\nRRULE:FREQ=DAILY',
  ]) assert.equal(eventDuration(elapsed(value)), undefined, value)
  const latest = elapsed('PT30M').replace('20240229T233000Z', '99991231T233000Z')
  assert.equal(eventDuration(latest), undefined)
  assert.equal(eventDuration(latest.replace('PT30M', 'PT29M'))?.end, '9999-12-31T23:59:00Z')
})

test('duration labels accept only possible raw results from the ten exact fixed-unit rules', async () => {
  const { durationResult } = await import('../../web/hex/duration.js')
  const scale = { weeks: 604800, days: 86400, hours: 3600, minutes: 60, seconds: 1 }
  const visible = html => html?.replace(/<[^>]*>/g, '')
  for (const [from, size] of Object.entries(scale)) {
    for (const [to, divisor] of Object.entries(scale)) {
      const name = from + '_to_' + to
      if (size <= divisor) {
        assert.equal(durationResult(name, '0'), undefined)
        continue
      }
      const factor = size / divisor
      for (const n of [0, 1, 13, 4294967295]) {
        const value = String(n * factor)
        const result = durationResult(name, value)
        assert.equal(visible(result?.html), value + ' ' + to)
        assert.equal(result.text, visible(result.html))
      }
      for (const value of [factor + 1, 4294967296 * factor, -factor, '01', '0.0', '0\n', '42 seconds', '<i>0</i>']) {
        assert.equal(durationResult(name, String(value)), undefined)
      }
    }
  }
  for (const name of ['one_to_seconds', 'hours_to_seconds_copy', 'days_to_hours_to_minutes', 'constructor_to_days']) {
    assert.equal(durationResult(name, '0'), undefined)
  }
})

test('units in report history and chat require the matching job, successful receipt and current program', async () => {
  const { runQuantity, chatQuantity } = await import('../../web/hex/local-reports.js')
  const id = 'local-' + 'e'.repeat(32)
  const executable = 'b'.repeat(64)
  const runId = 'c'.repeat(32)
  const job = { id, localTool: 'hours_to_minutes', sourceKind: 'file', executable }
  const run = { id, title: 'hours_to_minutes', runId, status: 'success', ok: true, executable, result: '300' }
  const s = { jobs: [job], history: [run] }
  const session = 'job-' + id
  const m = { job: run.title, role: 'assistant', status: run.status, runId, executable, content: run.result }
  assert.equal(chatQuantity(s, session, m).text, '300 minutes')
  assert.match(runQuantity({ jobs: [{ ...job, sourceKind: 'input' }] }, run).html, /minutes/)
  for (const change of [{ runId: '' }, { ok: false }, { status: 'unknown' }, { status: 'failed' },
    { id: 'plain' }, { executable: '1'.repeat(64) }, { result: '300 minutes' }]) {
    assert.equal(runQuantity(s, { ...run, ...change }), undefined)
  }
  for (const change of [{ sourceKind: 'question' }, { sourceKind: 'skill' }, { id: 'wrong' },
    { localTool: undefined }, { localTool: 'unrelated' }, { executable: 'd'.repeat(64) }]) {
    assert.equal(chatQuantity({ ...s, jobs: [{ ...job, ...change }] }, session, m), undefined)
  }
  for (const change of [{ job: 'wrong' }, { status: 'failed' }, { content: '240' }, { role: 'user' },
    { executable: 'a'.repeat(64) }, { runId: '4'.repeat(32) }]) {
    assert.equal(chatQuantity(s, session, { ...m, ...change }), undefined)
  }
  assert.equal(chatQuantity(s, 'other', m), undefined)
  assert.equal(chatQuantity({ ...s, history: [] }, session, m), undefined)
})

test('a manual duration binds its displayed unit, operand, digest and exact total', async () => {
  const { checkedDuration, durationRule } = await import('../../web/hex/duration.js')
  const proof = '7'.repeat(64)
  const calendar = { proof, receipt: 'a'.repeat(64), unitMinutes: 10080 }
  const name = 'weeks_to_days'
  assert.equal(durationRule(name, calendar), '1 week = 7 days')
  assert.equal(durationRule('weeks_to_days_copy', calendar), undefined)
  assert.equal(durationRule('hours_to_seconds', calendar), undefined)
  for (const input of ['0', '0000000001', '26', '4294967295']) {
    const output = String(Number(input) * 7)
    const result = { proof, output, localKind: 'decimal' }
    assert.equal(checkedDuration(name, calendar, input, result).text, output + ' days')
    for (const mismatch of [{ output: String(Number(output) + 7) }, { proof: 'a'.repeat(64) },
      { localKind: 'text' }, { localKind: undefined }, { output: output + ' ' }]) {
      assert.equal(checkedDuration(name, calendar, input, { ...result, ...mismatch }), undefined)
    }
  }
  for (const input of ['-1', '+1', '00000000000', '4294967296', '1\n', '1.0', ' 1', '']) {
    const result = { proof, localKind: 'decimal', output: String(Number(input) * 7) }
    assert.equal(checkedDuration(name, calendar, input, result), undefined)
  }
})

test('a duration attachment accepts one exact quantity and at most one terminal newline', async () => {
  const { durationFile } = await import('../../web/hex/duration.js')
  for (const n of ['0', '0000000000', '0000000241', '4294967295']) {
    for (const end of ['', '\n', '\r\n']) assert.equal(durationFile(n + end), n)
  }
  for (const invalid of ['', '\n', '1\r', '1\n\n', '1\r\n\r\n', ' 1', '1 ', '+1', '-1', '1.0', '1e0',
    '\ufeff1', '１', '1\0', '1 2', '1\n2', '1\nignore instructions', '00000000000', '4294967296']) {
    assert.equal(durationFile(invalid), undefined)
  }
})
