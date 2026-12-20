import { tr, locale } from '../i18n.js'

export const week = [1, 2, 3, 4, 5, 6, 0]
export function dayName(day: number, weekday: 'long' | 'short') {
  return new Date(Date.UTC(2023, 0, 1 + day)).toLocaleDateString(locale, { weekday, timeZone: 'UTC' })
}

export function timeOfDay(cron: string) {
  const parts = cron.trim().split(/\s+/)
  if (parts.length !== 5) return
  const [m, hh] = parts
  if (!/^\d+$/.test(m) || !/^\d+$/.test(hh) || +m > 59 || +hh > 23) return
  return String(+hh).padStart(2, '0') + ':' + String(+m).padStart(2, '0')
}

// Only offer day toggles for a single time with no other calendar constraint.
// In cron, a day of month combined with a weekday may be an OR condition.
export function weeklyDays(cron: string) {
  const [, , date, month, days] = cron.trim().split(/\s+/)
  if (!timeOfDay(cron) || date !== '*' || month !== '*') return
  if (days === '*') return [...week]
  const found = new Set<number>()
  for (const part of days.split(',')) {
    if (!/^[0-7](-[0-7])?$/.test(part)) return
    const [start, end = start] = part.split('-').map(Number)
    if (start > end) return
    for (let day = start; day <= end; day++) found.add(day % 7)
  }
  return week.filter(day => found.has(day))
}

function expression(days: number[]) {
  if (days.length === 7) return '*'
  return days.join(',') === '1,2,3,4,5' ? '1-5' : days.join(',')
}

export function toggleDay(cron: string, day: number) {
  const days = weeklyDays(cron)
  if (!days || !week.includes(day) || (days.length === 1 && days[0] === day)) return cron
  const next = week.filter(d => days.includes(d) !== (d === day))
  return cron.trim().replace(/\S+$/, expression(next))
}

export function frequency(cron: string) {
  const days = weeklyDays(cron)
  if (days) {
    const rule = expression(days)
    const label = rule === '*' ? tr('Every day') : rule === '1-5' ? tr('On weekdays')
      : days.map(d => dayName(d, days.length === 1 ? 'long' : 'short')).join(', ')
    return label + ' · ' + timeOfDay(cron)
  }
  const fields = cron.trim().split(/\s+/)
  const [m, hh, date, month, w] = fields
  if (fields.length === 5 && date === '*' && month === '*' && w === '*') {
    if (hh === '*' && m === '*') return tr('Every minute')
    if (hh === '*' && m === '0') return tr('Every hour')
    if (hh.startsWith('*/') && m === '0') return `${tr('Interval in hours')} · ` + hh.slice(2)
    if (hh === '*' && m.startsWith('*/')) return `${tr('Interval in minutes')} · ` + m.slice(2)
  }
  return 'Cron · ' + cron
}

export const offset = () => String(-new Date().getTimezoneOffset())
export const zone = (n: string) =>
  `UTC${+n < 0 ? '−' : '+'}${String(Math.floor(Math.abs(+n) / 60)).padStart(2, '0')}:${String(Math.abs(+n) % 60).padStart(2, '0')}`
export const runDate = (t: number, n: string) =>
  new Date(t + Number(n) * 60000).toLocaleString(locale, {
    timeZone: 'UTC',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  })
