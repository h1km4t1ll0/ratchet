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

// Only an adjacent, completed local answer can anchor a fixed review.
// A file is deliberately read afresh, so its earlier answer is not fixed.
export function reportOperand(messages: Message[], step: number) {
  const source = operand(messages, step)
  if (source?.sourceKind !== 'question') return source
  const answer = messages[step + 2]
  if (answer?.role !== 'assistant' || answer.job || answer.runId || answer.status ||
      typeof answer.content !== 'string' || !answer.content.trim()) return
  return { ...source, expected: answer.content }
}

// An old executable digest can match a fresh installation. Only a settled
// local run with its own installation marker can start a review for that tool.
export function installedRun(messages: Message[], step: number) {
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

// Clear only the operand of an inline numeric question. Packing questions
// have a fixed capacity before the item count, even when both numbers match.
// The draft must be submitted and classified again before anything can run.
export function numericDraft(messages: Message[], step: number) {
  const text = question(messages[step])
  const action = messages[step + 1]
  if (!text || text.includes(':') || text.trimStart().startsWith('/') || action?.role !== 'action') return
  const numbers = [...text.matchAll(/[0-9]+/g)]
  if (!numbers.length || numbers.length > 2 ||
      numbers.some(([n]) => n.length > 10 || Number(n) > 0xffffffff)) return
  try {
    const run = JSON.parse(action.content)
    if (typeof run?.path !== 'string' || (run.tool !== 'preview_tool' && run.tool !== 'run_tool')) return
    const input = numbers[numbers.length - 1]
    if (numbers.length === 2) {
      let packing = run.packing
      if (run.tool === 'preview_tool') {
        const card = messages[step + 3]
        if (card?.role !== 'plan') return
        const plan = JSON.parse(card.content)
        if (plan?.kind !== 'tool' || plan.local !== true || plan.title !== run.path) return
        packing = plan.packing
      }
      const capacity = Number(numbers[0][0])
      if (!capacity || packing?.capacity !== capacity || packing.items !== Number(input[0]) ||
          run.path !== 'packs_of_' + capacity) return
    } else if (run.packing || !/^(weeks|days|hours|minutes)_to_(days|hours|minutes|seconds)$/.test(run.path)) return
    return { prefix: text.slice(0, input.index), suffix: text.slice(input.index + input[0].length) }
  } catch {
    return
  }
}
