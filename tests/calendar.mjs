// These fixtures exercise the browser module locally, with no mailbox,
// service credentials, calendar URL or network fetch.
import assert from 'node:assert/strict'
import test from 'node:test'
import { calendar } from '../web/app/calendar.js'
import { valid, feed } from '../web/app/agenda-view.js'
import { validReport, needsAttention, report } from '../web/app/sync-status.js'

const now = Date.parse('2026-03-01T12:00:00Z')
test('a sync grant never substitutes for a worker report', () => {
  const source = { enabled: true, checked: now - 900000 }
  const recent = { status: 'ok', seen: now, next: now + 900000 }
  const link = { ...source, health: recent }
  const blocked = { ...source, health: { status: 'blocked', seen: now, next: 0 } }
  assert.ok(validReport(source) && validReport(link) && validReport(blocked))
  assert.equal(needsAttention(link, recent.next + 300000), false)
  assert.equal(needsAttention(link, recent.next + 300001), true)
  assert.equal(needsAttention(blocked, now), true)
  assert.match(report(link, now), /data-state="ok"/)
  assert.match(report(source, now), /data-state="waiting"/)
  assert.match(report({ ...source, enabled: false }, now), /data-state="stopped"/)
  assert.match(report(blocked, now), /data-state="blocked"/)
  assert.match(report(link, recent.next + 300001), /data-state="late"/)
  for (const health of [1, {}, [], { ...recent, status: 'accepted' }, { ...recent, next: now },
    { ...recent, seen: -1 }, { ...recent, next: 1.5 }, { ...recent, status: 'blocked' },
    { ...recent, providerText: 'private' }, { ...recent, next: 1e17 }]) {
    assert.equal(validReport({ ...source, health }), false)
  }
  assert.equal(validReport({ ...link, checked: null }), false)
  assert.equal(validReport({ ...link, enabled: false }), false)
  assert.ok(validReport({ ...link, checked: null, health: { ...recent, status: 'retry' } }))
})

test('renders connected items with their provider while keeping the manual calendar limit separate', () => {
  const row = (n, detail) => ({
    id: '00000000-0000-4000-8000-' + String(n).padStart(12, '0'), kind: 'calendar', status: 'ready',
    detail, due: now, created: now, title: '<private>', sources: [],
  })
  const manual = Array.from({ length: 100 }, (_, i) => row(i, 'Calendar'))
  const names = ['Google Calendar', 'Google Drive', 'GitHub']
  const synced = Array.from({ length: 600 }, (_, i) => row(i + 100, names[i % names.length]))
  const data = { semantic: false, mail: false, linked: 0, zone: 'UTC', calendar: 100,
    revision: row(999, '').id, entries: [...synced, ...manual] }
  assert.ok(valid(data))
  const html = feed(data, false, new Set())
  for (const name of names) assert.ok(html.includes('<b>' + name + '</b>'))
  assert.ok(html.includes('&lt;private&gt;') && !html.includes('<private>'))
  assert.equal(valid({ ...data, calendar: 101 }), false)
  assert.equal(valid({ ...data, entries: [...data.entries, row(700, 'GitHub')] }), false)
  assert.equal(valid({ ...data, entries: [...data.entries, synced[0]] }), false)
})

const file = (...lines) => ['BEGIN:VCALENDAR', 'VERSION:2.0', ...lines, 'END:VCALENDAR'].join('\r\n')
const event = (id, ...lines) => ['BEGIN:VEVENT', 'UID:' + id, ...lines, 'END:VEVENT'].join('\r\n')
const item = (id, start, ...lines) => event(id, 'SUMMARY:Meeting', 'DTSTART:' + start, ...lines)
const iso = ms => new Date(ms).toISOString()
const starts = text => calendar(text).map(row => iso(row.start))
const at = (name, check) => test(name, t => {
  t.mock.method(Date, 'now', () => now)
  return check(t)
})

at('reads only event fields and unfolds escaped text without exposing URLs, alarms or raw identifiers', t => {
  let calls = 0
  t.mock.method(globalThis, 'fetch', () => { calls++ })
  const raw = file(
    'X-WR-CALNAME:Fixtures',
    event('hidden@example.org', 'DTSTART:20260303T090000Z', 'DURATION:PT45M',
      'SUMMARY;LANGUAGE=en:Stand\\, up\\; review\\nfor', '  Весна\u202e https://example.org/private',
      'DESCRIPTION:Private notes', 'ATTACH:https://example.org/attachment', 'URL:https://example.org',
      'BEGIN:VALARM', 'SUMMARY:Ignore this alarm', 'ACTION:DISPLAY', 'END:VALARM'))
  const rows = calendar('\uFEFF' + raw)
  assert.deepEqual(rows, [{
    id: rows[0].id, start: Date.parse('2026-03-03T09:00:00Z'), end: Date.parse('2026-03-03T09:45:00Z'),
    title: 'Stand, up; review for Весна',
  }])
  assert.match(rows[0].id, /^[0-9a-f]{32}$/)
  assert.deepEqual(calendar(raw.replaceAll('\r', '')), rows)
  assert.equal(calls, 0)
})

at('keeps ongoing events, removes ended or cancelled entries and applies revision precedence', () => {
  const active = item('ongoing', '20260301T110000Z', 'DTEND:20260301T123000Z')
  const rows = calendar(file(
    item('finished', '20260301T090000Z', 'DTEND:20260301T120000Z'),
    item('gone', '20260301T150000Z'), event('gone', 'STATUS:CANCELLED', 'SEQUENCE:2'),
    item('edit', '20260302T230000Z', 'SEQUENCE:1'), item('edit', '20260303T090000Z'),
    active, active,
  ))
  assert.deepEqual(rows.map(row => iso(row.start)), ['2026-03-01T11:00:00.000Z', '2026-03-02T23:00:00.000Z'])
  assert.equal(rows[1].end, rows[1].start)
  assert.deepEqual(calendar(file('METHOD:CANCEL', active)), [])
  assert.deepEqual(calendar(file()), [])
})

at('uses local floating time and exclusive calendar dates, including daylight changes', () => {
  const rows = calendar(file(
    event('all', 'DTSTART;VALUE=DATE:20260308', 'SUMMARY:Day off'),
    event('days', 'DTSTART;VALUE=DATE:20260310', 'DTEND;VALUE=DATE:20260313', 'SUMMARY:Trip'),
    item('local', '20260314T093000'),
    event('offset', 'DTSTART;TZID="Asia/Kathmandu":20260315T100000', 'SUMMARY:Offset'),
  ))
  assert.equal(rows[0].start, +new Date(2026, 2, 8))
  assert.equal(rows[0].end, +new Date(2026, 2, 9))
  assert.equal(rows[1].end, +new Date(2026, 2, 13))
  assert.equal(rows[2].start, +new Date(2026, 2, 14, 9, 30))
  assert.equal(iso(rows[3].start), '2026-03-15T04:15:00.000Z')
})

at('preserves local recurrence times through DST and honors exceptions, cancellations and moved instances', () => {
  const master = event('weekly', 'DTSTART;TZID=America/New_York:20260302T090000',
    'SUMMARY:Review', 'DURATION:PT30M', 'RRULE:FREQ=WEEKLY;COUNT=6;BYDAY=MO,WE',
    'EXDATE;TZID=America/New_York:20260304T090000')
  const original = calendar(file(master))
  const rows = calendar(file(
    event('weekly', 'RECURRENCE-ID:20260311T130000Z', 'STATUS:CANCELLED'),
    master,
    event('weekly', 'RECURRENCE-ID;TZID=America/New_York:20260309T090000',
      'DTSTART:20260309T163000Z', 'DURATION:PT45M', 'SUMMARY:Moved'),
  ))
  assert.deepEqual(rows.map(row => iso(row.start)), [
    '2026-03-02T14:00:00.000Z', '2026-03-09T16:30:00.000Z',
    '2026-03-16T13:00:00.000Z', '2026-03-18T13:00:00.000Z',
  ])
  assert.equal(rows[1].title, 'Moved')
  assert.equal(rows[1].id, original[1].id)
  assert.equal(rows[1].end - rows[1].start, 45 * 60000)
  assert.equal(new Set(rows.map(row => row.id)).size, rows.length)
})

at('skips nonexistent local recurrences without using up the count', () => {
  const raw = file(event('spring', 'SUMMARY:Early start', 'DTSTART;TZID=America/New_York:20260307T023000',
    'RRULE:FREQ=DAILY;COUNT=2'))
  assert.deepEqual(starts(raw), ['2026-03-07T07:30:00.000Z', '2026-03-09T06:30:00.000Z'])
})

at('distinguishes a calendar day from 24 hours across daylight saving', () => {
  const span = duration => {
    const [row] = calendar(file(event('day', 'SUMMARY:Field trip',
      'DTSTART;TZID=America/New_York:20260307T120000', 'DURATION:' + duration)))
    return (row.end - row.start) / 3600000
  }
  assert.equal(span('P1D'), 23)
  assert.equal(span('PT24H'), 24)
})

at('seeks to current dates in long-running series without dropping ongoing occurrences', () => {
  const rows = calendar(file(item('ancient', '19000101T090000Z', 'RRULE:FREQ=DAILY', 'DURATION:PT8H')))
  assert.equal(iso(rows[0].start), '2026-03-01T09:00:00.000Z')
  assert.equal(rows.length, 100)
})

at('observes inclusive UNTIL, explicit dates, intervals and short months', () => {
  assert.deepEqual(starts(file(item('days', '20260302T100000Z',
    'RRULE:FREQ=DAILY;INTERVAL=2;UNTIL=20260306T100000Z',
    'EXDATE:20260304T100000Z', 'RDATE:20260306T100000Z,20260307T110000Z'))), [
    '2026-03-02T10:00:00.000Z', '2026-03-06T10:00:00.000Z', '2026-03-07T11:00:00.000Z',
  ])
  assert.deepEqual(starts(file(item('month', '20260331T120000Z', 'RRULE:FREQ=MONTHLY;COUNT=2'))),
    ['2026-03-31T12:00:00.000Z', '2026-05-31T12:00:00.000Z'])
  assert.deepEqual(starts(file(item('annual', '20240229T120000Z', 'RRULE:FREQ=YEARLY;COUNT=2'))),
    ['2028-02-29T12:00:00.000Z'])
})

at('sorts and caps unbounded recurrence and bounds Unicode titles', () => {
  const long = event('earliest', 'SUMMARY:' + '🌐'.repeat(200), 'DTSTART:20260301T130000Z')
  const rows = calendar(file(item('series', '20260220T090000Z', 'RRULE:FREQ=DAILY'), long))
  assert.equal(rows.length, 100)
  assert.equal([...rows[0].title].length, 180)
  assert.equal(iso(rows[1].start), '2026-03-02T09:00:00.000Z')
  assert.equal(new Set(rows.map(row => row.id)).size, 100)
})

at('fails closed on malformed structure, oversized data, unsafe date coercion and unsupported rules', () => {
  for (const raw of [
    null, '', 'not a calendar', 'https://calendar.example.org/file.ics',
    file('BEGIN:VEVENT'), file('END:VEVENT'), file('VERSION:1.0'), file() + '\n' + file(),
    file('X-DATA:' + '雪'.repeat(350000)), file('X-DATA:' + 'a'.repeat(16384)),
    file(event('id', 'DTSTART:20260303T090000Z', 'SUMMARY:a\u0000b')),
    file(item('invalid', '20260230T100000Z')), file(item('invalid', '20260310T240100Z')),
    file(item('invalid', '99991231T100000Z')),
    file(event('id', 'DTSTART;TZID=No/Such_Zone:20260401T090000', 'SUMMARY:Test')),
    file(item('id', '20260302T180000Z', 'DTEND:20260301T090000Z')),
    file(item('id', '20260302T180000Z', 'RRULE:FREQ=SECONDLY;COUNT=999999')),
    file(item('id', '20260302T180000Z', 'RRULE:FREQ=WEEKLY;INTERVAL=0')),
    file(item('id', '20260302T180000Z', 'RRULE:FREQ=MONTHLY;BYDAY=1MO')),
    file(item('id', '20260302T180000Z', 'DTSTART:20260303T090000Z')),
  ]) assert.throws(() => calendar(raw), /Invalid calendar/)
})
