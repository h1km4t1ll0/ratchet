import type { DevelopmentInfo, Mission } from '../types.js'
import { runId } from './develop-bookmark.js'

export type Scope = Pick<Mission, 'base' | 'files' | 'goal' | 'run' | 'recheck'>
const revision = (id?: string) => typeof id === 'string' && /^[a-f0-9]{40}$/.test(id)
const stages = ['starting', 'mission', 'applying', 'verifying', 'stopping', 'stopped', 'ready']
export const terminal = (m: Mission) => m.stage === 'ready' || m.stage === 'stopped'

// The last agent phase can finish long before the host verifies its
// patch. Only a validated ready receipt confirms the full set of checks.
export function evidence(m: Mission, paused: boolean) {
  const { task, stage, checkStage, reason } = m
  const rejected = stage === 'stopped' && (reason === 'review' || task?.reviewState === 'rejected')
  if (!rejected && (task?.completed !== 4 || task.reviewState !== 'approved')) return

  function check(step: 'proof' | 'tests') {
    if (rejected || paused) return 'unknown'
    if (stage === 'ready') return 'passed'
    if (stage === 'stopped') {
      if (reason === step) return 'failed'
      if (checkStage === step && (reason === 'cancelled' || reason === 'interrupted')) return 'stopped'
      return 'unknown'
    }
    if (stage === 'verifying' && checkStage === step) return 'working'
    if (stage === 'applying' || (stage === 'verifying' && (checkStage === 'setup' ||
        (step === 'tests' && checkStage === 'proof')))) return 'pending'
    return 'unknown'
  }
  return { review: rejected ? 'rejected' : 'approved', proof: check('proof'), tests: check('tests') } as const
}

function filesValid(files: string[]) {
  return Array.isArray(files) && files.length > 0 && files.length <= 8 && new Set(files).size === files.length &&
    files.every(path => typeof path === 'string' && /^src\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.rt$/.test(path))
}

// A progress sample is display data. Only a completed review on the pinned
// sources with its own draft commit can be presented as a verified result.
export function matches(m: Mission, scope: Scope, fromInfo = false) {
  if (!m || !runId(m.run) || m.run !== scope.run || !revision(m.base) || m.base !== scope.base ||
      (m.recheck !== undefined && typeof m.recheck !== 'boolean') || (m.recheck === true) !== (scope.recheck === true) ||
      !filesValid(m.files) || m.files.length !== scope.files.length || m.files.some(path => !scope.files.includes(path)) ||
      typeof m.goal !== 'string' || !m.goal.trim() || m.goal !== scope.goal || !stages.includes(m.stage)) return false
  const t = m.task
  // Only an explicit lookup can recover reviewed work. A restored ID
  // never authorizes a live status, stop or retry response.
  if (m.verificationInterrupted !== undefined && !savedInterruption(m)) return false
  if (m.restored !== undefined || m.restoredFrom !== undefined) {
    if (!fromInfo || m.restored !== true || !m.restoredFrom || !runId(m.restoredFrom) || m.restoredFrom === m.run ||
        t?.completed !== 4 || t.reviewState !== 'approved') return false
    if (m.stage === 'ready') {
      if (m.reason !== undefined || m.log !== undefined || (m.canRecheck !== undefined && m.canRecheck !== false)) return false
    } else if (!canRecheck(m) || m.branch !== undefined || m.revision !== undefined || m.diff !== undefined ||
        m.pr !== undefined) return false
  }
  if (t && (!Number.isInteger(t.completed) || t.completed < 0 || t.completed > 4 ||
      (t.callLimit != null && t.callLimit !== 16) ||
      (t.callsUsed != null && (!Number.isInteger(t.callsUsed) || t.callsUsed < t.completed || t.callsUsed > 16)))) return false
  return m.stage !== 'ready' || (t?.completed === 4 && t.reviewState === 'approved' && revision(m.revision) &&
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
