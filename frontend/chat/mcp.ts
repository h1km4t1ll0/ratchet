import type { Message, State } from '../types.js'
import { button, h, ib, submit } from '../controls.js'
import { icon } from '../art.js'
import { tr } from '../i18n.js'

// A chat can keep its textarea while its intent or tool permissions change.
export function dismissMcpMatches() {
  document.querySelector('#compose .tools:has([data-act=completeMcp])')?.replaceChildren()
}

interface Tool {
  name: string
  description: string
  inputSchema: { type: 'object'; required?: string[]; properties?: Record<string, { type?: string; enum?: unknown }> }
}

interface Argument {
  name: string
  type: 'string' | 'boolean' | 'number' | 'integer'
  required: boolean
  choices?: readonly string[]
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

export function parseCatalog(text: string): Tool[] | undefined {
  try {
    // Historical replies and the live catalog preview share the wire limits.
    const utf8 = new TextEncoder()
    if (text.length > 65536 || utf8.encode(text).length > 65536) return
    const data = JSON.parse(text)
    if (!Array.isArray(data) || data.length > 128) return
    const names = new Set()
    for (const entry of data) {
      if (typeof entry?.name !== 'string' || !/^[A-Za-z0-9_.-]{1,128}$/.test(entry.name) ||
          names.has(entry.name) || typeof entry.description !== 'string' || utf8.encode(entry.description).length > 4096 ||
          entry.inputSchema?.type !== 'object') return
      names.add(entry.name)
      const { properties, required } = entry.inputSchema
      if (properties !== undefined && (!properties || typeof properties !== 'object' || Array.isArray(properties))) return
      if (required !== undefined && (!Array.isArray(required) || required.some(item => typeof item !== 'string'))) return
    }
    return data
  } catch { return }
}

function fits(text: string) {
  return text.length <= 16000 && new TextEncoder().encode(text).length <= 16384
}

// Build only empty slots. Never copy defaults, examples, remote commands
// or text already present in the composer into an external request.
function template(alias: string, entry: Tool) {
  const { required = [], properties } = entry.inputSchema
  const fields = required.map(name => [name, properties?.[name]?.type === 'string' ? '' : null])
  const text = '/mcp ' + alias + '/' + entry.name + ' ' + JSON.stringify(Object.fromEntries(fields))
  if (!fits(text)) return
  const first = text.match(/:(null|"")/)
  const at = first?.index === undefined ? text.length - 1 : first.index + (first[1] === 'null' ? 1 : 2)
  return { text, at, length: first?.[1] === 'null' ? 4 : 0 }
}

// Option labels collapse whitespace. Reject ambiguous labels but keep each
// accepted value exactly as advertised, including its Unicode spelling.
function stringChoices(values: unknown): values is string[] {
  if (!Array.isArray(values) || !values.length || values.length > 32) return false
  const labels = new Set<string>()
  for (const value of values) {
    if (typeof value !== 'string' || !value || value.length > 128 ||
        /^ | $|  |[^\S ]/.test(value) || /[\p{C}\p{Default_Ignorable_Code_Point}\u2800]/u.test(value)) return false
    labels.add(value.normalize('NFC'))
  }
  return labels.size === values.length
}

// Keep the raw command available for tools that need nested or alternative
// shapes. Field labels are untrusted text, never DOM names or selectors.
function simpleFields(schema: Tool['inputSchema']) {
  const { properties, required = [] } = schema
  const complex = (spec: object) => ['$ref', 'allOf', 'anyOf', 'oneOf', 'const'].some(k => Object.hasOwn(spec, k))
  if (!properties || Array.isArray(properties) || complex(schema) || Object.hasOwn(schema, 'enum') ||
      required.some(name => !Object.hasOwn(properties, name))) return
  const entries = Object.entries(properties)
  if (!entries.length || entries.length > 16) return
  const fields: Argument[] = []
  for (const [name, spec] of entries) {
    if (!name.trim() || name.length > 128 || /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(name) ||
        !spec || typeof spec !== 'object' || complex(spec)) return
    const type = spec.type
    if (type !== 'string' && type !== 'boolean' && type !== 'integer' && type !== 'number') return
    const field: Argument = { name, type, required: required.includes(name) }
    if (Object.hasOwn(spec, 'enum')) {
      if (type !== 'string' || !stringChoices(spec.enum)) return
      field.choices = spec.enum
    }
    fields.push(field)
  }
  return fields
}

// Serializing a JS Number would silently round identifiers above 2^53.
// Only JSON numeric tokens and literal booleans may be inserted unquoted.
export function fieldCommand(path: string, fields: Argument[], data: FormData) {
  const pairs: string[] = []
  let extra = 0
  for (const [index, field] of fields.entries()) {
    const raw = data.get('field' + index)
    if (raw === '' || raw === null) {
      if (field.required) return { error: tr('Required'), index }
      continue
    }
    if (typeof raw !== 'string') return { error: tr('Refresh'), index }
    let value = raw
    if (field.type === 'string') {
      if (field.choices && !field.choices.includes(raw)) return { error: tr('Choose'), index }
      value = JSON.stringify(raw)
      // The engine spells backspace and form feed as six-byte escapes.
      extra += 4 * (raw.match(/[\b\f]/g)?.length ?? 0)
    } else if (field.type === 'boolean') {
      if (raw !== 'true' && raw !== 'false') return { error: tr('Choose'), index }
    } else if (field.type === 'integer') {
      if (!/^-?(0|[1-9]\d*)$/.test(raw)) return { error: tr('Enter a whole number.'), index }
    } else if (!/^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?$/.test(raw)) {
      return { error: tr('Enter a valid JSON number.'), index }
    }
    pairs.push(JSON.stringify(field.name) + ':' + value)
  }
  const args = '{' + pairs.join(',') + '}'
  const text = '/mcp ' + path + ' ' + args
  if (!fits(text) || (extra && new TextEncoder().encode(args).length + extra > 16384))
    return { error: tr('The draft is too large. Shorten the field values.') }
  return { text }
}

function fieldControl(field: Argument, index: number) {
  const attrs = 'name="field' + index + '" aria-required="' + field.required + '" autocomplete="off"'
  const option = (value: string, label = value) => '<option value="' + h(value) + '">' + h(label) + '</option>'
  const options = field.type === 'boolean' ? option('true', tr('Yes')) + option('false', tr('No'))
    : field.choices?.map(value => option(value)).join('')
  // A bridge can offer the literal word "Choose" in the current locale.
  let placeholder = tr('Choose').normalize('NFC')
  while (field.choices?.some(label => label.normalize('NFC') === placeholder)) placeholder = '— ' + placeholder
  const input = options ? '<select ' + attrs + '>' + option('', placeholder) + options + '</select>'
    : field.type === 'string' ? '<textarea rows="2" ' + attrs + '></textarea>'
    : '<input type="text" spellcheck="false" ' + attrs + '>'
  return '<label><bdi>' + h(field.name) + '</bdi> <small>' + field.type + ' · ' +
    h(field.required ? tr('Required') : tr('Optional')) + '</small>' + input + '</label>'
}

export function fieldsForm(path: string, fields: Argument[]) {
  return '<form id="mcpFields"><code>' + h(path) + '</code><p>' +
    h(tr('Only filled fields go into the draft. Review it in chat before sending.')) + '</p>' +
    fields.map(fieldControl).join('') + '<div class="hex-error" role="alert"></div><div class="hex-bottom">' +
    button('close', null, tr('Cancel'), '', 'quiet') + submit(tr('Insert draft')) + '</div></form>'
}

function catalogCount(visible: number, total: number) {
  return (visible ? tr('Tools') : tr('No matches')) + ' · ' + visible + ' / ' + total
}

function catalogFilter(total: number) {
  const label = h(tr('Search tools by name or description'))
  return '<div class="mcp-filter"><input type="search" autocomplete="off" spellcheck="false" maxlength="256" ' +
    'placeholder="' + h(tr('Search tools')) + '" aria-label="' + label + '" title="' + label + '">' +
    '<small role="status">' + h(catalogCount(total, total)) + '</small></div>'
}

// Keep the query in its own rendered reply. No chat state, schema values
// or draft controls participate in matching.
globalThis.document?.addEventListener('input', ({ target }) => {
  if (!(target instanceof HTMLInputElement) || !target.matches('.mcp-filter > input')) return
  const catalog = target.closest('.mcp-catalog')
  const status = catalog?.querySelector('.mcp-filter [role=status]')
  if (!catalog || !status) return
  const terms = target.value.normalize('NFKC').toLowerCase().trim().split(/\s+/)
  const results = catalog.querySelector<HTMLElement>('.mcp-results')
  if (!results) return
  const tools = results.querySelectorAll<HTMLElement>('.mcp-tool')
  let visible = 0
  for (const tool of tools) {
    const name = tool.querySelector(':scope > code')?.textContent ?? ''
    const description = tool.querySelector(':scope > p')?.textContent ?? ''
    const text = (name + ' ' + description).normalize('NFKC').toLowerCase()
    tool.hidden = !terms.every(term => text.includes(term))
    if (!tool.hidden) visible++
  }
  status.textContent = catalogCount(visible, tools.length)
  results.scrollTop = 0
})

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
    const guided = allowed && simpleFields(entry.inputSchema)
    const fill = guided
      ? button('mcpFields', 'edit', tr('Fill in fields'), id, 'secondary', tr('Fill in fields') + ' · ' + entry.name) : ''
    const raw = allowed && template(path, entry)
      ? button('mcpDraft', guided ? null : 'edit', tr('Draft call'), id, guided ? 'quiet' : 'secondary',
        tr('Draft call') + ' · ' + entry.name) : ''
    const prepare = fill || raw ? '<div class="mcp-actions">' + fill + raw + '</div>' : ''
    return '<section class="mcp-tool"><code>' + h(entry.name) + '</code> ' +
      (entry.description ? '<p>' + h(entry.description) + '</p>' : '') +
      '<details><summary>' + tr('Input schema') + '</summary><pre>' +
      h(JSON.stringify(entry.inputSchema, null, 2)) + '</pre></details>' + prepare + '</section>'
  })
  const note = entries.length ? tr('Review the arguments before sending. Each call needs approval.')
    : tr('No allowed tools on this server.')
  const results = entries.length < 2 ? tools.join('') : catalogFilter(entries.length) +
    '<div class="mcp-results">' + tools.join('') + '</div>'
  return '<div class="msg mcp-catalog" data-chat="' + h(session) + '">' + header + '<small>' +
    note + '</small>' + results + '</div>'
}

function catalogTool(rows: Message[], state: State, key: string) {
  const [offset, time, path] = key.split(':')
  const index = Number(offset)
  const record = direct(rows, index)
  if (!record || record.input || !path || String(rows[index].time) !== time) return
  const [alias, name] = path.split('/')
  if (alias !== record.path || !state.mcpServers?.includes(alias)) return
  const tool = parseCatalog(record.text)?.find(entry => entry.name === name)
  if (!tool || path !== alias + '/' + tool.name) return
  return { alias, path, tool, source: record.text }
}

export function mcpDraft(rows: Message[], state: State, key: string) {
  const entry = catalogTool(rows, state, key)
  return entry && template(entry.alias, entry.tool)
}

export function mcpFields(rows: Message[], state: State, key: string) {
  const entry = catalogTool(rows, state, key)
  if (!entry) return
  const fields = simpleFields(entry.tool.inputSchema)
  return fields && { path: entry.path, fields, source: entry.source }
}
