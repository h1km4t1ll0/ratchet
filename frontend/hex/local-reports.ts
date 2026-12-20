import { durationResult } from './event-result.js'
import { activate } from './activation.js'
import { field, h } from '../controls.js'
import { errorMessage, required } from '../dom.js'
import { tr } from '../i18n.js'
import type { Context, Message, ReportPreview, ReportSource, RunReport, SkillReport, State } from '../types.js'
import { proofBadge } from './proof.js'
import { proofDigest } from './toolcases.js'

type Binding = { id: string; proof: string; input: string } & (
  { sourceKind: 'file' | 'question'; receipt: string } |
  { sourceKind: 'input'; receipt: string; expected: string } | { sourceKind: 'skill'; skillVersion: string }
)
type Options = Context & { render: () => Promise<void>; state: () => State }

export function reportSource(kind: ReportSource) {
  if (kind === 'skill') return tr('Skill')
  return kind === 'file' ? tr('Workspace file') : tr('Fixed input')
}

// The engine admits only canonical local rules for these source kinds.
// Neither ordinary job titles nor free-form chat text can confer that status.
function quantity(tool: string, kind: ReportSource | undefined, result: string) {
  return kind === 'input' || kind === 'file' ? durationResult(tool, result) : undefined
}

export function runQuantity(s: State, run: RunReport) {
  if (run.status !== 'success' || !run.ok || !proofDigest(run.executable) ||
      !run.runId || !/^[a-f0-9]{32}$/.test(run.runId) || !/^local-[a-f0-9]{32}$/.test(run.id)) return
  const job = s.jobs.find(j => j.id === run.id)
  if (!job?.localTool || job.executable !== run.executable) return
  return quantity(job.localTool, job.sourceKind, run.result)
}

export function chatQuantity(s: State, session: string, message: Message) {
  if (!message.job || message.role !== 'assistant' || !message.runId || message.status !== 'success') return
  const run = s.history.find(r => 'job-' + r.id === session && r.runId === message.runId &&
    r.executable === message.executable && r.result === message.content && r.title === message.job)
  return run && runQuantity(s, run)
}

// Keep a receipt in this editor only. No inputs or tokens in links, button
// attributes, browser storage or history. Closing discards a late preview.
export function openReport({ api, modal, dialog, notice, state, render }: Options, binding: Binding, skill?: SkillReport) {
  if (!proofDigest(binding.proof) || !state().custom?.includes(binding.id)) {
    throw Error(tr('The executable changed. Reopen this tool.'))
  }
  if (binding.sourceKind === 'skill' && (!skill || binding.skillVersion !== skill.version ||
      binding.proof !== skill.proof || binding.id !== skill.tool || !state().skills.includes(binding.input))) return
  const fileOnly = binding.sourceKind === 'file'
  const choice = (file: boolean) => `<label class="row"><input type="radio" name="source" value="${file ? 'file' : 'fixed'}"
    ${file === fileOnly ? 'checked' : ''}>${reportSource(file ? 'file' : 'input')}</label>`
  dialog(tr('Schedule report'), `<form class="hex-panel local-report" autocomplete="off">
    <strong>${h(binding.id)} · ${tr('No model')}</strong>
    <fieldset>
      ${fileOnly || skill ? '' : choice(false) + choice(true)}
      <div class="pre report-input"></div>
      ${skill ? `<small>${skill.file ? tr('Each run reads the latest file.') + ' ' : ''}${tr('Editing or deleting this skill stops the report.')}</small>` : ''}
      <div class="report-file">
        ${field(tr('Workspace file'), 'file', '', 'text', 'list="reportFiles" maxlength="512" spellcheck="false"')}
        <datalist id="reportFiles">${(state().files ?? []).map(f => `<option value="${h(f)}"></option>`).join('')}</datalist>
        <small>${tr('Each run reads the latest file.')} · UTF-8 · ≤ 16 KiB</small>
      </div>
      ${field(tr('Interval in minutes'), 'minutes', '60', 'number', 'required min="1" max="43200" step="1"')}
    </fieldset>
    <small>${tr('Reports will appear in a separate Hex chat.')}</small>
    <div class="report-review" aria-live="polite"></div>
    <div class="hex-error" role="alert"></div>
    <div class="hex-bottom">
      <button type="button" class="quiet report-back">${tr('Cancel')}</button>
      <button class="primary report-preview">${tr('Test run')}</button>
      <button type="button" class="primary report-enable" hidden>${tr('Enable')}</button>
    </div>
  </form>`)
  const form = required<HTMLFormElement>('.local-report', modal)
  const fields = required<HTMLFieldSetElement>('fieldset', form)
  const current = () => modal.open && form.isConnected
  const file = required<HTMLInputElement>('[name=file]', form)
  const interval = required<HTMLInputElement>('[name=minutes]', form)
  const fixed = required('.report-input', form)
  const summary = required('.report-review', form)
  const error = required('.hex-error', form)
  const back = required<HTMLButtonElement>('.report-back', form)
  const test = required<HTMLButtonElement>('.report-preview', form)
  const enable = required<HTMLButtonElement>('.report-enable', form)
  const fromFile = () => fileOnly || !!form.querySelector('[value=file]:checked')
  const value = () => ({
    id: binding.id, proof: binding.proof, input: fromFile() ? file.value : binding.input,
    ...(binding.sourceKind === 'skill' ? { skillVersion: binding.skillVersion } : { receipt: binding.receipt }),
    sourceKind: fromFile() ? 'file' as const : binding.sourceKind, minutes: interval.value,
  })
  let receipt: ReportPreview | undefined
  let reviewed = ''
  let busy = false
  let checking = false
  function discard(token?: string) {
    if (token) void api('discardLocalReport', { token }).catch(() => {})
  }
  function sync() {
    fields.disabled = busy || !!receipt
    form.ariaBusy = String(busy)
    file.required = fromFile()
    fixed.hidden = fromFile()
    required('.report-file', form).hidden = !fromFile()
    test.hidden = !!receipt
    test.disabled = busy
    test.textContent = busy && !receipt ? tr('Executing') : tr('Test run')
    enable.hidden = !receipt
    enable.disabled = busy
    enable.textContent = checking ? tr('Check status') : tr('Enable')
    back.textContent = receipt && !checking ? tr('Edit') : tr('Cancel')
    back.disabled = busy && !!receipt
    if (!receipt) summary.replaceChildren()
  }
  function reset() {
    discard(receipt?.token)
    receipt = undefined
    reviewed = ''
    error.textContent = ''
    sync()
  }
  if (fileOnly) file.value = binding.input
  else fixed.textContent = skill ? `${tr('Skill')} · ${binding.input}\n${skill.instruction}` : binding.input
  sync()
  form.oninput = () => { if (!busy && !checking) reset() }
  back.onclick = () => {
    if (!receipt || checking) return modal.close()
    reset()
    interval.focus()
  }
  modal.addEventListener('close', function cleanup() {
    if (current()) return
    modal.removeEventListener('close', cleanup)
    if (!checking && !busy) discard(receipt?.token)
    form.remove()
  })
  form.onsubmit = async event => {
    event.stopPropagation()
    event.preventDefault()
    if (busy || receipt || !current() || !form.reportValidity()) return
    const request = value()
    busy = true
    error.textContent = ''
    sync()
    try {
      // A file selection still belongs to the installation that produced
      // the chat result. Do not retry a refused review as a library preview.
      const op = binding.sourceKind === 'input' ? 'previewInspectorReport'
        : 'receipt' in binding ? 'previewRunReport' : 'previewLocalReport'
      const result = await api(op, request)
      if (!current() || JSON.stringify(request) !== JSON.stringify(value())) return discard(result?.token)
      if (result?.tool !== request.id || result.proof !== request.proof ||
          result.minutes !== request.minutes || result.sourceKind !== request.sourceKind ||
          typeof result.result !== 'string' || typeof result.token !== 'string' || !/^[a-f0-9]{32}$/.test(result.token)) {
        throw Error(tr('Ratchet server unavailable'))
      }
      // A file can change between runs. An identical fixed trial cannot.
      // Keep the earlier result in memory only, never in the request.
      if (binding.sourceKind === 'input' && request.sourceKind === 'input' && result.result !== binding.expected) {
        discard(result.token)
        throw Error(tr('The result did not match the requested rule. Nothing was enabled.'))
      }
      receipt = result
      reviewed = JSON.stringify(request)
      const answer = quantity(result.tool, result.sourceKind, result.result)?.html || `<div class="pre">${h(result.result)}</div>`
      summary.innerHTML = answer + proofBadge(result.proof, 'preview')
    } catch (reason) {
      if (current()) error.textContent = errorMessage(reason)
    } finally {
      busy = false
      if (current()) {
        sync()
        if (receipt) back.focus()
      }
    }
  }
  enable.onclick = async () => {
    if (busy || !receipt || !current()) return
    if (!checking && JSON.stringify(value()) !== reviewed) return reset()
    busy = true
    sync()
    try {
      if (!await activate(api, receipt, checking)) {
        checking = true
        const message = tr('Activation unconfirmed. Check status before creating another report.')
        if (current()) error.textContent = message
        else notice(message)
        return
      }
      receipt = undefined
      if (current()) modal.close()
      notice(tr('Schedule enabled'))
      await render().catch(reason => notice(errorMessage(reason)))
    } catch (reason) {
      if (current()) {
        reset()
        error.textContent = errorMessage(reason)
      } else notice(errorMessage(reason))
    } finally {
      busy = false
      if (current()) sync()
    }
  }
  ;(fileOnly ? file : interval).focus()
}
