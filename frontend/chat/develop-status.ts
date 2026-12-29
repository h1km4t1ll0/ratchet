import type { DevelopmentInfo, Mission } from '../types.js'
import { tr } from '../i18n.js'
import { runId } from './develop-bookmark.js'
import { validWorkerUsage } from './mission.js'

export type Scope = Pick<Mission, 'base' | 'files' | 'goal' | 'run' | 'recheck' | 'focused' | 'task'>
const revision = (id?: string) => typeof id === 'string' && /^[a-f0-9]{40}$/.test(id)
const stages = ['starting', 'mission', 'applying', 'verifying', 'stopping', 'stopped', 'ready']
export const terminal = (m: Mission) => m.stage === 'ready' || m.stage === 'stopped'
export const phases = (m: Mission) => m.focused ? 1 : 4
export const callLimit = (m: Mission) => m.focused ? 4 : 16
const reviewed = (m: Mission) => m.task?.completed === phases(m) && m.task.reviewState === 'approved'

// Only numeric pairs cross the bridge during checks. Each position
// refers to a file already authorized for this exact mission.
export function changedFiles(m: Mission) {
  const rows = m.patchStats
  if (m.stage !== 'verifying' || !reviewed(m) || !Array.isArray(rows) || rows.length !== m.files.length ||
      rows.some(row => !Array.isArray(row) || row.length !== 2 ||
        row.some(n => !Number.isInteger(n) || n < 0 || n > 65536))) return []
  return rows.map(([added, removed], index) => ({ path: m.files[index], added, removed }))
    .filter(row => row.added || row.removed)
}

// The last agent phase can finish long before the host verifies its
// patch. Only a validated ready receipt confirms the full set of checks.
export function evidence(m: Mission, paused: boolean) {
  const { task, stage, checkStage, reason } = m
  const rejected = stage === 'stopped' && (reason === 'review' || task?.reviewState === 'rejected')
  if (!rejected && !reviewed(m)) return

  function check(step: 'proof' | 'tests') {
    if (rejected || paused) return 'unknown'
    if (stage === 'ready') return 'passed'
    if (stage === 'stopped') {
      if (reason === step) return 'failed'
      if (checkStage === step && (reason === 'cancelled' || reason === 'interrupted')) return 'stopped'
      return 'unknown'
    }
    if (stage === 'verifying' && checkStage === step) return 'working'
    if ((m.focused && stage === 'mission') || stage === 'applying' || (stage === 'verifying' && (checkStage === 'setup' ||
        (step === 'tests' && checkStage === 'proof')))) return 'pending'
    return 'unknown'
  }
  return { review: rejected ? 'rejected' : 'approved', proof: check('proof'), tests: check('tests') } as const
}

// Only the active proof of a reviewed change has a substep. This label
// describes the running command and never counts as a successful check.
export function proofLabel(m: Mission) {
  if (!m.proofStep || m.workerDelayed || evidence(m, false)?.proof !== 'working') return ''
  switch (m.proofStep) {
    case 'gate': return '1 / 3 · ' + tr('Checking gate contracts')
    case 'theorem': return '2 / 3 · ' + tr('Proving the engine')
    case 'verdict': return '3 / 3 · ' + tr('Checking the executable')
    default: return ''
  }
}

// Approval can precede publication of the single report. A correction
// reopens implementation while the independent reviewer waits for it.
export function focusedSteps(m: Mission, paused: boolean) {
  const { task, stage } = m
  const receipt = evidence(m, paused)
  const state = task?.reviewState
  const uncertain = paused || stage === 'stopping' || stage === 'stopped'
  const upcoming = !uncertain && (stage === 'starting' || stage === 'mission') ? 'pending' : 'unknown'
  const waiting = m.recheck ? 'unknown' : upcoming
  const active = paused ? 'unknown' : stage === 'stopped' ? 'stopped' : stage === 'mission' ? 'working' : waiting
  const agentSteps = () => {
    if (receipt?.review === 'rejected') {
      // Local source checks can reject both attempts without a reviewer call.
      // With a mixed receipt we don't know which attempt failed locally.
      const reviews = task?.workerCalls?.[4]
      if (reviews === 0) return { implement: 'failed', review: 'unknown' } as const
      if (reviews === 2) return { implement: 'saved', review: 'rejected' } as const
      return { implement: 'unknown', review: 'unknown' } as const
    }
    if (state === 'approved') return { implement: 'saved', review: 'approved' } as const
    if (state === 'checking' && task?.workerCalls?.[3]) {
      return { implement: 'saved', review: task.workerCalls[4] ? active : waiting } as const
    }
    const drafting = state === 'requested' || state === 'repairing'
    return { implement: drafting ? active : waiting, review: waiting } as const
  }
  return { ...agentSteps(), proof: receipt?.proof ?? upcoming, tests: receipt?.tests ?? upcoming } as const
}

function filesValid(files: string[]) {
  return Array.isArray(files) && files.length > 0 && files.length <= 8 && new Set(files).size === files.length &&
    files.every(path => typeof path === 'string' && /^src\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.rt$/.test(path))
}

// A focused phase uses only the last two worker slots. Its single usage
// row combines implementation and independent review, including repairs.
function focusedTask(t: NonNullable<Mission['task']>) {
  const { workerCalls: workers, callsUsed, meteredCalls, reportedTokens, phaseUsage } = t
  if (t.phases !== 1 || t.callLimit !== 4 || t.partner !== undefined || t.staged !== undefined ||
      !Array.isArray(workers) || workers.length !== 5 ||
      workers.some((n, i) => !Number.isInteger(n) || n < 0 || n > (i < 3 ? 0 : 2)) ||
      callsUsed !== workers[3] + workers[4] || workers[4] > workers[3] ||
      (t.completed === 1 && t.reviewState !== 'approved') ||
      (t.reviewState === 'approved' && !workers[4])) return false
  if (meteredCalls !== undefined || reportedTokens !== undefined) {
    if (meteredCalls == null || !Number.isInteger(meteredCalls) || meteredCalls < 0 || meteredCalls > callsUsed ||
        reportedTokens == null || !Number.isSafeInteger(reportedTokens) || reportedTokens < 0 ||
        reportedTokens > meteredCalls * 0xffffffff) return false
  }
  if (phaseUsage === undefined) return true
  const row = phaseUsage?.[0]
  return meteredCalls !== undefined && Array.isArray(phaseUsage) && phaseUsage.length === 1 &&
    !!row && Object.keys(row).length === 3 &&
    row.callsUsed === callsUsed && row.meteredCalls === meteredCalls && row.reportedTokens === reportedTokens
}

// Worker counters are cumulative. A later receipt can meter an in-flight
// call, but cannot move previous usage to another role or add calls on retry.
function usageContinues(m: Mission, previous: Scope) {
  const prior = previous.task?.workerUsage
  const rows = m.task?.workerUsage
  if (rows === undefined) return !prior || (m.recheck === true && m.stage === 'starting' && !m.task)
  if (!m.task || !validWorkerUsage(m.task, m.focused)) return false
  return !prior || rows.every((row, i) => {
    const calls = row.callsUsed - prior[i].callsUsed
    const measured = row.meteredCalls - prior[i].meteredCalls
    const tokens = row.reportedTokens - prior[i].reportedTokens
    if (m.recheck) return calls === 0 && measured === 0 && tokens === 0
    return calls >= 0 && measured >= 0 && tokens >= 0 && tokens <= measured * 0xffffffff
  })
}

// A progress sample is display data. Only a completed review on the pinned
// sources with its own draft commit can be presented as a verified result.
export function matches(m: Mission, scope: Scope, fromInfo = false) {
  if (!m || !runId(m.run) || m.run !== scope.run || !revision(m.base) || m.base !== scope.base ||
      (m.focused !== undefined && m.focused !== true) || m.focused !== scope.focused ||
      (m.recheck !== undefined && typeof m.recheck !== 'boolean') || (m.recheck === true) !== (scope.recheck === true) ||
      !filesValid(m.files) || m.files.length !== scope.files.length || m.files.some(path => !scope.files.includes(path)) ||
      typeof m.goal !== 'string' || !m.goal.trim() || m.goal !== scope.goal || !stages.includes(m.stage)) return false
  const t = m.task
  if (!usageContinues(m, scope)) return false
  if (m.focused && (m.files.length !== 1 || (t !== undefined && (!t || !focusedTask(t))) ||
      (m.canRecheck === true && !reviewed(m)))) return false
  // Only an explicit lookup can recover reviewed work. A restored ID
  // never authorizes a live status, stop or retry response.
  if (m.verificationInterrupted !== undefined && !savedInterruption(m)) return false
  if (m.proofMemory !== undefined && (m.proofMemory !== true || m.stage !== 'stopped' ||
      m.reason !== 'proof' || m.checkStage !== 'proof' || !reviewed(m))) return false
  if (m.restored !== undefined || m.restoredFrom !== undefined) {
    if (!fromInfo || m.restored !== true || !m.restoredFrom || !runId(m.restoredFrom) || m.restoredFrom === m.run ||
        !reviewed(m)) return false
    if (m.stage === 'ready') {
      if (m.reason !== undefined || m.log !== undefined || (m.canRecheck !== undefined && m.canRecheck !== false)) return false
    } else if (!canRecheck(m) || m.branch !== undefined || m.revision !== undefined || m.diff !== undefined ||
        m.pr !== undefined) return false
  }
  if (t && (!Number.isInteger(t.completed) || t.completed < 0 || t.completed > phases(m) ||
      (t.phases !== undefined && t.phases !== phases(m)) || (t.callLimit != null && t.callLimit !== callLimit(m)) ||
      (t.callsUsed != null && (!Number.isInteger(t.callsUsed) || t.callsUsed < t.completed || t.callsUsed > callLimit(m))))) return false
  return m.stage !== 'ready' || (reviewed(m) && revision(m.revision) &&
    m.revision !== m.base && typeof m.branch === 'string' && /^hex\/[A-Za-z0-9_-]+$/.test(m.branch) &&
    (m.diff === undefined || typeof m.diff === 'string'))
}

function savedInterruption(m: Mission) {
  return m.verificationInterrupted === true && m.restored === true && m.stage === 'stopped' &&
    m.reason === 'interrupted' && m.canRecheck === true && m.log === undefined &&
    (m.checkStage === 'setup' || m.checkStage === 'proof' || m.checkStage === 'tests')
}

export function canRecheck(m: Mission) {
  return m.stage === 'stopped' && m.canRecheck === true &&
    (m.reason === 'setup' || m.reason === 'proof' || m.reason === 'tests' || savedInterruption(m))
}

// A retry gets a fresh host ID, never a new goal or wider source scope.
export function follows(m: Mission | null, previous: Scope): m is Mission {
  return !!m && m.run !== previous.run && matches(m, { ...previous, run: m.run, recheck: true })
}

// A running mission can keep its own pinned revision while the checkout
// advances. Recovery on a different connection also requires the same HEAD.
export function validInfo(info: DevelopmentInfo) {
  if (!info || !revision(info.base) || !runId(info.token) || !filesValid(info.files) ||
      typeof info.busy !== 'boolean') return false
  const sizes = info.focusBytes
  if (sizes !== undefined && (!sizes || typeof sizes !== 'object' || Array.isArray(sizes) ||
      Object.entries(sizes).some(([path, n]) => !info.files.includes(path) ||
        !Number.isInteger(n) || n < 1 || n > 4096))) return false
  const m = info.current
  return m === null || (!!m && matches(m, m, true) && m.files.every(path => info.files.includes(path)) &&
    (!m.restored || (!info.busy && m.base === info.base)))
}

export function advances(next: Mission, previous: Mission) {
  return matches(next, previous) && stages.indexOf(next.stage) >= stages.indexOf(previous.stage)
}

export function reconnect(info: DevelopmentInfo, previous: Mission): Mission | undefined {
  if (!validInfo(info) || !info.current) return
  const next = info.current
  if (!next.restored) return advances(next, previous) ? next : undefined
  // Only a freshly validated terminal result can cross a change of ID.
  // Never transfer a Stop or retry to an unrelated job with the same goal.
  if (next.restoredFrom !== previous.run || !terminal(next) ||
      !next.files.every((path, i) => previous.files[i] === path) ||
      !matches(next, { ...previous, run: next.run }, true)) return
  return next
}
