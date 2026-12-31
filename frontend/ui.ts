import { missionSessions } from './chat/mission.js'
import type { User, State, Version } from './types.js'
import { tr, localized, languageButton } from './i18n.js'
import { connection } from './models.js'
import { copyLink } from './inside.js'
import { icon as i } from './art.js'
import { h, button, ib, date, field, submit, item } from './controls.js'

export const nav: Record<string, string> = localized(() => ({
  history: tr('All chats'),
  inbox: tr('From Hex'),
  brain: tr('Hex Brain'),
  missions: tr('Missions'),
  computer: tr('Computer'),
  tool: tr('Tools'),
  skill: tr('Skills'),
  memory: tr('Knowledge base'),
  evolve: tr('Evolution'),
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
  mcp: ['server', tr('MCP servers'), tr('Each MCP tool call needs your approval, even with full access.')],
}))

export function mcpServers(s: State) {
  return (s.mcpServers || []).filter(alias => /^[A-Za-z0-9_-]{1,64}$/.test(alias))
}

export function mcpSetupHint() {
  return tr('Check RATCHET_MCP_SERVERS for this tenant on the engine. Then enable MCP servers in Tools.')
}

export function unavailable(s: State, key: string) {
  return (key === 'mcp' && !mcpServers(s).length) || (key === 'plugin' && !s.plugin) ||
    (key === 'propose' && !s.config.canPropose)
}

function toolRow(s: State, key: string, readOnly: boolean) {
  const [ic, title, description] = tools[key]
  const disabled = unavailable(s, key)
  const enabled = s.config.tools.split(',').includes(key) && !(key === 'mcp' && disabled)
  const note = key === 'organize' ? description + ' · ' + s.project
    : key === 'mcp' && disabled ? tr('MCP is not configured for this workspace.') : description
  const toggle = `<input type="checkbox" class="switch" aria-label="${h(title)}" data-tool="${key}"
    ${enabled ? 'checked' : ''} ${disabled ? 'disabled' : ''}>`
  const row = item(ic, title + ' · ' + key, note, copyLink('#/tools/' + key) + toggle)
  if (key !== 'mcp') return row
  if (disabled) return row + `<p class="mcp-setup">${h(mcpSetupHint())}
    <a href="https://github.com/h1km4t1ll0/ratchet/blob/main/docs/MCP.md" target="_blank" rel="noopener noreferrer">${h(tr('MCP setup guide'))}</a>
  </p>`
  if (readOnly) return row
  const aliases = mcpServers(s).map(alias => button('insert', 'search', '/mcp ' + alias, 'mcp ' + alias))
  return row + `<section class="mcp-servers" ${enabled ? '' : 'hidden'}>
    <p>${tr('Choose a server to list its tools in chat.')}</p>${aliases.join('')}
  </section>`
}
export function rail(s: State, page: string, id: string, me: User) {
  const link = (k: string) => button('page', k === 'computer' ? 'monitor' : k, nav[k], k, k === page ? 'active' : '')
  const pages = ['settings', 'clock', 'tool', 'skill', 'memory', 'stats']
  const settings = `<details class="agent-nav" ${pages.includes(page) ? 'open' : ''}>
    <summary>${i('settings')}<span class="grow">${h(nav.settings)}</span>${i('down', 16)}</summary>
    <div>${button('page', 'model', tr('Model') + ' · ' + tr('Extensions'), 'settings', page === 'settings' ? 'active' : '')}
    ${pages.slice(1).map(link).join('')}</div></details>`
  const admin = me.role === 'admin'
  return `<div class="brand"><img src="/mark.svg" alt="">Ratchet<button class="icon mobile" data-act="menu" aria-label="${tr('Close')}">${i('close')}</button></div>
    <button class="new" data-act="new">${i('plus', 20)}${tr('New chat')}<kbd>⌘ K</kbd></button>
    ${button('page', 'search', tr('All chats'), 'history', page === 'history' ? 'active' : '')}
    ${me.inboxAvailable === true && me.role !== 'viewer' ?
      `<button class="inbox-link ${page === 'inbox' ? 'active' : ''}" data-act="page" data-id="inbox">
        <span class="hex" aria-hidden="true" data-pose="found"></span><span class="clip">${h(nav.inbox)}</span><b hidden></b>${i('shield', 15)}
      </button>${button('page', 'orbit', nav.brain, 'brain', page === 'brain' ? 'active' : '')}` : ''}
    <div class="navtitle">${tr('Recent chats')}</div>
    <div class="recent">${
      s.sessions
        .map((c) =>
          button('open', null, c.title || c.id, c.id, page === 'chat' && c.id === id ? 'active' : ''),
        )
        .join('') || `<div class="tip">${tr('Your conversations will appear here')}</div>`
    }</div>
    <div class="foot">
     ${admin ? `${button('page', 'route', nav.missions, 'missions', page === 'missions' ? 'active' : '')}
       ${link('computer')}${link('evolve')}${settings}` : link('stats')}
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
const form = (op: string, inside: string, label: string) => `<form class="card" id="${op}">${inside}${submit(label)}</form>`
export function page(s: State, key: string, readOnly = false) {
  const c = s.config
  const layout = (desc: string, body: string) =>
    `<div class="scroll"><div class="page"><h1>${nav[key]}</h1><p>${desc}</p>${body}</div></div>`
  switch (key) {
    case 'history':
      return layout(
        tr('Conversation history in this workspace.'),
        `<input id="filter" type="search" aria-label="${tr('Search chats')}" placeholder="${tr('Search by name')}">${missionSessions(s.sessions, s.task).map((x) => `<div class="item"><button class="grow" data-act="open" data-id="${h(x.id)}">${i('chat')}<span class="grow clip">${h(x.title || x.id)}</span></button>${ib('rename', 'edit', tr('Rename'), x.id)}${ib('deleteChat', 'trash', tr('Delete chat'), x.id)}</div>`).join('') || `<p>${tr('No chats yet.')}</p>`}`,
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
        <div class="card">${Object.keys(tools)
          .filter(key => key !== 'organize' || s.project)
          .map(key => toolRow(s, key, readOnly))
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
