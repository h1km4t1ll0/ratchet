import type { Message } from '../types.js'

function question(row?: Message) {
  return row?.role === 'user' && row.local === true ? row.content : undefined
}

// A local file calculation has two distinct successful steps. Ordinary
// agent reads and arbitrary assistant text must never select a saved tool.
export function operand(messages: Message[], step: number) {
  const direct = question(messages[step - 1])
  if (direct) return { sourceKind: 'question' as const, input: direct }
  const user = question(messages[step - 3])
  const read = messages[step - 2]
  const seen = messages[step - 1]
  if (!user || read?.role !== 'action' || seen?.role !== 'observation' ||
      !/^[0-9]{1,10}$/.test(seen.content) || Number(seen.content) > 4294967295) return
  try {
    const action = JSON.parse(read.content)
    if (action?.tool !== 'read' || action.quantity !== true || typeof action.path !== 'string' ||
        !action.path || !user.includes(action.path)) return
    return { sourceKind: 'file' as const, input: action.path }
  } catch {
    return
  }
}

// An old executable digest can match a fresh installation. Only a settled
// local run with its own installation marker can request a removal review.
export function removableRun(messages: Message[], step: number) {
  const row = messages[step]
  const seen = messages[step + 1]
  if (!operand(messages, step) || row?.role !== 'action' || seen?.role !== 'observation' ||
      !/^(?:0|[1-9]\d{0,15}|true|false)$/.test(seen.content)) return
  try {
    const data: unknown = JSON.parse(row.content)
    if (!data || typeof data !== 'object') return
    const { tool, path, proof, receipt } = data as Record<string, unknown>
    if (tool !== 'run_tool' || typeof path !== 'string' || !/^[a-zA-Z0-9_-]{1,32}$/.test(path) ||
        typeof proof !== 'string' || !/^[0-9a-f]{64}$/.test(proof) ||
        typeof receipt !== 'string' || !/^[0-9a-f]{64}$/.test(receipt)) return
    return { id: path, proof, receipt }
  } catch {
    return
  }
}
