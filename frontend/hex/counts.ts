import type { Message, ToolPlan } from '../types.js'
import { locale, tr } from '../i18n.js'
import { icon } from '../art.js'
import { h, button } from '../controls.js'

export function countUnit(value: unknown) {
  switch (value) {
    case 'bytes': return tr('UTF-8 bytes')
    case 'scalars': return tr('Unicode code points')
    case 'words': return tr('Whitespace-separated words')
    case 'lines': return tr('Lines')
    case 'blank': return tr('Blank lines (including whitespace)')
    case 'nonblank': return tr('Lines with non-whitespace characters')
    default: return
  }
}

type Unit = NonNullable<ToolPlan['measurement']>
export const units: readonly Unit[] = ['lines', 'nonblank', 'blank', 'words', 'bytes', 'scalars']

export function countPath(path: string) {
  return path.trim() === path && new TextEncoder().encode(path).length <= 512
    && path.split('/').every(part => part && !part.startsWith('.') && !/[^\p{L}\p{N} _.-]/u.test(part))
}

export function countCommand(unit: string, path: string) {
  if (units.some(value => value === unit) && countPath(path)) return '/count ' + unit + ' ' + path
  return undefined
}

// Reopening an instruction is safe only when the editor can reproduce
// the whole command, including the original path and all spaces.
export function countSkill(text: string) {
  const match = /^\/count ([a-z]+) (.+)$/u.exec(text)
  if (!match) return
  const [, unit, path] = match
  if (!unit || !path || countCommand(unit, path) !== text) return
  return { unit, path }
}

// An observation alone can be arbitrary text read from a file. Require
// the engine event between that read and the matching numeric answer.
export function countRecord(messages: Message[], index: number) {
  const [action, observation, receipt, answer] = messages.slice(index, index + 4)
  if (messages[index - 1]?.role !== 'user' || action?.role !== 'action' || observation?.role !== 'observation'
    || receipt?.role !== 'count_receipt' || answer?.role !== 'assistant') return
  try {
    const read: unknown = JSON.parse(action.content)
    const result: unknown = JSON.parse(receipt.content)
    if (!read || typeof read !== 'object' || Object.keys(read).length !== 2 ||
      !('tool' in read) || read.tool !== 'read' || !('path' in read) || typeof read.path !== 'string') return
    if (!result || typeof result !== 'object' || Object.keys(result).length !== 4 ||
      !('path' in result) || result.path !== read.path || !('unit' in result) ||
      !('count' in result) || !('bytes' in result)) return
    const { path, unit, count, bytes } = result
    if (typeof path !== 'string' || typeof unit !== 'string') return
    const command = countCommand(unit, path)
    const prompt = messages[index - 1]?.content
    if (!command || (prompt?.startsWith('/') && prompt !== command)) return
    if (typeof count !== 'number' || typeof bytes !== 'number' ||
      !Number.isSafeInteger(count) || !Number.isSafeInteger(bytes) || bytes > 65536 || count < 0 || count > bytes ||
      (unit === 'bytes' && count !== bytes) || observation.content !== String(count) || answer.content !== String(count))
      return
    return { path, unit, bytes, count }
  } catch {
    return
  }
}

export function fileCount(messages: Message[], index: number, canRead: boolean) {
  const record = countRecord(messages, index)
  if (!record) return
  const { path, unit, bytes, count } = record
  const size = new Intl.NumberFormat(locale, { style: 'unit', unit: 'byte', unitDisplay: 'long' }).format(bytes)
  return `<div class="file-count">${icon('check', 17)}<div><strong>${tr('Count checked locally')}</strong>
    <span>${countUnit(unit)} · ${count}</span><small><bdi>${h(path)}</bdi> · ${h(size)}</small>
    ${canRead ? button('reuseCount', 'refresh', tr('Reuse query'), index, 'quiet') : ''}</div></div>`
}
