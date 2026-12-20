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
