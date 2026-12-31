import type { Wait } from './forms.js'
import { required } from '../dom.js'
import { tr } from '../i18n.js'
import { pendingCorrection, pendingExample, matchesPendingSource } from './preview.js'
import type { Workspace } from '../app/workspace.js'
import { find as $ } from '../dom.js'

export function reviewPlans(app: Workspace, wait: Wait, refresh: () => Promise<void>) {
  const { api, render } = app
  // Remember only rejected draft identities in this tab. The engine checks
  // the stored digest for every trial and approval, including after a reload.
  const changedProgram = 'The verified program changed since preview. Generate a new draft before approving.'
  const changedSample = 'Sample output changed. Generate a new tool.'
  const wrongCount = 'Hex blocked a count that does not match the selected unit.'
  const wrongText = 'Hex blocked a result that does not match the selected text operation.'
  const wrongLimit = 'The result did not match the requested rule. Nothing was enabled.'
  const blockedSource = new Set([
    wrongCount, wrongText, wrongLimit,
    'The correction failed its checks. Nothing was enabled.',
    'This plan was closed or replaced. Refresh the chat.',
    'Hex could not link the declared helper to the output. Nothing was enabled.',
    'Hex blocked a generated helper without an independent result equation. Nothing was enabled.',
    'Hex could not confirm a different answer on a second input. Nothing was enabled.',
  ])
  const rejectedPlans = new Map<string, string>()
  const reviewKey = (chat: string, token: string) => JSON.stringify([app.user.tenant, chat, token])

  function showRejectedPlan() {
    const form = $<HTMLFormElement>('#chatPlan, #toolPlan')
    if (!form?.dataset.token) return
    const reason = rejectedPlans.get(reviewKey(app.chatId, form.dataset.token))
    if (!reason) return
    form.dataset.rejected = 'true'
    form.querySelectorAll('.proof, .build-preview').forEach(el => el.remove())
    const result = form.querySelector<HTMLElement>('.dry-run')
    if (result) result.hidden = true
    for (const button of form.querySelectorAll<HTMLButtonElement>('.primary, [data-act=tryTool], [data-act=verifyJob], [data-act=testJob], [data-act=cronPreset], [data-act=cronDay]'))
      button.disabled = true
    for (const field of form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea'))
      field.readOnly = true
    const alert = required('.hex-error', form)
    if (!alert.textContent) alert.textContent = tr(reason)
  }

  function reject(op: string, args: Record<string, unknown>, error: string) {
    if ((op === 'tryTool' || op === 'decidePlan') && typeof args.id === 'string' && typeof args.token === 'string') {
      // A refused edit is correctable. Only retire evidence for the actual
      // stored program. Tools use the server's copy and submit no source.
      const refused = blockedSource.has(error) && (args.script === undefined ||
        (args.id === app.chatId && matchesPendingSource(app.messages, args.token, args.script)))
      if (error === changedProgram || error === changedSample || refused)
        rejectedPlans.set(reviewKey(args.id, args.token), error)
    }
  }

  async function trial(btn: HTMLButtonElement, replay: boolean) {
    if (!btn.form || app.user.role !== 'admin') return
    const f = btn.form
    const token = f.dataset.token
    if (f.dataset.rejected || !token) return
    const key = reviewKey(app.chatId, token)
    const result = required(replay ? '.tool-example .example-actions [role=status]' : '.dry-run', f)
    result.textContent = ''
    result.hidden = true
    return wait(f, btn, tr('Executing'), async () => {
      const sample = pendingExample(app.messages, token)
      if (!sample) throw Error(tr('Incomplete preview. Generate a new tool.'))
      const input = replay ? sample.input : required<HTMLTextAreaElement>('textarea', f).value
      const output = await api('tryTool', { id: app.chatId, token, input })
      if (typeof output !== 'string' || !/\P{White_Space}/u.test(output))
        throw Error(tr('Ratchet server unavailable'))
      if (replay && output !== sample.expected) {
        rejectedPlans.set(key, changedSample)
        throw Error(tr(changedSample))
      }
      if (!f.isConnected) return
      result.textContent = replay ? tr('Example matched') : output
      result.hidden = false
      result.scrollIntoView({ block: 'nearest' })
    }).finally(async () => {
      showRejectedPlan()
      // Hex closes a disproved sample on the server. Refresh only the
      // affected chat, leaving the trial input out of the conversation.
      const error = rejectedPlans.get(key)
      if (f.isConnected && app.page === 'chat' && reviewKey(app.chatId, token) === key &&
          (error === wrongCount || error === wrongText))
        await render()
    })
  }

  async function recheck(btn: HTMLButtonElement) {
    const f = btn.form
    const token = f?.dataset.token
    const proof = btn.dataset.id
    const id = app.chatId
    if (!f || !token || !proof || app.pending || f.dataset.rejected || f.ariaBusy === 'true') return
    const key = reviewKey(id, token)
    const current = () => app.user.role === 'admin' && app.page === 'chat' && f.isConnected &&
      btn.form === f && btn.dataset.id === proof && !f.dataset.rejected &&
      key === reviewKey(app.chatId, f.dataset.token || '') && proof === pendingCorrection(app.messages, token)
    if (!current()) return
    const result = required('.correction-result', f)
    result.textContent = ''
    return wait(f, btn, tr('Executing'), async () => {
      // Never include the manual trial, source or score. A successful
      // replay leaves the plan pending and grants no future approval.
      if (await api('decidePlan', { id, token, decision: 'recheck', proof }) !== true)
        throw Error(tr('Ratchet server unavailable'))
      if (current()) result.textContent = tr('All six checks passed again. Nothing was enabled.')
    }).finally(showRejectedPlan)
  }

  function repaint() {
    showRejectedPlan()
    const btn = $<HTMLButtonElement>('#toolPlan [data-act=recheckTool]')
    if (btn) btn.onclick = event => {
      event.stopPropagation()
      void recheck(btn)
    }
  }

  async function decidePlan(f: HTMLFormElement | null, decision: string, data = {}) {
    if (!f || app.pending || (decision === 'save' && f.dataset.rejected)) return
    const chatId = app.chatId
    return wait(f, required<HTMLButtonElement>('.primary', f), tr('Saving'), async () => {
      f.querySelector('.correction-result')?.replaceChildren()
      await api('decidePlan', { ...data, id: chatId, token: f.dataset.token, decision })
      if (app.chatId === chatId && app.page === 'chat') {
        await refresh()
      }
    }).finally(showRejectedPlan)
  }
  return { reject, trial, decide: decidePlan, repaint }
}
