import { Refusal } from '../app/client.js'
import type { Api, ReportPreview } from '../types.js'

// A lost response can follow a committed activation. Never repeat the write
// on a status check, and never infer success from the name of the tool alone.
export async function activate(api: Api, review: ReportPreview, checkOnly: boolean) {
  const id = 'local-' + review.token
  let reason: unknown
  if (!checkOnly) {
    try {
      if (await api('enableLocalReport', { token: review.token, decision: 'enable' }) === id) return true
    } catch (failure) {
      reason = failure
    }
  }
  const state = await api('state').catch(() => undefined)
  if (!Array.isArray(state?.jobs)) return false
  const job = state.jobs.find(j => j.id === id)
  if (!job && state.busy === false && reason instanceof Refusal) throw reason
  return !!job && job.localTool === review.tool && job.executable === review.proof &&
    job.sourceKind === review.sourceKind && String(job.minutes) === review.minutes &&
    job.paused === false && !job.revoked && job.next > 0
}
