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
