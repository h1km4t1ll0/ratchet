'use strict'

function validProfile({ focused, task, mode, files, stage, checkStage }) {
  if (focused === undefined) return task?.phases !== 1 && task?.callLimit !== 4
  if (focused !== true || mode !== 'full' || files.length !== 1 || checkStage === 'interface') return false
  if (stage === 'ready' && task?.completed !== 1) return false
  if (!task) return true
  return task.phases === 1 && task.callLimit === 4 && !task.partner && !task.staged &&
    validCount(task.completed) && task.completed <= 1 && validCount(task.callsUsed) && task.callsUsed <= 4 &&
    (task.completed === 0 || task.reviewState === 'approved')
}

// A total alone cannot identify who made a call. Ignore partial or inconsistent snapshots.
function workerUsage({ workerCalls, callsUsed }, focused = false) {
  if (!Array.isArray(workerCalls) || workerCalls.length !== limits.length ||
      (focused && workerCalls.slice(0, 3).some(Boolean)) ||
      !workerCalls.every((n, i) => validCount(n) && n <= limits[i]) ||
      workerCalls.reduce((sum, n) => sum + n, 0) !== callsUsed) return
  return workerCalls.map((n, i) => n + ' / ' + limits[i] + ' calls')
}

function validUsage({ callsUsed, meteredCalls, reportedTokens }) {
  return validCount(callsUsed) && callsUsed <= 16 && validCount(meteredCalls) && meteredCalls <= callsUsed &&
    validCount(reportedTokens) && reportedTokens <= meteredCalls * (2 ** 32 - 1)
}

function reconciled(task, rows, expected) {
  const fields = ['callsUsed', 'meteredCalls', 'reportedTokens']
  return validUsage(task) && Array.isArray(rows) && rows.length === expected.length &&
    rows.every((row, i) => row && Object.keys(row).length === fields.length && validUsage(row) &&
      row.callsUsed === expected[i]) &&
    fields.every(key => rows.reduce((sum, row) => sum + row[key], 0) === task[key])
}

function tokenLabel({ callsUsed, meteredCalls, reportedTokens }, label = '') {
  if (!callsUsed) return ''
  if (!meteredCalls) return label + 'Tokens unreported'
  const coverage = meteredCalls < callsUsed ? ' · ' + meteredCalls + ' of ' + callsUsed + ' calls metered' : ''
  return label + reportedTokens.toLocaleString('en') + (reportedTokens === 1 ? ' token' : ' tokens') + coverage
}

function phaseTokens(task, focused = false) {
  const { phaseUsage, workerCalls } = task
  const patch = workerCalls[3] + workerCalls[4]
  const expected = focused ? [patch] : [...workerCalls.slice(0, 3), patch]
  if (!reconciled(task, phaseUsage, expected)) return
  return phaseUsage.map((row, index) =>
    tokenLabel(row, index === expected.length - 1 ? 'Implementation + review · ' : ''))
}

// Older missions may only have a combined total. Never infer the split.
function roleTokens(task) {
  const { workerUsage, workerCalls, phaseUsage } = task
  if (!reconciled(task, workerUsage, workerCalls)) return
  for (const [i, phase] of phaseUsage.entries()) {
    const workers = i === phaseUsage.length - 1 ? [3, 4] : [i]
    if (!reconciled(phase, workers.map(j => workerUsage[j]), workers.map(j => workerCalls[j]))) return
  }
  return workerUsage.map(row => tokenLabel(row))
}

function showBudget(task, recheckOf, focused = false) {
  const calls = task.callsUsed
  const limit = focused ? 4 : task.callLimit || 16
  const metered = task.meteredCalls
  const known = validCount(calls)
  const measured = validUsage(task) && metered > 0
  set('callsTitle', recheckOf ? 'Saved Codex calls' : 'Codex calls')
  set('calls', (known ? calls : '—') + ' / ' + limit)
  const meter = document.querySelector('meter')
  meter.max = limit
  meter.value = known ? calls : 0
  set('tokens', measured ? task.reportedTokens.toLocaleString('en') : '—')
  set('coverage', measured ? metered + ' of ' + calls + ' calls metered'
    : recheckOf ? 'No saved usage reported' : 'No usage reported yet')
}
