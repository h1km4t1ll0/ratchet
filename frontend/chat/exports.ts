import { comparisonList } from '../filters.js'
import type { Message } from '../types.js'
import { tr, locale } from '../i18n.js'
import { icon as i } from '../art.js'
import { h, button, ib } from '../controls.js'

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
  if (!path || !column || (tool !== 'sum_csv' && tool !== 'select_csv')) return
  return { tool, path, column, filter }
}

// Historical actions are untrusted JSON. A valid readback cannot restore
// a missing source field or make a multiline query safe to reuse.
function queryPart(value: unknown): value is string {
  return typeof value === 'string' && !/[\u0000\r\n\u2028\u2029]/.test(value)
}

export function csvAction(message?: Message): CsvQuery | undefined {
  if (message?.role !== 'action') return
  try {
    const query: unknown = JSON.parse(message.content)
    if (!query || typeof query !== 'object' || !('tool' in query) ||
        !('path' in query) || !('column' in query) || !('filter' in query)) return
    const { tool, path, column, filter } = query
    if (tool !== 'sum_csv' && tool !== 'select_csv') return
    if (!queryPart(path) || !path.trim() || !queryPart(column) || !column.trim() || !queryPart(filter)) return
    return { tool, path, column, filter }
  } catch {
    // Older traces may have plain text instead of structured arguments.
    return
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
    if (bytes > 8192 || receipt.content !== `saved ${bytes} bytes to ${root}/${saved.path}`) return
    return saved.path as string
  } catch {
    // Older traces may not carry structured call records.
    return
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
  if (!parsed || parsed.path !== query.path || parsed.column !== query.column || parsed.filter !== query.filter) return
  return command
}

export function exportCard(messages: Message[], index: number, tenant: string, canReuse: boolean, canSave: boolean) {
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
