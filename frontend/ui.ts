import { comparisonList } from './filters.js'
import { proofDigest } from './toolcases.js'
import { proofBadge, proofError } from './proof.js'
import type { User, State, Message, Version, ToolPlan, Plan } from './types.js'
import { tr, locale, localized, languageButton } from './i18n.js'
import { connection } from './models.js'
import { copyLink } from './inside.js'
import { chatPlan } from './learning.js'
import { editPreview, markdown, settingPreview } from './chat.js'
import { reasoningSlot } from './reasoning.js'
import { icon as i } from './art.js'
import { h, button, ib, date } from './controls.js'
export { h, button, ib, date } from './controls.js'
export const nav: Record<string, string> = localized(() => ({
  history: tr('All chats'),
  tool: tr('Tools'),
  skill: tr('Skills'),
  memory: tr('Knowledge base'),
  evolve: tr('How Hex responds'),
  clock: tr('Schedule'),
  settings: tr('Settings'),
  stats: tr('Statistics'),
  access: tr('Access'),
}))
export const tools: Record<string, string[]> = localized(() => ({
  list: ['folder', tr('List files'), tr('Displays the contents of the workspace folder.')],
  read: ['copy', tr('Read a file'), tr('Reads text files up to 64 KB.')],
  search: ['search', tr('Search a file'), tr('Returns matches with line numbers.')],
  write: ['plus', tr('Create a file'), tr('Writes a new file to the workspace.')],
  edit: ['edit', tr('Edit a file'), tr('Replaces an exact fragment if it occurs only once.')],
  organize: ['folder', tr('Organize files'), tr('Project root')],
  move: ['right', tr('Move file'), 'workspace · /move a.txt -> docs/a.txt'],
  mkdir: ['folder', tr('Create folder'), 'workspace · /mkdir docs'],
  skill: ['skill', tr('Load a skill'), tr('Opens a saved instruction by name.')],
  recall: ['memory', tr('Search memory'), tr('Adds up to eight relevant notes to the request.')],
  remember: ['memory', tr('Save to memory'), tr('Allows the agent to save notes.')],
  delegate: ['chat', tr('Delegate'), tr('Runs a subtask in a separate context without writing.')],
  propose: [
    'evolve',
    tr('Suggest Ratchet edit'),
    tr(
      'Use a local API, MLX or Operator in chat. The provider receives the selected module. Changes require separate review.',
    ),
  ],
  plugin: ['bolt', tr('External tool'), tr('Invokes the HTTP handler from RATCHET_PLUGIN_URL.')],
}))
export function rail(s: State, page: string, id: string, me: User) {
  const link = (k: string) => button('page', k, nav[k], k, k === page ? 'active' : '')
  const pages = ['tool', 'skill', 'memory', 'evolve', 'stats']
  const admin = me.role === 'admin'
  return `<div class="brand"><img src="/mark.svg" alt="">Ratchet<button class="icon mobile" data-act="menu" aria-label="${tr('Close')}">${i('close')}</button></div>
    <button class="new" data-act="new">${i('plus', 20)}${tr('New chat')}<kbd>⌘ K</kbd></button>
    ${button('page', 'search', tr('All chats'), 'history', page === 'history' ? 'active' : '')}
    <div class="navtitle">${tr('Recent chats')}</div>
    <div class="recent">${
      s.sessions
        .map((c) =>
          button('open', null, c.title || c.id, c.id, page === 'chat' && c.id === id ? 'active' : ''),
        )
        .join('') || `<div class="tip">${tr('Your conversations will appear here')}</div>`
    }</div>
    <div class="foot">
     ${admin ? `${link('clock')}<details class="agent-nav" ${pages.includes(page) ? 'open' : ''}><summary>${i('model')}<span class="grow">${tr('Agent')}</span>${i('down', 16)}</summary><div>${pages.map(link).join('')}</div></details>${link('settings')}` : link('stats')}
     <button class="account" data-act="page" data-id="access"><span class="avatar">${h(me.username[0].toUpperCase())}</span><span class="grow"><b>${h(me.username)}</b><small>${h(me.tenant)} · ${tr('Access')}</small></span>${i('shield', 16)}</button></div>`
}
export function top(s: State, page: string, id: string) {
  const chat = s.sessions.find((x) => x.id === id)
  return `${ib('menu', 'panel', tr('Menu'))}${page !== 'chat' ? ib('backChat', 'left', tr('Return to chat')) : ''}<span class="clip">${h(nav[page] || chat?.title || tr('New chat'))}</span>
    ${page === 'chat' && chat ? ib('rename', 'edit', tr('Rename'), id) : ''}<div class="grow"></div>
    <span class="online ${s.busy ? 'busy' : ''}">${s.busy ? tr('Working') : tr('Server online')}</span>
    ${s.config.provider === 'relay' ? button('operator', 'terminal', tr('Operator')) : ''}
    ${page === 'chat' ? ib('events', 'log', tr('Activity log')) : ib('refresh', 'refresh', tr('Refresh'))}
    ${languageButton()}`
}
export function chat() {
  const trigger = 'type="button" aria-haspopup="dialog" aria-controls="quick" aria-expanded="false"'
  return `<div class="scroll" id="feed"></div>
  <form class="composer" id="compose">
    <div class="box"><div id="intent" hidden></div><textarea name="input" aria-label="${tr('Message')}" placeholder="${tr('Type a message')}" maxlength="16000" rows="2" required></textarea>
    <div class="tools" role="listbox" aria-label="${tr('Commands')}"></div><div class="bar">
      <button ${trigger} data-act="quickCommands" aria-keyshortcuts="Control+/ Meta+/" aria-label="${tr('Commands and tools')}">${i('plus', 22)}</button>
      <button ${trigger} class="mode-btn" data-act="permissions"></button>
      <div class="grow"></div>
      <button ${trigger} class="provider" data-act="quickModel"></button>
      <button class="send" aria-label="${tr('Send')}">${i('arrow', 21)}</button>
    </div></div>
  </form><div id="quick" class="quick" role="dialog" hidden></div>`
}
function verificationShortcut() {
  return `<button type="button" class="verify-link" data-act="writeScript" data-id="verify">
    ${i('shield', 25)}
    <span><strong>${tr('Verify Rattle code')}</strong>
      <small>${tr('Catch a bug the sample misses. No model needed.')}</small></span>
    ${i('right', 17)}
  </button>`
}

export interface CsvQuery {
  tool: 'sum_csv' | 'select_csv'
  path: string
  column: string
  filter: string
}

// Recognize only the canonical single-line form emitted by the query
// editor. A match can reopen the editor. It never authorizes execution.
export function csvSkill(text: string): CsvQuery | undefined {
  if (/[\u0000-\u001f\u007f\u2028\u2029]/.test(text) || text !== text.trim()) return
  const match = /^\/(sum_csv|select_csv) (\S+) (\S+)(?: (\S.*))?$/.exec(text)
  if (!match) return
  const [, tool, path, column, filter = ''] = match
  if (path && column && (tool === 'sum_csv' || tool === 'select_csv'))
    return { tool, path, column, filter }
}

export function csvAction(message?: Message): CsvQuery | undefined {
  if (message?.role !== 'action') return
  try {
    const query = JSON.parse(message.content)
    if (query.tool !== 'sum_csv' && query.tool !== 'select_csv') return
    if ([query.path, query.column, query.filter].every(value => typeof value === 'string' && !/[\r\n]/.test(value)))
      return query
  } catch {
    // Older traces may have plain text instead of structured arguments.
  }
}

// Show historical evidence only for adjacent settled actions. Never infer
// a write or readback from a model summary, an error or an incomplete turn.
export function csvReadback(messages: Message[], index: number, tenant = 'default') {
  if (!csvAction(messages[index])) return
  const result = messages[index + 1]
  const write = messages[index + 2]
  const receipt = messages[index + 3]
  const read = messages[index + 4]
  const check = messages[index + 5]
  if (result?.role !== 'observation' || write?.role !== 'action' || receipt?.role !== 'observation'
    || read?.role !== 'action' || check?.role !== 'observation') return
  const text = result.content
  if (!text || text.startsWith('error: ') || text.startsWith('0 rows matched.') || check.content !== text) return
  try {
    const saved = JSON.parse(write.content)
    const opened = JSON.parse(read.content)
    if (saved.tool !== 'write' || typeof saved.path !== 'string' || !saved.path || saved.input !== text
      || opened.tool !== 'read' || opened.path !== saved.path) return
    const bytes = new TextEncoder().encode(text).length
    // The engine logs a path relative to the runtime; tool calls themselves
    // use paths relative to the active tenant's workspace.
    const root = tenant === 'default' ? 'workspace' : 'tenants/' + tenant
    if (bytes <= 8192 && receipt.content === `saved ${bytes} bytes to ${root}/${saved.path}`) return saved.path as string
  } catch {
    // Older traces may not carry structured call records.
  }
}

// An export event is engine metadata. Bind it to the immediately preceding
// selection, tenant-scoped save and read. Ordinary chat text is never a receipt.
export function exportRecord(messages: Message[], index: number, tenant: string) {
  const source = index - 6
  const query = csvAction(messages[source])
  const message = messages[index]
  if (query?.tool !== 'select_csv' || message?.role !== 'export_receipt') return
  const path = csvReadback(messages, source, tenant)
  if (!path) return
  const value = messages[index - 1].content
  const bytes = new TextEncoder().encode(value).length
  try {
    const record: unknown = JSON.parse(message.content)
    if (!record || typeof record !== 'object' || Object.keys(record).length !== 2 ||
        !('path' in record) || record.path !== path || !('bytes' in record) || record.bytes !== bytes) return
  } catch {
    return
  }
  const command = queryInstruction(query)
  return { source, query, path, bytes, value, command }
}

// A skill must round-trip as exactly one command. For example, a space in
// a filename must never move part of the path into the column or filter.
function queryInstruction(query: CsvQuery) {
  const command = '/select_csv ' + query.path + ' ' + query.column + (query.filter ? ' ' + query.filter : '')
  if (new TextEncoder().encode(command).length > 8192) return
  const parsed = csvSkill(command)
  if (parsed && parsed.path === query.path && parsed.column === query.column && parsed.filter === query.filter)
    return command
}

function exportCard(messages: Message[], index: number, tenant: string, canReuse: boolean, canSave: boolean) {
  const record = exportRecord(messages, index, tenant)
  if (!record) return ''
  const { source, query, path, bytes, value, command } = record
  const size = new Intl.NumberFormat(locale, { style: 'unit', unit: 'byte', unitDisplay: 'long' }).format(bytes)
  return `<details class="export-receipt">
    <summary>
      <span class="receipt-check">${i('check', 17)}</span>
      <span><strong>${tr('Saved and read back')}</strong><bdi>${h(path)}</bdi></span>
      <small>${h(size)}</small>${i('down', 16)}
    </summary>
    <div class="receipt-body">
      <div class="row"><span class="grow">${tr('File matched the result on readback')}</span>${ib('copy', 'copy', tr('Copy text'), index - 1)}</div>
      <pre dir="auto">${h(value)}</pre>
      <code dir="ltr">/select_csv ${h(query.path)} ${h(query.column)} ${h(query.filter)}</code>
      ${comparisonList(query.filter)}
      ${canReuse ? `<div class="receipt-actions">
        ${button('editCsv', 'table', tr('Reuse query'), source)}
        ${canSave && command ? button('receiptSkill', 'skill', tr('Prepare skill'), index) : ''}
      </div>` : ''}
    </div>
  </details>`
}

export function feed(s: State, messages: Message[], waiting: boolean, admin: boolean, session: string, checkingScript = false, tenant = 'default') {
  if (!messages.length && !waiting)
    return `<div class="empty">
   <button type="button" class="hex-play" data-act="hex" title="${tr('Hex · Ferret mechanic')}" aria-label="${tr('Change Hex’s pose')}"><span class="hex" data-pose="ready" aria-hidden="true"></span></button>
   <h1>${tr('What can Hex do for you?')}</h1>
   <p>${s.config.provider === 'offline' ? tr('Start with tools or connect a model.') : tr('Ask a question or schedule a recurring task.')}</p>
   <div class="suggestions">${admin ? verificationShortcut() : ''}${button('chatSchedule', 'clock', tr('Schedule a task'))}${s.config.tools.split(',').includes('list') ? (s.project ? button('run', 'folder', tr('Project root'), '/project') : button('run', 'folder', tr('Show files'), '/list')) : ''}${s.config.provider === 'offline' ? button('picker', 'model', tr('Connect model')) : button('commands', 'terminal', tr('All commands'))}</div></div>`
  return `<div class="thread">${messages
    .map((m, n) => {
      const text = h(m.content)
      if (m.role === 'plan') {
        const plan: ToolPlan | (Plan & { kind?: 'schedule' }) = JSON.parse(m.content)
        const { token } = plan
        const active = admin && n === messages.findLastIndex((row) => row.role === 'plan' || row.decision)
        if (plan.kind === 'tool') return toolPlan(plan, active)
        const job = messages.some((row) => row.decision === token) && s.jobs.find((j) => j.id === token)
        return chatPlan(
          m,
          active,
          job,
          admin,
        )
      }
      if (m.role === 'user') {
        const save = admin && !m.content.trimStart().startsWith('/') ? ib('skillFromMessage', 'skill', tr('Save skill'), n) : ''
        return `<div class="msg user pre"><span>${text}</span>${save}</div>${reasoningSlot(session, m.time)}`
      }
      if (m.role === 'assistant')
        return `<div class="msg"><div class="author"><img src="/mark.svg" alt="">Ratchet <small>${date(m.time)}</small><div class="grow"></div>${ib('copy', 'copy', tr('Copy'), n)}${admin ? ib('noteDraft', 'memory', tr('Add to memory'), n) : ''}${button('feedback', 'evolve', tr('Improve'), n, 'quiet feedback', tr('How should Hex respond differently?'))}</div><div class="pre">${markdown(m.content, admin)}</div></div>`
      if (m.role === 'error') return `<div class="msg danger pre">${proofError(tr(m.content))}</div>`
      if (m.role === 'export_receipt') {
        const enabled = s.config.tools.split(',')
        return exportCard(messages, n, tenant, admin && !waiting && enabled.includes('read'), enabled.includes('skill'))
      }
      if (m.role === 'observation') return ''
      const observation = messages[n + 1]?.role === 'observation' ? messages[n + 1].content : ''
      const csv = csvAction(m)
      if (csv) {
        const label = csv.tool === 'sum_csv' ? tr('Sum a column') : tr('Filter rows')
        const edit = admin && s.config.tools.split(',').includes('read') ? ib('editCsv', 'table', tr('Edit'), n) : ''
        // Retain the older inline trace for chats without a dedicated event.
        const path = messages[n + 6]?.role === 'export_receipt' ? undefined : csvReadback(messages, n, tenant)
        const receipt = path ? `<div class="csv-receipt">${i('check', 17)}<span>${tr('File matched the result on readback')}<bdi>${h(path)}</bdi></span></div>` : ''
        return `<details class="csv-trace"><summary>${h(label)} · ${h(csv.path)}</summary>
          <div class="row"><code class="grow">/${csv.tool} ${h(csv.path)} ${h(csv.column)} ${h(csv.filter)}</code>${edit}</div>
          <pre>${h(observation)}</pre>${receipt}</details>`
      }
      let tool = ''
      let path = ''
      try {
        const action = JSON.parse(m.content)
        tool = action.tool
        const setting = m.role === 'action' && tool === 'set_ini' && settingPreview(action)
        if (setting) {
          const failed = observation.startsWith('error: ')
          return `<details class="ini-trace"><summary>${h(action.path)} · [${h(action.section)}] ${h(action.key)}</summary>
            ${setting}<pre${failed ? ' class="danger"' : ''}>${h(observation)}</pre></details>`
        }
        if (m.role === 'action' && tool === 'edit' && typeof action.path === 'string' &&
            typeof action.old === 'string' && typeof action.input === 'string') {
          const failed = observation.startsWith('error: ')
          return `<details class="edit-trace"><summary>${tr('Replace file fragment')} · ${h(action.path)}</summary>
            ${editPreview(action.old, action.input)}<pre${failed ? ' class="danger"' : ''}>${h(observation)}</pre></details>`
        }
        path = typeof action.path === 'string' ? action.path : tool === 'list' ? '.' : ''
      } catch {}
      const outside = path.startsWith('/') && observation.startsWith('error: ')
      const label = path === '.' ? 'workspace' : path
      const warning = outside ? `<div class="msg danger pre">${h(tr(observation.slice(7)))}</div>` : ''
      return `<details><summary>${tr('Tool')} · ${h(tool)}${label ? ' · ' + h(label) : ''}</summary><pre>${text}</pre><pre>${h(observation)}</pre></details>${warning}`
    })
    .join(
      '',
    )}${waiting ? `<p class="row" role="status"><span class="hex" data-pose="dive" aria-hidden="true"></span>${checkingScript ? tr('Writing and checking the script') : tr('Working on it…')}</p>` : ''}</div>`
}
export const field = (title: string, key: string, value = '', type = 'text', extra = '') =>
  `<label>${title}${type === 'area' ? `<textarea rows="4" name="${key}" ${extra}>${h(value)}</textarea>` : `<input type="${type}" name="${key}" value="${h(value)}" ${extra}>`}</label>`
export const submit = (text: string) => `<button class="primary">${text}</button>`
export const item = (icon: string, title: string, desc: string | null, actions = '') =>
  `<div class="item"><div class="symbol">${i(icon)}</div><div class="grow"><h3>${h(title)}</h3>${desc ? `<p>${h(desc)}</p>` : ''}</div>${actions}</div>`
const form = (op: string, inside: string, label: string) => `<form class="card" id="${op}">${inside}${submit(label)}</form>`
export function page(s: State, key: string) {
  const c = s.config
  const layout = (desc: string, body: string) =>
    `<div class="scroll"><div class="page"><h1>${nav[key]}</h1><p>${desc}</p>${body}</div></div>`
  switch (key) {
    case 'history':
      return layout(
        tr('Conversation history in this workspace.'),
        `<input id="filter" type="search" aria-label="${tr('Search chats')}" placeholder="${tr('Search by name')}">${s.sessions.map((x) => `<div class="item"><button class="grow" data-act="open" data-id="${h(x.id)}">${i('chat')}<span class="grow clip">${h(x.title || x.id)}</span></button>${ib('rename', 'edit', tr('Rename'), x.id)}${ib('deleteChat', 'trash', tr('Delete chat'), x.id)}</div>`).join('') || `<p>${tr('No chats yet.')}</p>`}`,
      )
    case 'tool':
      return layout(
        tr(
          'Select tools for the entire workspace. You can change the action confirmation order in the chat below the message field.',
        ),
        `<div class="row"><h2 class="grow">${tr('Rattle tools')}</h2>${button('insert', 'plus', tr('Create tool'), 'tool')}</div>
        <p>${tr('Text and calculations only. No file or network access.')}</p>
        ${(s.custom || []).map(k => item('tool', k, '/use ' + k, `<div class="tool-shortcuts">
          ${copyLink('#/tools/' + k)}${ib('inspectTool', 'shield', tr('Verify Rattle code'), k)}
          ${ib('insert', 'play', tr('Run tool'), 'use ' + k)}${ib('deleteTool', 'trash', tr('Delete'), k)}
        </div>`)).join('')}
        <div class="card">${Object.entries(tools)
          .filter(([key]) => key !== 'organize' || s.project)
          .map(([k, [ic, t, d]]) =>
            item(
              ic,
              t + ' · ' + k,
              k === 'organize' ? d + ' · ' + s.project : d,
              copyLink('#/tools/' + k) +
                `<input type="checkbox" class="switch"  aria-label="${t}" data-tool="${k}" ${c.tools.split(',').includes(k) ? 'checked' : ''} ${(k === 'plugin' && !s.plugin) || (k === 'propose' && !c.canPropose) ? 'disabled' : ''}>`,
            ),
          )
          .join('')}</div>${button('commands', 'terminal', tr('Run tool'))}`,
      )
    case 'skill':
      return layout(
        tr('Save instructions that the agent can invoke by name.'),
        `<div class="skill-actions">${s.skills.length ? `<input type="search" id="skillFilter" aria-label="${tr('Search by name')}" placeholder="${tr('Search by name')}">` : ''}
          ${button('skillForm', 'plus', tr('Add skill'), '', 'primary')}</div>
          <p role="status" id="noSkills" hidden>${tr('Nothing matched')}</p>
          ${s.skills.map((x) => `<article class="saved-skill">
          <div class="row">${i('skill')}<h3 class="grow">${h(x)}</h3>${copyLink('#/skills/' + x)}${ib('skillForm', 'edit', tr('Edit'), x)}${ib('deleteSkill', 'trash', tr('Delete'), x)}</div>
          ${c.tools.split(',').includes('skill') ? button('applySkill', 'chat', tr('Use in chat'), x, 'quiet') : ''}
        </article>`).join('')}`,
      )
    case 'memory':
      return layout(
        tr(
          'Each line is a separate note. Start a line with ! to give it priority. Up to eight different notes will be included in the context.',
        ),
        `${form('memory', field(tr('Long-term memory'), 'input', s.memory, 'area', `style="min-height:220px" placeholder="${tr('Preferences, decisions, project facts')}"`), tr('Save memory'))}
  ${button('memoryHistory', 'history', tr('Version history'))}
  <h2>${tr('Vector search')}</h2><p>${tr('Cosine similarity by character trigrams. Search runs locally.')}</p>${form('recall', field(tr('What to find'), 'input', '', 'text', 'required'), tr('Find notes'))}<div id="results" class="pre"></div>`,
      )
    case 'settings':
      return `<div class="scroll"><div class="page preferences">
      <div class="switch-tabs" aria-label="${tr('Settings section')}">
      <button data-act="settingsTab" data-id="model" aria-pressed="${!s.extensions}">${i('model', 16)}${tr('Model')}</button>
      <button data-act="settingsTab" data-id="extensions" aria-pressed="${!!s.extensions}">${i('evolve', 16)}${tr('Extensions')}</button>
      </div>
      ${
        s.extensions
          ? `  <h2>${tr('New extension')}</h2><p>${tr('Create a skill or request a source code change.')}</p>
  ${form('generate', `<label>${tr('Extension type')}<select name="module"><option value="">${tr('Skill')}</option>${['agent', 'memory', 'jobs', 'api', 'evolve'].map((v) => `<option value="${v}">${tr('Code')} · ${v}.rt</option>`).join('')}</select><small>${tr('To modify code, the selected file is sent to the provider. The agent will prepare a patch for review.')}</small></label>` + field(tr('What’s missing'), 'input', '', 'area', `required placeholder="${tr('For example, checking pull request descriptions against team rules')}"`), tr('Prepare skill'))}
    <h2>${tr('Code suggestions')}</h2><p>${tr('Last 15 suggestions from settings and chat. Installation is manual only after review.')}</p>
    ${(s.patches || []).map((x) => item('evolve', x.module + '.rt · ' + date(Number(x.id)), { ready: tr('Ready for review'), present: tr('Fragment already in code'), stale: tr('Source changed') }[x.status], button('patch', 'eye', tr('Open'), x.id))).join('') || `<p>${tr('No suggestions yet.')}</p>`}`
          : connection({ ...s, totalTools: Object.keys(tools).length })
      }
      </div></div>`
  }
  throw Error('Unknown page ' + key)
}

export function memoryHistory(rows: Version[]) {
  if (!rows.length) return `<p>${tr('No previous versions.')}</p>`
  return `<div class="versions">${rows.map(({ id, time, text }) =>
    `<details name="version">
      <summary>${date(time)}<small class="clip">${h(text.trim().slice(0, 100) || '∅')}</small></summary>
      <div class="pre">${h(text || '∅')}</div>
      ${button('restoreMemory', 'history', tr('Restore'), id)}
    </details>`).join('')}</div>
    ${button('clearMemoryHistory', 'trash', tr('Clear history'), '', 'quiet danger')}`
}

// A textarea drops leading LF and normalizes CR. Replay the stored message
// instead. Only a complete current draft can supply an input and expectation.
function validToolReview(plan: ToolPlan): plan is ToolPlan & { sample: string } {
  return typeof plan.token === 'string' && !!plan.token && typeof plan.title === 'string' && !!plan.title.trim() &&
    proofDigest(plan.proof) && typeof plan.example === 'string' &&
    typeof plan.sample === 'string' && /\P{White_Space}/u.test(plan.sample) &&
    typeof plan.script === 'string' && !!plan.script.trim() && !plan.script.includes('\0')
}

function pendingPlan(messages: Message[], token: string): Plan | ToolPlan | undefined {
  const current = messages.findLast(m => m.role === 'plan' || m.decision)
  if (current?.role !== 'plan' || !token) return
  try {
    const plan = JSON.parse(current.content)
    if (plan?.token === token) return plan
  } catch {
    return
  }
}

export function pendingExample(messages: Message[], token: string) {
  const plan = pendingPlan(messages, token)
  if (plan && 'kind' in plan && plan.kind === 'tool' && validToolReview(plan))
    return { input: plan.example, expected: plan.sample }
}

export function matchesPendingSource(messages: Message[], token: string, script: unknown) {
  return typeof script === 'string' && pendingPlan(messages, token)?.script === script
}

// Keep ordinary examples readable. Expose empty strings, edge spaces and
// control characters as JSON so the browser cannot silently replace them.
function sampleText(text: string) {
  const hidden = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu
  if (text && text === text.trim() && !hidden.test(text)) return h(text)
  const literal = JSON.stringify(text).replace(hidden, ch =>
    ch.split('').map(unit => '\\u' + unit.charCodeAt(0).toString(16).padStart(4, '0')).join(''))
  return `<small>JSON</small> <code>${h(literal)}</code>`
}

// A count is separate from the Rattle verdict. Show only a recognized
// server unit alongside a complete, tested decimal result.
function checkedUnit(plan: ToolPlan) {
  if (plan.outputCheck !== 'input' || typeof plan.sample !== 'string' || !/^(?:0|[1-9][0-9]*)$/.test(plan.sample)) return
  switch (plan.measurement) {
    case 'bytes': return tr('UTF-8 bytes')
    case 'scalars': return tr('Unicode code points')
    case 'words': return tr('Whitespace-separated words')
    case 'lines': return tr('Lines')
  }
}

function toolPlan(plan: ToolPlan, active: boolean) {
  const title = h(plan.title)
  const source = `<pre><code>${h(plan.script).replaceAll('\r', '&#13;')}</code></pre>`
  if (!active) return `<details><summary>${tr('Tool')} · ${title}</summary>${source}</details>`
  const valid = validToolReview(plan)
  const unit = valid && checkedUnit(plan)
  // Pre-fill only an exact, editable copy. One extra LF protects a
  // leading blank line. The original remains available for a separate run.
  const initial = valid && !/[\r\0]/.test(plan.example) ? plan.example : ''
  return `<form id="toolPlan" class="hex-panel in-plan" data-token="${h(plan.token)}"${valid ? '' : ' data-rejected="true"'}>
    <div class="row"><span class="job-icon">${i('tool', 18)}</span><strong class="grow clip"><small>/use</small> ${title}</strong></div>
    ${valid ? `${proofBadge(plan.proof, undefined, plan.outputCheck === 'input' ? 'input' : undefined)}
      <div class="build-preview tool-example">
        <div><small>${tr('Input')}</small><div class="pre">${sampleText(plan.example)}</div></div>
        <div><small>${tr('Actual output')}${unit ? ' · ' + h(unit) : ''}</small><div class="pre">→ ${sampleText(plan.sample)}</div></div>
        ${unit ? `<small class="count-check">${tr('Count checked on empty and multilingual text.')}</small>` : ''}
        <div class="example-actions">
          ${button('replayTool', 'refresh', tr('Run original example'), '', 'quiet')}
          <span role="status"></span>
        </div>
      </div>` : ''}
    <details class="tool-code"><summary>${tr('Code')} · Rattle</summary>${source}</details>
    ${valid ? `<details class="tool-test"><summary>${tr('Try your own input')}</summary>
      <textarea rows="3" aria-label="${tr('Try your own input')}" spellcheck="false">\n${h(initial)}</textarea>
      ${button('tryTool', 'play', tr('Test run'))}
      <div class="dry-run pre" role="status" hidden></div>
    </details>` : ''}
    <small>${tr('Text and calculations only. No file or network access.')}</small>
    <div class="hex-error" role="alert">${valid ? '' : tr('Incomplete preview. Generate a new tool.')}</div>
    <div class="hex-bottom">${button('cancelTool', null, tr('Cancel'), '', 'quiet')}<button class="primary"${valid ? '' : ' disabled'}>${tr('Enable')}</button></div>
  </form>`
}
