import type { BackgroundTask, Message, State } from '../types.js'
import { taskReports } from '../chat/tasks.js'

const identifier = (id: unknown): id is string => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(id)
const ordinary = (row: Message) => row && typeof row === 'object' &&
  !row.local && row.job === undefined && row.decision === undefined
const recorded = (row: Message) => ordinary(row) && typeof row.content === 'string' && !!row.content.trim() &&
  Number.isSafeInteger(row.time) && row.time > 0 && row.time <= 8640000000000000

// Only tool traces can separate a phase header from its report.
function replyIndex(rows: Message[], start: number) {
  let index = start + 1
  while (ordinary(rows[index])) {
    const row = rows[index]
    if (row.taskRun !== undefined || row.taskReport !== undefined || 'taskAttempt' in row ||
        !['action', 'observation', 'count_receipt', 'export_receipt'].includes(row.role)) break
    index++
  }
  return index
}

// A bounded window may omit the goal. Conflicting headers or duplicate
// receipts make a jump ambiguous.
function receiptGoal(rows: Message[], start: number, index: number) {
  const { taskRun, phases } = rows[start]
  const { attempt, base } = rows[index]
  let goal = '', last = 0
  for (const [j, row] of rows.entries()) {
    if (!ordinary(row)) continue
    if (row.role === 'user' && row.taskRun === taskRun) {
      if (!phases || row.phases !== phases || !row.phase || !Number.isInteger(row.phase) ||
          row.phase < 1 || row.phase > phases || row.phase < last) return null
      if (row.phase === 1) {
        if (!recorded(row) || (goal && row.content !== goal)) return null
        goal = row.content
      }
      last = row.phase
      if (j !== start && 'taskAttempt' in row && row.taskAttempt === attempt) return null
    }
    if (j !== index && row.role === 'assistant' && row.taskReport === taskRun &&
        (row.attempt === attempt || (j > start && row.base === base))) return null
  }
  return goal
}

// The engine can append a reply just before it saves the checkpoint.
// A current run may expose only the phases the worker has confirmed.
export function deskReceipts(rows: Message[], task?: State['task'], requestedPhase?: number) {
  if (!Array.isArray(rows)) return []
  const recent = rows.slice(-256)
  const offset = rows.length - recent.length
  const emitted = new Set<string>()
  const seen = new Set<string>()
  const reports = []
  for (let i = recent.length - 1; i >= 0; i--) {
    const header = recent[i]
    if (!ordinary(header) || header.role !== 'user') continue
    const { taskRun: run, phase, phases } = header
    if (!identifier(run) || emitted.has(run) || !phase || !Number.isInteger(phase) || phase < 1 || phase > 12) continue
    if (requestedPhase !== undefined && phase !== requestedPhase) continue
    if (task?.runId === run && (phase > task.completed || phases !== task.phases)) continue
    // A retry supersedes any previous reply for this phase, even before
    // its answer arrives. An earlier phase may still have a usable report.
    const key = run + ':' + phase
    if (seen.has(key)) continue
    seen.add(key)
    if (!recorded(header) || header.taskReport !== undefined ||
        !phases || !Number.isInteger(phases) || phases < 2 || phases < phase || phases > 12 ||
        (phase > 1 && header.content !== `Phase ${phase} of ${phases}`)) continue

    const index = replyIndex(recent, i)
    const reply = recent[index]
    if (!recorded(reply) || reply.role !== 'assistant' || reply.taskRun !== undefined || 'taskAttempt' in reply ||
        reply.taskReport !== run || reply.base !== phase - 1 ||
        !identifier(reply.attempt) || reply.time < header.time ||
        ('taskAttempt' in header && header.taskAttempt !== reply.attempt)) continue

    const goal = receiptGoal(recent, i, index)
    if (goal === null || (goal && task?.runId === run && goal !== task.prompt)) continue
    reports.push({ run, goal, phase, phases, time: reply.time, attempt: reply.attempt, index: index + offset })
    emitted.add(run)
  }
  return reports
}

// Legacy replies have no receipt metadata. They are reachable only via
// the current task's own chat mapping, never via a historical search.
export function confirmedReport(task: BackgroundTask, rows: Message[], phase: number) {
  const match = [...taskReports(task, rows)].find(([, step]) => step === phase)
  if (!match) return false
  const [index] = match
  const reply = rows[index]
  const header = rows.findLast(row => row.role === 'user' && row.taskRun === task.runId && row.phase === phase)
  if (!header || !ordinary(header) || !ordinary(reply)) return false
  if (!('taskAttempt' in header) && !('taskReport' in reply) && !('base' in reply) && !('attempt' in reply))
    return reply.taskRun === undefined && (phase !== 1 || header.content === task.prompt)
  return deskReceipts(rows, task, phase).some(row => row.run === task.runId && row.index === index)
}
