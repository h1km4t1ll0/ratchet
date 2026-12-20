// Read one exported appointment. Never resolve a URI, infer a time zone,
// expand a recurrence or send any calendar property to the server.
function utcStamp(value: string) {
  const match = /^([1-9]\d{3})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/i.exec(value)
  if (!match) return
  const [, year, month, day, hour, minute, second] = match
  const iso = year + '-' + month + '-' + day + 'T' + hour + ':' + minute + ':' + second + 'Z'
  const time = Date.parse(iso)
  // Date.parse can roll 31 April into May and 24:00 into tomorrow.
  if (!Number.isFinite(time) || new Date(time).toISOString() !== iso.replace('Z', '.000Z')) return
  return { label: iso, time }
}

// RFC 5545 time components only. A positive duration in exact minutes
// has one unambiguous end for a UTC appointment, even across midnight.
function elapsedMinutes(value: string) {
  const match = /^\+?PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i.exec(value)
  if (!match) return
  const [, hours, minutes, seconds] = match
  if (hours && seconds && !minutes) return
  const total = Number(hours ?? 0) * 3600 + Number(minutes ?? 0) * 60 + Number(seconds ?? 0)
  if (total <= 0 || total > 4294967295 * 60 || total % 60 !== 0) return
  return total / 60
}

const metadata = new Set([
  'UID', 'DTSTAMP', 'CREATED', 'LAST-MODIFIED', 'SEQUENCE', 'SUMMARY',
  'ATTENDEE', 'ORGANIZER', 'DESCRIPTION', 'LOCATION', 'URL', 'CATEGORIES',
  'TRANSP', 'CLASS', 'PRIORITY', 'CONTACT', 'COMMENT', 'ATTACH', 'GEO',
])

export function eventDuration(text: string) {
  if (text.length > 16384 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]|\r(?!\n)/.test(text)) return
  const lines = text.replace(/^\ufeff/, '').replace(/\r?\n[ \t]/g, '').replace(/\r?\n$/, '').split(/\r?\n/)
  if (lines.shift()?.toUpperCase() !== 'BEGIN:VCALENDAR' || lines.pop()?.toUpperCase() !== 'END:VCALENDAR') return
  let state: 'calendar' | 'event' | 'done' = 'calendar'
  let start, end, elapsed
  const seen = new Set<string>()
  for (const line of lines) {
    const field = /^([A-Za-z0-9-]+)([;:])/.exec(line)
    if (!field || !line.includes(':')) return
    const name = field[1]!.toUpperCase()
    const value = line.slice(field[0].length)
    if (state === 'event' && metadata.has(name)) continue
    if (name.startsWith('X-')) continue
    if (seen.has(name)) return
    seen.add(name)
    if (field[2] !== ':') return
    if (name === 'BEGIN' && state === 'calendar' && value.toUpperCase() === 'VEVENT') {
      state = 'event'
    } else if (name === 'END' && state === 'event' && value.toUpperCase() === 'VEVENT') {
      state = 'done'
    } else if (state === 'calendar') {
      if (name === 'VERSION' && value === '2.0') continue
      if (name === 'PRODID' || (name === 'CALSCALE' && value.toUpperCase() === 'GREGORIAN')) continue
      if (name === 'METHOD' && value.toUpperCase() === 'PUBLISH') continue
      return
    } else if (state === 'event') {
      if (name === 'DTSTART') start = utcStamp(value)
      else if (name === 'DTEND') end = utcStamp(value)
      else if (name === 'DURATION') elapsed = elapsedMinutes(value)
      else if (name !== 'STATUS' || value.toUpperCase() !== 'CONFIRMED') return
    } else return
  }
  if (!seen.has('VERSION') || state !== 'done' || !start) return
  if (seen.has('DURATION')) {
    if (seen.has('DTEND') || elapsed === undefined) return
    const time = start.time + elapsed * 60000
    if (time > Date.UTC(9999, 11, 31, 23, 59, 59)) return
    end = { time, label: new Date(time).toISOString().replace('.000Z', 'Z') }
  }
  if (!end) return
  const minutes = (end.time - start.time) / 60000
  if (minutes <= 0 || !Number.isInteger(minutes) || minutes > 4294967295) return
  return { start: start.label, end: end.label, minutes }
}
