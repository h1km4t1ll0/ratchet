import { icon } from '../art.js'
import { date, h } from '../controls.js'
import { errorMessage, required } from '../dom.js'
import { locale, tr } from '../i18n.js'
import { missionGoal, missionSessions, shortGoal, validTaskStatus } from '../chat/mission.js'
import { deskReceipts } from './desk-receipts.js'
import { hasTaskChat } from './desk-status.js'
import type { Workspace } from './workspace.js'

type Receipt = ReturnType<typeof deskReceipts>[number]
export type OpenTarget = (id: string, resolve: () => HTMLElement | null, missing: string) => Promise<void>

// The chat may have advanced since the search. Match the receipt again,
// then use the message index from the newly rendered thread.
function reportTarget(app: Workspace, expected: Receipt) {
  const task = app.state.task
  const current = task?.id === app.chatId ? task : null
  const match = deskReceipts(app.messages, current, expected.phase).find(row => row.run === expected.run &&
    row.phases === expected.phases && row.attempt === expected.attempt && row.time === expected.time)
  if (!match) return null
  return document.querySelector<HTMLElement>(
    `#feed .msg .author [data-act="copy"][data-id="${match.index}"]`)?.closest<HTMLElement>('.msg') ?? null
}

function reportRow(report: Receipt, index: number) {
  const title = shortGoal(report.goal.trim()) || tr('Background task')
  const run = report.run.length > 12 ? report.run.slice(0, 8) + '…' : report.run
  return `<li><button type="button" data-open-report="${index}">
    ${icon('route', 17)}<span><bdi>${h(title)}</bdi>
      <small>${h(tr('Phase'))} ${report.phase} / ${report.phases} · ${h(date(report.time))}
        · <bdi title="${h(tr('Run ID'))} · ${h(report.run)}">${h(run)}</bdi></small></span>
    <strong>${h(tr('Open report'))}</strong>${icon('right', 16)}
  </button></li>`
}

// Sessions identify chats, never task status. Only read the selected
// conversation on request. Searches operate on this snapshot in memory.
export function deskHistory(app: Workspace, content: HTMLElement, current: () => boolean, open: OpenTarget) {
  const { sessions } = app.state
  const task = validTaskStatus(app.state.task ?? null) ? app.state.task : null
  const chats = missionSessions(sessions, task).filter(chat => /^[a-zA-Z0-9_-]{1,64}$/.test(chat.id) &&
    (task?.id !== chat.id || hasTaskChat(task)))
  if (task && hasTaskChat(task) && !chats.some(row => row.id === task.id))
    chats.unshift({ id: task.id, title: shortGoal(missionGoal(task) || task.prompt.trim()) })
  if (!chats.length) return
  const options = chats.map(chat => `<option value="${h(chat.id)}">${h(chat.title || chat.id)}</option>`)
  content.insertAdjacentHTML('beforeend', `<section class="desk-history" aria-labelledby="deskHistory">
    <h2 id="deskHistory">${h(tr('Mission reports'))}</h2>
    <p id="deskScope">${h(tr('Choose a chat to find mission reports in its last 256 messages.'))}</p>
    <div class="desk-picker">
      <select aria-label="${h(tr('Recent chats'))}" aria-describedby="deskScope" data-desk-chat>${options.join('')}</select>
      <button type="button" class="secondary" data-load-reports>${icon('history', 16)}${h(tr('Load reports'))}</button>
    </div>
    <div class="desk-filters" hidden>
      <label>${icon('search', 16)}<input type="search" data-search-missions autocomplete="off"
        placeholder="${h(tr('Search missions'))}" aria-label="${h(tr('Search missions'))}"></label>
      <label><input type="checkbox" data-final-reports>${h(tr('Final reports only'))}</label>
    </div>
    <p class="desk-found" role="status"></p><ul class="desk-results"></ul>
  </section>`)
  const root = required('.desk-history', content)
  const chat = required<HTMLSelectElement>('[data-desk-chat]', root)
  const load = required<HTMLButtonElement>('[data-load-reports]', root)
  const filters = required('.desk-filters', root)
  const search = required<HTMLInputElement>('[data-search-missions]', root)
  const final = required<HTMLInputElement>('[data-final-reports]', root)
  const status = required('.desk-found', root)
  const results = required('.desk-results', root)
  const preferred = task?.id ?? app.chatId
  if (chats.some(row => row.id === preferred)) chat.value = preferred

  let revision = 0, source = ''
  let reports: Receipt[] = []
  function filter() {
    const term = search.value.trim().toLocaleLowerCase(locale)
    const matches = reports.map((row, index) => {
      if (final.checked && row.phase !== row.phases) return ''
      if (term && ![row.goal, row.run].some(value => value.toLocaleLowerCase(locale).includes(term))) return ''
      return reportRow(row, index)
    }).filter(Boolean)
    status.textContent = !reports.length ? tr('No mission reports in these messages.')
      : !matches.length ? tr('No matches') : tr('Reports') + ' · ' + matches.length + ' / ' + reports.length
    results.innerHTML = matches.join('')
  }
  search.oninput = final.onchange = filter
  chat.onchange = () => {
    revision++
    reports = []
    source = search.value = status.textContent = ''
    results.replaceChildren()
    filters.hidden = true
    final.checked = false
    load.removeAttribute('aria-disabled')
  }
  load.onclick = async () => {
    const id = chat.value
    if (!current() || load.ariaDisabled === 'true' || !chats.some(row => row.id === id)) return
    const request = ++revision
    const here = () => current() && request === revision && chat.value === id
    load.ariaDisabled = 'true'
    filters.hidden = true
    reports = []
    results.replaceChildren()
    status.textContent = tr('Loading…')
    try {
      const rows = await app.api('messages', { id })
      if (!here()) return
      if (!Array.isArray(rows)) throw Error(tr('Ratchet server unavailable'))
      source = id
      const active = app.state.task?.id === id ? app.state.task : null
      reports = deskReceipts(rows, active)
      const mission = active && reports.find(row => row.run === active.runId)
      if (mission) mission.goal = missionGoal(active) || mission.goal
      filters.hidden = !reports.length
      filter()
    } catch (e) {
      if (here()) status.textContent = errorMessage(e)
    } finally {
      if (here()) load.removeAttribute('aria-disabled')
    }
  }
  results.onclick = event => {
    const button = (event.target as Element).closest<HTMLButtonElement>('[data-open-report]')
    if (!button || !current() || !results.contains(button) || !source || source !== chat.value) return
    const report = reports[Number(button.dataset.openReport)]
    if (report) void open(source, () => reportTarget(app, report), tr('Report no longer available in this chat.'))
  }
}
