import type { Message, State } from '../types.js'
import { button, h, ib } from '../controls.js'
import { icon } from '../art.js'
import { tr } from '../i18n.js'

interface Tool {
  name: string
  description: string
  inputSchema: { type: 'object'; required?: string[]; properties?: Record<string, { type?: string }> }
}

// Never turn model-authored JSON into controls. Bind the reply to its
// local slash command, matching action and exact recorded observation.
function direct(rows: Message[], index: number) {
  const request = rows[index - 3], action = rows[index - 2], observed = rows[index - 1], reply = rows[index]
  if (request?.role !== 'user' || request.local !== true || action?.role !== 'action' ||
      observed?.role !== 'observation' || reply?.role !== 'assistant' || observed.content !== reply.content) return
  try {
    const { tool, path, input } = JSON.parse(action.content)
    if (tool !== 'mcp' || typeof path !== 'string' || typeof input !== 'string') return
    const command = request.content.trim().match(/^\/mcp +(\S+)(?: +([\s\S]*))?$/)
    if (command?.[1] !== path || (command[2] ?? '') !== input.trim()) return
    return { path, input, text: reply.content }
  } catch { return }
}

function parseCatalog(text: string): Tool[] | undefined {
  try {
    const data = JSON.parse(text)
    if (!Array.isArray(data) || data.length > 128) return
    const names = new Set()
    for (const entry of data) {
      if (typeof entry?.name !== 'string' || !/^[A-Za-z0-9_.-]{1,128}$/.test(entry.name) ||
          names.has(entry.name) || typeof entry.description !== 'string' || entry.inputSchema?.type !== 'object') return
      names.add(entry.name)
      const required = entry.inputSchema.required
      if (required !== undefined && (!Array.isArray(required) || required.some(item => typeof item !== 'string'))) return
    }
    return data
  } catch { return }
}

// Build only empty slots. Never copy defaults, examples, remote commands
// or text already present in the composer into an external request.
function template(alias: string, entry: Tool) {
  const { required = [], properties } = entry.inputSchema
  const fields = required.map(name => [name, properties?.[name]?.type === 'string' ? '' : null])
  const text = '/mcp ' + alias + '/' + entry.name + ' ' + JSON.stringify(Object.fromEntries(fields))
  if (text.length > 16000 || new TextEncoder().encode(text).length > 16384) return
  const first = text.match(/:(null|"")/)
  const at = first?.index === undefined ? text.length - 1 : first.index + (first[1] === 'null' ? 1 : 2)
  return { text, at, length: first?.[1] === 'null' ? 4 : 0 }
}

export function mcpReply(rows: Message[], index: number, session: string, enabled: boolean, state: State) {
  const result = direct(rows, index)
  if (!result) return
  const { path, input, text } = result
  const entries = !input && /^[A-Za-z0-9_-]{1,64}$/.test(path) ? parseCatalog(text) : undefined
  const header = '<div class="author">' + icon('server', 17) + '<strong>MCP · ' + h(path) +
    '</strong><div class="grow"></div>' + ib('copy', 'copy', tr('Copy'), index) + '</div>'
  if (!entries) return '<div class="msg mcp-result">' + header + '<div class="pre">' + h(text) + '</div></div>'
  const allowed = enabled && state.config.tools.split(',').includes('mcp') && state.mcpServers?.includes(path)
  const tools = entries.map(entry => {
    const id = index + ':' + rows[index].time + ':' + path + '/' + entry.name
    const prepare = allowed && template(path, entry)
      ? button('mcpDraft', 'edit', tr('Draft call'), id, 'secondary', tr('Draft call') + ' · ' + entry.name) : ''
    return '<section class="mcp-tool"><code>' + h(entry.name) + '</code> ' +
      (entry.description ? '<p>' + h(entry.description) + '</p>' : '') +
      '<details><summary>' + tr('Input schema') + '</summary><pre>' +
      h(JSON.stringify(entry.inputSchema, null, 2)) + '</pre></details>' + prepare + '</section>'
  })
  const note = entries.length ? tr('Review the arguments before sending. Each call needs approval.')
    : tr('No allowed tools on this server.')
  return '<div class="msg mcp-catalog" data-chat="' + h(session) + '">' + header + '<small>' +
    note + '</small>' + tools.join('') + '</div>'
}

export function mcpDraft(rows: Message[], state: State, key: string) {
  const [offset, time, path] = key.split(':')
  const index = Number(offset)
  const record = direct(rows, index)
  if (!record || record.input || !path || String(rows[index].time) !== time) return
  const [alias, name] = path.split('/')
  if (alias !== record.path || !state.mcpServers?.includes(alias)) return
  const tool = parseCatalog(record.text)?.find(entry => entry.name === name)
  return tool ? template(alias, tool) : undefined
}
