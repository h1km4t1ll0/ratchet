// Read calendar data locally. Never resolve a URL, alarm, attachment,
// organizer or embedded VTIMEZONE definition from the imported file.
type Entry = { id: string, title: string, start: number, end: number }
type Field = { value: string, zone: string, kind: string }
type EventFields = Map<string, Field[]>
type Stamp = { wall: number, zone: string, day: boolean }
const day = 86400000
const weekdays = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA']
const relevant = new Set(['UID', 'DTSTART', 'DTEND', 'DURATION', 'SUMMARY', 'STATUS', 'SEQUENCE',
  'RRULE', 'EXDATE', 'RDATE', 'RECURRENCE-ID'])

function invalid(): never { throw Error('Invalid calendar') }

function read(text: string) {
  if (typeof text !== 'string' || !text || text.length > 1048576 ||
      new TextEncoder().encode(text).length > 1048576 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffd\p{Cs}]/u.test(text)) invalid()
  const lines = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\n[ \t]/g, '').trimEnd().split('\n')
  if (lines.length > 32000 || lines[0].toUpperCase() !== 'BEGIN:VCALENDAR' ||
      lines.at(-1)?.toUpperCase() !== 'END:VCALENDAR') invalid()
  const records: EventFields[] = []
  const stack: string[] = []
  let closed = false
  let cancelled = false
  for (const line of lines) {
    if (!line) continue
    if (closed || line.length > 16384 || line.includes('\r')) invalid()
    const colon = line.indexOf(':')
    if (colon < 1) invalid()
    const [property, ...params] = line.slice(0, colon).split(';')
    const key = property.toUpperCase()
    const value = line.slice(colon + 1)
    if (!/^[A-Z0-9-]+$/.test(key)) invalid()
    if (key === 'BEGIN' || key === 'END') {
      const component = value.toUpperCase()
      if (params.length || !/^[A-Z0-9-]+$/.test(component)) invalid()
      if (key === 'END') {
        if (stack.pop() !== component || (!stack.length && component !== 'VCALENDAR')) invalid()
        closed = !stack.length
        continue
      }
      if (stack.length > 8 || (component === 'VCALENDAR') !== !stack.length) invalid()
      if (component === 'VEVENT') {
        if (stack.length !== 1 || records.length >= 2000) invalid()
        records.push(new Map())
      }
      stack.push(component)
      continue
    }
    if (!stack.length) invalid()
    if (stack.length === 1 && key === 'METHOD' && value.toUpperCase() === 'CANCEL') cancelled = true
    if (stack.length === 1 && key === 'VERSION' && value !== '2.0') invalid()
    if (stack.at(-1) !== 'VEVENT' || !relevant.has(key)) continue
    const event = records.at(-1)!
    const fields = event.get(key) ?? []
    if (fields.length && key !== 'EXDATE' && key !== 'RDATE') invalid()
    let zone = '', kind = ''
    for (const param of params) {
      const eq = param.indexOf('=')
      if (eq < 1) invalid()
      const name = param.slice(0, eq).toUpperCase()
      const item = param.slice(eq + 1).replace(/^"([^"]+)"$/, '$1')
      if (name === 'TZID') {
        if (zone || !/^[A-Za-z0-9_+/-]{1,80}$/.test(item)) invalid()
        zone = item
      }
      if (name === 'VALUE') {
        if (kind) invalid()
        kind = item.toUpperCase()
      }
      if (name === 'RANGE') invalid()
    }
    fields.push({ value, zone, kind })
    event.set(key, fields)
  }
  if (stack.length) invalid()
  return cancelled ? [] : records
}

function first(row: EventFields, name: string) { return row.get(name)?.[0] }

function summary(raw: string) {
  const clean = raw.replace(/\\([nN\\;,])/g, (_, c) => c === 'n' || c === 'N' ? ' ' : c)
    .replace(/[\p{Cc}\p{Cf}<>]/gu, ' ').replace(/(?:[a-z][\w+.-]{0,20}:\/\/|mailto:|www\.)\S*/gi, ' ')
    .replace(/\s+/g, ' ').trim()
  return [...clean].slice(0, 180).join('')
}

// A stable, non-secret deduplication key. Keep raw UIDs and e-mail
// addresses out of the plan. Moved instances retain their original key.
function identifier(uid: string, occurrence: number) {
  const hash = [0x811c9dc5, 0x7f4a7c15, 0x51ed270b, 0x9e3779b9]
  const value = uid + '\n' + occurrence
  for (let i = 0; i < value.length; i++) {
    for (let j = 0; j < hash.length; j++)
      hash[j] = Math.imul(hash[j] ^ value.charCodeAt(i), 16777619) >>> 0
  }
  return hash.map(x => x.toString(16).padStart(8, '0')).join('')
}

// Keep wall-clock components separate from the instant so weekly meetings
// stay at the same local hour across daylight-saving transitions.
function stamp(field: Field): Stamp {
  const { value, zone, kind } = field
  const match = /^(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d)(\d\d)(Z)?)?$/.exec(value)
  if (!match) invalid()
  const [, y, m, d, h, min, s, utc] = match
  if (Number(y) < 1000 || (zone && (!h || utc)) || (kind && kind !== (h ? 'DATE-TIME' : 'DATE'))) invalid()
  const wall = Date.UTC(+y, +m - 1, +d, +(h || 0), +(min || 0), +(s || 0))
  const date = new Date(wall)
  if (date.getUTCFullYear() !== +y || date.getUTCMonth() !== +m - 1 || date.getUTCDate() !== +d ||
      +h > 23 || +min > 59 || +s > 59) invalid()
  return { wall, zone: utc ? 'UTC' : zone, day: !h }
}

function clock() {
  const formats = new Map<string, Intl.DateTimeFormat>()
  return (value: Stamp) => {
    const { wall, zone } = value
    if (zone === 'UTC') return wall
    let format = formats.get(zone)
    if (!format) {
      if (formats.size >= 32) invalid()
      try {
        format = new Intl.DateTimeFormat('en-GB', {
          timeZone: zone || undefined, hourCycle: 'h23', year: 'numeric', month: 'numeric',
          day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
        })
      } catch { invalid() }
      formats.set(zone, format)
    }
    // Probe the earlier offset first during a repeated hour. No fixed
    // point means the local time disappeared at a DST transition.
    let probe = wall - day
    for (let step = 0; step < 4; step++) {
      const fields: Record<string, number> = {}
      for (const part of format.formatToParts(probe)) if (part.type !== 'literal') fields[part.type] = +part.value
      const seen = Date.UTC(fields.year, fields.month - 1, fields.day, fields.hour, fields.minute, fields.second)
      if (seen === wall) return probe
      probe += wall - seen
    }
    return NaN
  }
}

function duration(text: string) {
  const match = /^P(?:(\d{1,4})W|(?:(\d{1,4})D)?(?:T(?:(\d{1,4})H)?(?:(\d{1,4})M)?(?:(\d{1,4})S)?)?)$/.exec(text)
  if (!match || text.endsWith('T')) invalid()
  const [, weeks, days, hours, minutes, seconds] = match
  const nominal = (+(weeks || 0) * 7 + +(days || 0)) * day
  const exact = (+(hours || 0) * 3600 + +(minutes || 0) * 60 + +(seconds || 0)) * 1000
  if (!nominal && !exact) invalid()
  return { nominal, exact }
}

function positive(value: string) {
  if (!/^[1-9]\d{0,6}$/.test(value)) invalid()
  return +value
}

// Expand only rules we can interpret exactly. Reject unsupported modifiers
// instead of silently turning a complex recurrence into daily reminders.
function* recurrence(start: Stamp, rule: string, earliest: number, tick: () => void, instant: ReturnType<typeof clock>) {
  const values = new Map<string, string>()
  for (const pair of rule.toUpperCase().split(';')) {
    const [key, value, extra] = pair.split('=')
    if (!value || extra !== undefined || values.has(key) ||
        !['FREQ', 'INTERVAL', 'COUNT', 'UNTIL', 'BYDAY', 'WKST'].includes(key)) invalid()
    values.set(key, value)
  }
  const freq = values.get('FREQ') || ''
  const interval = positive(values.get('INTERVAL') ?? '1')
  const count = positive(values.get('COUNT') ?? '9999999')
  const until = values.get('UNTIL')
  const bound = until ? instant(stamp({ value: until, zone: until.endsWith('Z') ? '' : start.zone, kind: '' })) : Infinity
  if (Number.isNaN(bound) || (until && values.has('COUNT')) || !['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].includes(freq)) invalid()
  const anchor = new Date(start.wall)
  const week = weekdays.indexOf(values.get('WKST') ?? 'MO')
  const days = (values.get('BYDAY') ?? weekdays[anchor.getUTCDay()]).split(',')
  if (week < 0 || !days.includes(weekdays[anchor.getUTCDay()]) || days.some(d => !weekdays.includes(d)) ||
      (values.has('BYDAY') && freq !== 'WEEKLY' && freq !== 'DAILY')) invalid()
  const offsets = [...new Set(days.map(d => (weekdays.indexOf(d) - week + 7) % 7))].sort((a, b) => a - b)
  const weekStart = start.wall - ((anchor.getUTCDay() - week + 7) % 7) * day
  // Skip old periods only for uncounted rules. COUNT includes earlier
  // real occurrences but excludes nonexistent local dates and times.
  let first = 0
  if (!values.has('COUNT') && earliest > start.wall) {
    const date = new Date(earliest)
    const months = (date.getUTCFullYear() - anchor.getUTCFullYear()) * 12 + date.getUTCMonth() - anchor.getUTCMonth()
    const periods = freq === 'MONTHLY' ? months : freq === 'YEARLY' ? months / 12 :
      (earliest - start.wall) / (freq === 'WEEKLY' ? 7 * day : day)
    first = Math.max(0, Math.floor(periods / interval) - 1) * interval
  }
  let emitted = 0
  for (let i = first; emitted < count; i += interval) {
    tick()
    let walls: number[]
    if (freq === 'WEEKLY') {
      walls = offsets.map(d => weekStart + (i * 7 + d) * day)
    } else if (freq === 'DAILY') {
      const wall = start.wall + i * day
      if (values.has('BYDAY') && !days.includes(weekdays[new Date(wall).getUTCDay()])) continue
      walls = [wall]
    } else {
      const next = new Date(start.wall)
      next.setUTCMonth(anchor.getUTCMonth() + i * (freq === 'YEARLY' ? 12 : 1))
      if (!Number.isFinite(+next)) return
      if (next.getUTCDate() !== anchor.getUTCDate()) continue
      walls = [+next]
    }
    for (const wall of walls) {
      if (walls.length > 1) tick()
      if (wall < start.wall) continue
      if (wall > 253402300799999 || emitted >= count) return
      const time = instant({ ...start, wall })
      if (time > bound) return
      if (!Number.isFinite(time)) continue
      emitted++
      yield { wall, time }
    }
  }
}

export function calendar(text: string): Entry[] {
  const now = Date.now()
  const instant = clock()
  const entries = new Map<string, Entry>()
  const groups = new Map<string, Map<number, EventFields>>()
  const cancelled = (row: EventFields) => first(row, 'STATUS')?.value.toUpperCase() === 'CANCELLED'
  let work = 40000
  const tick = () => { if (--work < 0) invalid() }
  function time(field: Field) {
    const value = instant(stamp(field))
    if (!Number.isFinite(value)) invalid()
    return value
  }
  function sequence(row: EventFields) {
    const value = first(row, 'SEQUENCE')?.value ?? '0'
    if (!/^\d{1,9}$/.test(value)) invalid()
    return +value
  }
  for (const row of read(text)) {
    const uid = first(row, 'UID')?.value.trim()
    if (!uid || uid.length > 512) invalid()
    const original = first(row, 'RECURRENCE-ID')
    const key = original ? time(original) : NaN
    const group = groups.get(uid) ?? new Map<number, EventFields>()
    const prior = group.get(key)
    const order = sequence(row)
    if (!prior || order > sequence(prior) || (order === sequence(prior) && !cancelled(prior))) group.set(key, row)
    groups.set(uid, group)
  }

  for (const [uid, group] of groups) {
    const master = group.get(NaN)
    if (master && cancelled(master)) continue
    for (const [key, row] of group) {
      if (cancelled(row)) continue
      const title = summary(first(row, 'SUMMARY')?.value ?? (master && first(master, 'SUMMARY')?.value) ?? '')
      const start = stamp(first(row, 'DTSTART') ?? invalid())
      const initial = instant(start)
      if (!Number.isFinite(initial)) invalid()
      const endField = first(row, 'DTEND')
      const spanField = first(row, 'DURATION')
      let nominal = start.day ? day : 0
      let exact = 0
      if (endField) {
        const end = stamp(endField)
        if (spanField || end.day !== start.day) invalid()
        if (start.day) nominal = end.wall - start.wall
        else exact = time(endField) - initial
        if (nominal + exact <= 0) invalid()
      } else if (spanField) {
        if (start.day && spanField.value.includes('T')) invalid()
        const span = duration(spanField.value)
        nominal = span.nominal
        exact = span.exact
      }
      const rule = first(row, 'RRULE')
      const extra = row.get('RDATE') || []
      const moved = Number.isFinite(key)
      if (moved && (rule || extra.length)) invalid()
      const excluded = new Set<number>()
      for (const field of row.get('EXDATE') ?? []) {
        for (const value of field.value.split(',')) {
          tick()
          excluded.add(time({ ...field, value }))
        }
      }
      const save = (wall: number, when: number) => {
        if (!title || excluded.has(when) || (!moved && group.has(when))) return false
        const end = (nominal ? instant({ ...start, wall: wall + nominal }) : when) + exact
        if (!Number.isFinite(end) || end < when || end >= 1e14) invalid()
        if (when < now && end <= now) return false
        if (when < 0) invalid()
        const id = identifier(uid, moved ? key : rule || extra.length ? when : 0)
        entries.set(id, { id, title, start: when, end })
        return true
      }
      if (!title) continue
      if (rule) {
        let added = 0
        const earliest = now - nominal - exact - 2 * day
        for (const { wall, time } of recurrence(start, rule.value, earliest, tick, instant)) {
          if (save(wall, time) && ++added >= 100) break
        }
      } else save(start.wall, initial)
      for (const field of extra) {
        for (const value of field.value.split(',')) {
          tick()
          const valueField = { ...field, value }
          const added = stamp(valueField)
          if (added.day !== start.day) invalid()
          save(added.wall, time(valueField))
        }
      }
    }
  }
  return [...entries.values()].sort((a, b) => a.start - b.start || a.id.localeCompare(b.id)).slice(0, 100)
}
