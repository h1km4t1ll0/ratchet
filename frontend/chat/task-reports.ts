import type { BackgroundTask, Message } from '../types.js'
import { taskActive } from './task-state.js'

// During a status refresh the old thread may still contain an interrupted
// attempt. Keep the previous report limit until the new messages arrive.
export const pendingReports = new WeakMap<BackgroundTask, number>()

const ordinary = (row: Message) => row && typeof row === 'object' && !row.local &&
  row.job === undefined && row.decision === undefined
const receipt = (row: Message) => 'taskReport' in row || 'attempt' in row || 'base' in row
const trace = (row: Message) => ['action', 'observation', 'count_receipt', 'export_receipt'].includes(row.role)

// Older threads have no receipt fields. Once either side supplies one,
// require the complete worker receipt. Parallel reports can omit taskAttempt.
function matches(task: BackgroundTask, header: Message, reply: Message, phase: number) {
  if (typeof reply.content !== 'string' || !reply.content.trim()) return false
  if (!('taskAttempt' in header) && !receipt(reply)) return true
  const title = phase === 1 ? task.prompt : `Phase ${phase} of ${task.phases}`
  return header.content === title && reply.taskReport === header.taskRun && reply.base === phase - 1 &&
    typeof reply.attempt === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(reply.attempt) &&
    (!('taskAttempt' in header) || header.taskAttempt === reply.attempt)
}

// A second reply in the same turn has no independent header. A repeated
// receipt remains ambiguous even when it appears after another turn.
function unique(rows: Message[], start: number, index: number, phase: number) {
  const { taskRun } = rows[start]
  const { attempt } = rows[index]
  let sameTurn = true
  for (const [i, row] of rows.entries()) {
    if (i > index && sameTurn) {
      if (ordinary(row) && row.role === 'assistant') return false
      sameTurn = ordinary(row) && trace(row)
    }
    if (!ordinary(row) || i === start || i === index) continue
    if (attempt && 'taskAttempt' in row && row.taskAttempt === attempt && row.taskRun === taskRun) return false
    if (row.role === 'assistant' && row.taskReport === taskRun &&
        ((attempt && row.attempt === attempt) || (i > start && row.base === phase - 1))) return false
  }
  return true
}

// The transcript can start mid-run. A retry can repeat a phase, but
// published headers never move backwards or change the total.
function lastHeader(task: BackgroundTask, messages: Message[], phase: number) {
  let index = -1, previous = 0
  for (const [i, row] of messages.entries()) {
    if (row?.role !== 'user' || row.taskRun !== task.runId) continue
    if (row.phases !== task.phases || !row.phase || !Number.isInteger(row.phase) ||
        row.phase < previous || row.phase > task.phases) return -1
    previous = row.phase
    if (row.phase === phase) index = i
  }
  return index
}

// Only the latest attempt can represent a checkpoint, even if an earlier
// attempt also wrote an answer. Tool traces can precede that reply.
export function reportIndex(task: BackgroundTask, messages: Message[], phase: number) {
  const limit = pendingReports.get(task) ?? task.completed
  if (!Number.isInteger(phase) || phase < 1 || phase > limit || phase > task.phases || phase > 12) return -1
  const last = lastHeader(task, messages, phase)
  const header = messages[last]
  if (!ordinary(header) || receipt(header)) return -1
  for (let n = last + 1; n < messages.length; n++) {
    const row = messages[n]
    if (!ordinary(row) || 'taskRun' in row || 'taskAttempt' in row) break
    if (row.role === 'assistant')
      return matches(task, header, row, phase) && unique(messages, last, n, phase) ? n : -1
    if (!trace(row) || receipt(row)) break
  }
  return -1
}

export function taskReports(task: BackgroundTask, messages: Message[]) {
  const reports = new Map<number, number>()
  for (let phase = 1; phase <= Math.min(task.completed, 12); phase++) {
    const index = reportIndex(task, messages, phase)
    if (index >= 0) reports.set(index, phase)
  }
  return reports
}

export function taskResultLoaded(task: BackgroundTask, messages: Message[]) {
  // An interruption can advance the checkpoint before its saved reply arrives.
  if (taskActive(task) || pendingReports.has(task)) return false
  return task.status !== 'completed' || reportIndex(task, messages, task.completed) >= 0
}

export function taskMessagesBehind(task: BackgroundTask, messages: Message[]) {
  if (!task.completed || reportIndex(task, messages, task.completed) >= 0) return false
  // The messages API returns only the latest 256 records. An older run
  // that has scrolled out of that window will not reappear on a retry.
  return messages.length < 256 || messages.some(m => m?.taskRun === task.runId && m.phase && m.phase <= task.completed)
}
