import type { BackgroundTask } from '../types.js'
import { usageTotals } from '../chat/mission.js'
import { h } from '../controls.js'
import { tr } from '../i18n.js'

// A legacy task can start accounting on resume, after some phases were published.
export function validDeskBudget(task: BackgroundTask): task is BackgroundTask & { callLimit: number, callsUsed: number } {
  const { callLimit, callsUsed, phases, completed } = task
  return callLimit != null && Number.isSafeInteger(callLimit) && callLimit > 0 &&
    callLimit >= phases - completed && callLimit <= 40 * phases &&
    callsUsed != null && Number.isSafeInteger(callsUsed) && callsUsed >= 0 && callsUsed <= callLimit
}

export function deskBudget(task: BackgroundTask) {
  if (!validDeskBudget(task)) return ''
  const { meteredCalls, reportedTokens, workerCalls } = task
  // Provider measurements are optional. A missing measurement is different from zero tokens.
  const measured = meteredCalls != null && Number.isSafeInteger(meteredCalls) &&
    meteredCalls > 0 && meteredCalls <= task.callsUsed && reportedTokens != null &&
    Number.isSafeInteger(reportedTokens) && reportedTokens >= 0 && reportedTokens <= meteredCalls * 0xffffffff
  // Materialize holes so the mission receipt check in usageTotals sees every role.
  const roles = Array.isArray(workerCalls) && workerCalls.length === 5 ? Array.from(workerCalls) : undefined
  const totals = usageTotals({ ...task, workerCalls: roles,
    meteredCalls: measured ? meteredCalls : undefined, reportedTokens: measured ? reportedTokens : undefined }, true)
  const coverage = measured && meteredCalls < task.callsUsed
    ? `<small>${h(tr('Fractions show how many attempts reported tokens.'))}</small>` : ''
  return `<div class="desk-counts">${totals}${coverage}</div>`
}
