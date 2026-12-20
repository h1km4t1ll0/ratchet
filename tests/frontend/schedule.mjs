import assert from 'node:assert/strict'
import test from 'node:test'
import { runDate, upcomingRuns, frequency, weeklyDays, toggleDay } from '../../web/hex/calendar.js'

test('weekly schedules round trip every nonempty subset, including Sunday aliases', () => {
  for (let mask = 1; mask < 128; mask++) {
    const days = [1, 2, 3, 4, 5, 6, 0].filter(day => mask & (1 << day))
    const cron = '45 7 * * ' + days.join(',')
    assert.deepEqual(weeklyDays(cron), days)
    for (const day of [1, 2, 3, 4, 5, 6, 0]) {
      const next = toggleDay(cron, day)
      const wanted = new Set(days)
      if (!wanted.has(day)) wanted.add(day)
      else if (wanted.size > 1) wanted.delete(day)
      assert.deepEqual(new Set(weeklyDays(next)), wanted)
      assert.ok(next.startsWith('45 7 * * '))
      if (days.length === 1 && day === days[0]) assert.equal(next, cron)
    }
  }
  assert.deepEqual(weeklyDays('0 9 * * 7,0,2-3,3'), [2, 3, 0])
  assert.equal(toggleDay('0 9 * * 1-6', 0), '0 9 * * *')
  assert.equal(toggleDay('0 9 * * 1-6', 6), '0 9 * * 1-5')
  assert.equal(toggleDay('0 9 * * 7', 0), '0 9 * * 7')
  assert.match(frequency('45 7 * * 2,4,6'), /Tue.*Thu.*Sat.*07:45/)
  assert.equal(frequency('5 4 * * 7'), 'Sunday · 04:05')
  assert.equal(frequency('0 9 * * 1-7'), 'Every day · 09:00')
  assert.equal(frequency('0 9 * * 1-4,5'), 'On weekdays · 09:00')
})

test('changing days cannot rewrite a date constraint, interval or malformed schedule', () => {
  for (const cron of ['0 9 2 * 1', '0 9 * 6 1', '0 9 * * 6-1', '0 9 * * 2/2', '0 9 * * 2,',
    '0 9 * * 8', '0 9 * * * 1', '* 9 * * 1', '0 24 * * 1', '60 7 * * 2', '0 * * * *',
    '0 0,12 * * 1', '*/10 * * * *', '0 9 * * ,1', '0 9 * * 1-*', '']) {
    assert.equal(weeklyDays(cron), undefined, cron)
    assert.equal(toggleDay(cron, 4), cron)
  }
  for (const day of [7, 42, -1, 1.5, NaN]) assert.equal(toggleDay('0 9 * * *', day), '0 9 * * *')
  assert.equal(frequency('5 10 1 * 1'), 'Cron · 5 10 1 * 1')
})

test('three leap days show distinct years, localized weekdays and the fixed local time', () => {
  const leaps = [2028, 2032, 2036].map(year => Date.UTC(year, 1, 29, 1))
  const runs = upcomingRuns(leaps, '-60')
  assert.deepEqual(runs.map(r => r.instant), leaps.map(t => new Date(t).toISOString()))
  assert.deepEqual(runs.map(r => r.clock), ['00:00', '00:00', '00:00'])
  for (const [i, year] of [2028, 2032, 2036].entries()) assert.ok(runs[i].day.includes(String(year)))
  assert.match(runs[0].day, /Tue.*Feb.*29/)
  assert.match(runDate(Date.UTC(2026, 11, 31, 18, 30), '330'), /Fri.*Jan.*1.*2027.*00:00/)
  assert.match(runDate(Date.UTC(2027, 0, 1, 0, 1), '-210'), /Thu.*Dec.*31.*2026.*20:31/)
})

test('incomplete or inconsistent server previews never produce a plausible list of dates', () => {
  const times = [1, 2, 3].map(n => n * 60000)
  for (const bad of [null, {}, [], times.slice(1), [...times, 240000], [60000, 60000, 180000],
    [120000, 60000, 180000], [0, NaN, 180000], [null, 120000, 180000], [60000, '120000', 180000],
    [60000, 120000, Number.MAX_SAFE_INTEGER]]) assert.throws(() => upcomingRuns(bad, '0'))
  for (const shift of ['NaN', '999', '-721', '', '0.5']) assert.throws(() => upcomingRuns(times, shift))
})
