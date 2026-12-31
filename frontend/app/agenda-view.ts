import { icon } from '../art.js'
import { date, h, ib } from '../controls.js'
import { tr } from '../i18n.js'
import type { Agenda, AgendaEntry, Radar, SyncSource } from '../types.js'
import { modeTitle, modeDetail } from './scout.js'

const uuid = (id: string) => typeof id === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)
const count = (n: number) => Number.isSafeInteger(n) && n >= 0
const time = (n: number) => count(n) && n <= 8640000000000000
const fromProvider = (row: AgendaEntry) => row.kind === 'calendar' &&
  ['Google Calendar', 'Google Drive', 'GitHub'].includes(row.detail)

function withinLimits(rows: AgendaEntry[]) {
  const mirrored = rows.filter(fromProvider).length
  return mirrored <= 6 * 100 && rows.length - mirrored <= 210
}

export function valid(data: Agenda) {
  return data && (data.paired === undefined || typeof data.paired === 'boolean') && uuid(data.revision) && typeof data.semantic === 'boolean' && typeof data.mail === 'boolean' &&
    (data.memory === undefined || data.memory === false || data.memory === true && data.semantic) &&
    typeof data.zone === 'string' && count(data.calendar) && data.calendar <= 100 && count(data.linked) &&
    (data.connections === undefined || Array.isArray(data.connections) && data.connections.length <= 6 &&
      data.connections.every(link => link && uuid(link.id) && typeof link.hint === 'string' && /^[a-f0-9]{8}$/.test(link.hint) &&
        ['calendar', 'drive', 'github'].includes(link.service) && typeof link.enabled === 'boolean' &&
        (link.checked === null || time(link.checked)) && count(link.count) && link.count <= 100) &&
      new Set(data.connections.map(link => link.id)).size === data.connections.length) &&
    // Up to six explicit sync grants with 100 items each, plus the private agenda.
    Array.isArray(data.entries) && data.entries.length <= 210 + 6 * 100 && data.entries.every(row =>
      row && uuid(row.id) && ['mail', 'calendar', 'prepare', 'remind'].includes(row.kind) &&
      ['queued', 'ready', 'done', 'failed', 'paused'].includes(row.status) && time(row.created) && time(row.due) &&
      (row.status !== 'paused' || row.kind === 'prepare' || row.kind === 'remind') &&
      (row.priority === undefined || row.priority === 'normal' || row.priority === 'high') &&
      (row.goal === undefined || typeof row.goal === 'string') &&
      (row.steps === undefined || row.kind === 'prepare' && Array.isArray(row.steps) && row.steps.length <= 3 &&
        row.steps.every(step => step && typeof step.title === 'string' && (step.result === undefined || typeof step.result === 'string'))) &&
      typeof row.title === 'string' && typeof row.detail === 'string' && Array.isArray(row.sources) &&
      row.sources.length <= 4 && row.sources.every(src => src && typeof src.chat === 'string' &&
        /^[a-zA-Z0-9_-]{1,64}$/.test(src.chat) && typeof src.text === 'string')) &&
    withinLimits(data.entries) && new Set(data.entries.map(row => row.id)).size === data.entries.length
}

export const title = () => tr('Hex’s plan')
export const button = (action: string, label: string, glyph: string, cls = '') =>
  `<button type="button" class="${cls}" data-agenda="${action}">${icon(glyph, 16)}${h(label)}</button>`
const buttonRow = (action: string, label: string, glyph: string, cls = 'primary') =>
  `<div class="agenda-buttons">${button('cancel', tr('Cancel'), 'close')}
    ${button(action, label, glyph, cls)}</div>`

export function tools(data: Agenda, ready: number, expanded: boolean) {
  const size = data.entries.filter(row => row.status !== 'done').length
  return `<button type="button" data-agenda="jump" class="agenda-label">${icon('route')}
      <strong>${h(title())}</strong>${ready ? `<b>${ready} · ${h(tr('Ready'))}</b>` : size ? `<small>${size}</small>` : ''}</button>
    ${data.memory === undefined ? '' : `<button type="button" data-agenda="interests" aria-controls="agenda-interests"
      aria-expanded="${expanded}">${icon('orbit', 16)}${h(tr('Interests'))}</button>`}
    ${data.connections ? button('connections', tr('Account sync'), 'refresh') : ''}
    ${button('calendar', tr('Calendar'), 'calendar')}${button('settings', tr('Set up'), 'settings')}`
}

function collection(source: SyncSource) {
  const service = { calendar: 'Google Calendar', drive: 'Google Drive', github: 'GitHub' }[source.service]
  return `<strong>${service} <small>· ${source.hint}</small></strong>`
}

export function connections(sources: SyncSource[]) {
  return sources.map(link => `<section class="agenda-connection" data-source="${link.id}">
    ${collection(link)}
    <p>${h(link.enabled ? tr('Sync allowed') : tr('Stopped'))} · ${h(tr('Saved'))} ${link.count}<br>
      ${h(link.checked === null ? tr('Waiting for the first check') : tr('Last checked') + ' · ' + date(link.checked))}</p>
    <div class="agenda-buttons">
      ${link.enabled ? button('disconnect', tr('Stop'), 'pause', 'secondary') : ''}
      ${button('erase-source', tr('Delete'), 'trash')}
    </div></section>`).join('') +
    `<p>${h(tr('Connect a calendar, Drive folder or GitHub repository from the terminal.'))}</p>
    <section class="snippet"><div class="row"><small class="grow">${h(tr('Terminal'))}</small>
      ${ib('snippet', 'copy', tr('Copy command'))}</div><pre class="agenda-help">./ratchet personal sync setup</pre></section>
    <div class="agenda-buttons">${button('cancel', tr('Close'), 'close', 'secondary')}</div>`
}

export function confirmSource(source: SyncSource, erase: boolean) {
  return `${collection(source)}
    <p>${h(erase ? tr('Delete this connection and its synced items from Ratchet?') :
      tr('Stop syncing and keep existing items?'))}</p>
    <p class="agenda-hint">${h(tr('Local credentials stay on the computer running sync.'))}</p>
    ${buttonRow('confirm-source', erase ? tr('Delete') : tr('Stop'), erase ? 'trash' : 'pause')}`
}

export function interests(data: Agenda, profile: Radar) {
  const { enabled, scout, webAvailable } = profile
  const memory = enabled && data.memory
  const learned = profile.items.filter(item => item.learned)
  const connect = enabled
    ? button('learn', memory ? tr('Edit') : tr('Set up'), 'settings')
    : `<button type="button" data-act="radar">${h(tr('Turn on Radar'))}${icon('right', 16)}</button>`
  return `<div class="interest-row">
      ${icon('orbit', 20)}
      <div><b>${memory ? h(tr('Interests from your chats')) + ' · ' + learned.length : h(tr('Remember my interests'))}</b>
        <small>${memory && learned.length ? h(tr('Choose a topic to see its sources or stop following it.')) :
          h(tr('Let Hex connect related interests across chats and learn from your ratings.'))}</small>
      </div>${connect}
    </div>
    ${memory && learned.length ? `<div class="interest-topics">${learned.map(item =>
      `<button type="button" data-act="radar" data-topic="${item.id}"><bdi>${h(item.topic)}</bdi>${icon('right', 14)}</button>`).join('')}</div>` : ''}
    ${enabled && scout !== undefined ? `<div class="interest-row">
      ${icon('globe', 20)}
      <div><b>${h(modeTitle(profile))}</b>
        <small>${!webAvailable ? h(tr('Web search is unavailable on this server.')) :
          modeDetail(profile)}</small>
      </div>
      <button type="button" data-act="radar" ${webAvailable ? 'data-digest' : ''}>
        ${h(webAvailable ? scout ? tr('Edit') : tr('Set up') : tr('Hex Radar'))}${icon('right', 16)}
      </button>
    </div>` : ''}`
}

export function control(row: AgendaEntry) {
  if (row.priority === undefined || !['prepare', 'remind'].includes(row.kind)) return ''
  if (row.status === 'paused') return 'resume'
  return row.status === 'queued' || row.kind === 'remind' && row.status === 'ready' ? 'pause' : ''
}

function entry(row: AgendaEntry, expanded: boolean) {
  const mirrored = fromProvider(row)
  const kind = mirrored ? row.detail : row.kind === 'remind' ? tr('Reminder') : row.kind === 'calendar' ? tr('Calendar') :
    row.kind === 'mail' ? tr('Mail') : tr('Preparation')
  const detail = mirrored || row.kind === 'calendar' && row.detail === 'Calendar' ? '' : row.detail
  const glyph = mirrored && row.detail !== 'Google Calendar' ? 'link' : row.kind === 'calendar' ? 'calendar' :
    row.kind === 'mail' ? 'mail' : row.kind === 'prepare' ? 'bolt' : 'clock'
  const state = row.status === 'paused' ? tr('Paused') : row.status === 'failed' ? tr('Preparation failed after 3 attempts') :
    row.status === 'ready' ? tr('Ready') : row.status === 'queued' ? tr('Queued') : tr('Done')
  const steps = row.steps || []
  const complete = steps.filter(s => s.result).length
  const action = control(row)
  const controls = action === 'pause' ? button('pause', tr('Pause'), 'pause') :
    action === 'resume' ? button('resume', tr('Resume'), 'play') : ''
  return `<details class="agenda-entry" data-entry="${row.id}" data-state="${row.status}" ${expanded ? 'open' : ''}>
    <summary>
      <span class="agenda-symbol">${icon(glyph, 19)}</span>
      <span class="agenda-subject">
        <span class="agenda-meta"><b>${h(kind)}</b>${row.priority === 'high' ? ' · <em>' + h(tr('High priority')) + '</em>' : ''}
          · <time>${h(date(row.due || row.created))}</time> · ${h(state)}${steps.length ? ' · ' + complete + '/' + steps.length : ''}</span>
        <strong dir="auto">${h(row.title)}</strong>
        ${detail ? `<span class="agenda-snippet" dir="auto">${h(detail)}</span>` : ''}
      </span>
    </summary>
    <div class="agenda-content">
      ${row.goal ? `<p dir="auto">${h(row.goal)}</p>` : ''}
      ${steps.length ? `<ol class="initiative-steps">${steps.map((s, i) => `<li data-complete="${!!s.result}">
        <span>${s.result ? icon('check', 14) : i + 1}</span><div><strong dir="auto">${h(s.title)}</strong>
        ${s.result ? `<p dir="auto">${h(s.result)}</p>` : ''}</div></li>`).join('')}</ol>` : ''}
      ${detail && !steps.some(s => s.result === detail) ? `<p dir="auto">${h(detail)}</p>` : ''}
      ${row.sources.map(src => `<div class="agenda-source"><blockquote dir="auto">${h(src.text)}</blockquote>
        <a class="deep-link" href="#/chats/${h(src.chat)}">${icon('chat', 14)}${h(tr('Open source chat'))}${icon('right', 14)}</a></div>`).join('')}
      <div class="agenda-buttons">${button('dismiss', tr('Delete'), 'trash')}${controls}
        ${row.status !== 'done' && row.status !== 'failed' ? button('done', tr('Done'), 'check', 'secondary') : ''}</div>
    </div>
  </details>`
}

export function feed(data: Agenda, all: boolean, opened: Set<string>) {
  const ready = data.entries.filter(row => row.status === 'ready')
  const queued = data.entries.filter(row => row.status === 'queued').sort((a, b) => a.due - b.due)
  const pending = [...ready, ...data.entries.filter(row => row.status === 'failed'), ...queued, ...data.entries.filter(row => row.status === 'paused')]
    .sort((a, b) => Number(b.priority === 'high' && b.status !== 'paused') - Number(a.priority === 'high' && a.status !== 'paused'))
  const done = data.entries.filter(row => row.status === 'done')
  const rows = all ? [...pending, ...done] : pending.slice(0, 3)
  return rows.map(row => entry(row, opened.has(row.id))).join('') +
    (all ? button('less', tr('Back'), 'left') :
      data.entries.length > rows.length ? button('more', tr('Show older'), 'down') : '')
}

export function settings(data: Agenda, eligible: boolean, zone: string) {
  const choice = (name: string, label: string, note: string, checked: boolean, disabled: boolean) =>
    `<label class="agenda-option"><input type="checkbox" name="${name}" ${checked ? 'checked' : ''} ${disabled ? 'disabled' : ''}>
      <span><strong>${h(label)}</strong><small>${h(note)}</small></span></label>`
  return `${choice('semantic', tr('Tasks from chats'),
    tr('Up to 12 times a day, Hex sends Codex up to 20 short messages from your chats, previous task titles, local time and time zone. Each plan can add up to 2 tasks. Preparing a result can take up to 3 extra Codex requests per task. No email, calendar or external actions. Turning this off deletes chat tasks.'),
    data.semantic, !data.semantic && !eligible)}
    <p class="agenda-hint">${h(tr('Each step can use earlier results from the same task.'))}</p>
    ${!eligible ? `<p class="agenda-hint">${h(tr('Requires Radar and the Codex provider.'))}</p>` : ''}
    ${data.paired === false && data.semantic ? `<p class="agenda-hint">${h(tr('Connect Codex'))} <code>./ratchet codex</code></p>` : ''}
    ${data.memory === undefined ? '' : choice('memory', tr('Remember my interests'),
      tr('Codex receives up to 20 topics and rating counts, including skips if enabled. Hex can follow one new topic per plan from two chats. Web alerts search these topics if enabled. Turning this off deletes learned topics and ratings.'),
      data.memory, !data.semantic || !eligible && !data.memory)}
    ${choice('mail', tr('Check mail'),
      tr('Every 30 minutes, Hex checks up to five unread headers per linked mailbox and saves relevant subjects and senders as private tasks. Turning this off erases mail tasks.'),
      data.mail, !data.mail && !data.linked)}
    ${!data.linked ? button('link', tr('Mail accounts'), 'link', 'secondary') : ''}
    <p class="agenda-zone">${icon('clock', 16)}${h(tr('Use local time'))} · ${h(zone)}</p>
    ${buttonRow('save', tr('Save'), 'check')}`
}

export function importCalendar(count: number) {
  return `<p>${h(tr('Choose an .ics file up to 1 MB. Save replaces your calendar with up to 100 upcoming events. Hex reminds you 15 minutes before each event.'))}</p>
    <label class="agenda-file">${icon('calendar', 22)}${h(tr('Choose calendar file'))}
      <input type="file" accept=".ics,text/calendar"></label>
    <div class="agenda-preview" aria-live="polite"></div>
    ${count ? button('remove', tr('Delete') + ' · ' + count, 'trash') : ''}`
}

export function preview(events: {title: string; start: number}[]) {
  if (!events.length) return `<p>${h(tr('No matches'))}</p>`
  return `<div class="agenda-events">${events.map(e =>
    `<div><time>${h(date(e.start))}</time><bdi>${h(e.title)}</bdi></div>`).join('')}</div>
    ${buttonRow('replace', tr('Save') + ' · ' + events.length, 'check')}`
}

export function confirmErase(label: string) {
  return `<p>${h(tr('Delete selected entry?'))}</p><p dir="auto">${h(label)}</p>
    ${buttonRow('erase', tr('Delete'), 'trash', 'secondary danger')}`
}
