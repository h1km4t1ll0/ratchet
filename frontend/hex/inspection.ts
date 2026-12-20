import { checkedDuration, durationRule, eventAnswer } from './duration.js'
import { offerEventCopy } from './event-result.js'
import { button } from '../controls.js'
import { openReport } from './local-reports.js'
import { chooseFile, discardFile, trialInput, hasEvent, hasAttachment } from './tool-input.js'
import { captureCase, changeCases, checkInspection, proofDigest, exampleFile, offerCase, resetCases, runCases } from './toolcases.js'
import type { InstalledTool } from './toolcases.js'
import { proofBadge, repairExamples, repairComparison, alternateExample, exampleGuide, codeEditor } from './proof.js'
import { installedRun } from '../chat/local.js'
import type { Actions, Message, Plan } from '../types.js'
import type { FormState } from './forms.js'
import { required, errorMessage } from '../dom.js'
import { scriptSource } from './schedule-edit.js'
import { tr } from '../i18n.js'

function inspectionRequest(tool: InstalledTool, input: string) {
  return { id: tool.name, script: tool.script, input, view: 'inspector', receipt: tool.receipt }
}

export function inspection(
  options: Parameters<typeof openReport>[0] & { messages: () => Message[] },
  { active, wait }: FormState,
  review: (plan: Plan) => void,
) {
  const { api, dialog, modal } = options
  // A receipt belongs to one editor and one exact source. It is never a form field.
  const installed = new WeakMap<HTMLFormElement, InstalledTool>()
  const verified = new WeakMap<HTMLFormElement, { script: string; proof: string }>()

  function transferExamples(b: HTMLButtonElement, save: boolean) {
    const f = b.form
    if (!f || f.ariaBusy === 'true') return
    const tool = installed.get(f)
    if (tool) exampleFile(f, tool.name, save, () => active(f) && f.ariaBusy !== 'true')
  }

  function invalidate(f: HTMLFormElement, script: string) {
    verified.delete(f)
    required('.dry-run', f).replaceChildren()
    const guide = f.querySelector('.example-slot')
    if (guide) guide.innerHTML = exampleGuide(script)
    required('#jobSummary', f).replaceChildren()
    required('.hex-error', f).textContent = ''
  }

  async function inspect(b: HTMLButtonElement, preview: boolean) {
    const f = b.form
    if (!f || f.ariaBusy === 'true') return
    const script = scriptSource(f)
    const tool = installed.get(f)
    const input = tool && preview ? trialInput(f) : ''
    const summary = required('#jobSummary', f)
    const output = required('.dry-run', f)
    verified.delete(f)
    if (tool) resetCases(f)
    summary.replaceChildren()
    output.hidden = true
    output.replaceChildren()
    await wait(f, b, preview ? tr('Executing') : tr('Verifying…'), async () => {
      const event = tool && preview && hasEvent(f)
      const calendar = tool?.calendar
      if (event && !calendar) throw Error(tr('Ratchet server unavailable'))
      const result = event && calendar
        ? await api('previewEventMinutes', {
          id: tool.name, script: tool.script, input, proof: calendar.proof,
          receipt: calendar.receipt, unitMinutes: String(calendar.unitMinutes),
        })
        : tool
        ? await api(preview ? 'previewTool' : 'verifyTool', inspectionRequest(tool, preview ? input : ''))
        : await api(preview ? 'previewScript' : 'verifyScript', { id: f.dataset.job, script })
      if (!active(f) || scriptSource(f) !== script) return
      if (tool && preview && trialInput(f) !== input) return
      const answer = event && calendar && result && 'operand' in result
        ? eventAnswer(tool.name, calendar, input, result) : undefined
      if (event && !answer) throw Error(tr('Ratchet server unavailable'))
      checkInspection(result, preview, tool)
      const manual = tool && calendar && preview && !event
      const quantity = manual ? checkedDuration(tool.name, calendar, input, result) : undefined
      if (manual && !quantity) throw Error(tr('The result did not match the requested rule. Nothing was enabled.'))
      const badge = proofBadge(result.proof, preview ? 'preview' : 'verify')
      if (!badge) throw Error(tr('Ratchet server unavailable'))
      if (!tool && f.classList.contains('code-check')) verified.set(f, { script, proof: result.proof })
      summary.innerHTML = badge
      if (preview) {
        if (quantity) output.innerHTML = quantity.html
        else output.textContent = result.output || tr('Done. No data for report.')
        output.hidden = false
        if (tool && answer) {
          offerEventCopy(output, answer, () => active(f) && f.ariaBusy !== 'true' &&
            hasEvent(f) && input === trialInput(f) && tool.proof === result.proof &&
            summary.querySelector('.proof-info code')?.textContent === result.proof &&
            !output.hidden, options.notice)
        }
        if (tool && !hasAttachment(f)) {
          offerCase(f, input, result.output)
          if (result.localKind === 'decimal' || result.localKind === 'text') {
            summary.insertAdjacentHTML('beforeend', button('scheduleTrial', 'clock', tr('Schedule report')))
            const schedule = required<HTMLButtonElement>('[data-act=scheduleTrial]', summary)
            schedule.onclick = e => {
              e.stopPropagation()
              if (!active(f) || hasAttachment(f) || input !== trialInput(f) || tool.proof !== result.proof) return
              openReport(options, {
                id: tool.name, proof: result.proof, sourceKind: 'input', input,
                receipt: tool.receipt, expected: result.output,
              })
            }
          }
        }
      }
      const target = preview ? output : summary
      if (tool && preview) {
        output.tabIndex = -1
        output.focus({ preventScroll: true })
      }
      target.scrollIntoView({ block: 'nearest' })
      if (quantity) summary.querySelector('[data-act=scheduleTrial]')?.scrollIntoView({ block: 'nearest' })
    })
  }

  const actions: Actions = {
    compareFixes: async (_, button) => {
      const f = button.form
      if (!f || button.disabled || f.ariaBusy === 'true') return
      const source = required<HTMLTextAreaElement>('#codeSource', f)
      const base = source.value
      const candidates = repairExamples(base)
      if (!candidates) return
      const result = required('.repair-comparison', f)
      const current = () => active(f) && result.isConnected && source.value === base
      if (result.childElementCount) {
        result.hidden = !result.hidden
        button.setAttribute('aria-expanded', String(!result.hidden))
        return
      }
      button.disabled = true
      result.hidden = false
      button.setAttribute('aria-expanded', 'true')
      result.textContent = tr('Comparing…')
      try {
        const cards = []
        for (const candidate of candidates) {
          const status = await api('compareRepair', candidate)
          if (!current()) return
          cards.push(repairComparison(base, candidate.script, status))
        }
        result.innerHTML = cards.join('') + `<small>${tr('The second edit would accept any result. Neither version ran.')}</small>`
        result.scrollIntoView({ block: 'nearest' })
      } catch (error) {
        if (current()) result.textContent = errorMessage(error)
      } finally {
        if (current()) button.disabled = false
      }
    },
    toggleExample: (_, button) => {
      const f = button.form
      if (!f || f.ariaBusy === 'true') return
      const source = required<HTMLTextAreaElement>('#codeSource', f)
      const next = alternateExample(source.value)
      if (!next) return
      source.value = next
      source.dispatchEvent(new Event('input', { bubbles: true }))
      required('[data-act=verifyJob]', f).focus()
    },
    scheduleCode: (_, button) => {
      if (!button.form) return
      const script = required<HTMLTextAreaElement>('[name=script]', button.form).value
      const receipt = verified.get(button.form)
      const proof = receipt?.script === script ? receipt.proof : undefined
      review({ script, proof, title: tr('Task'), cron: '0 9 * * 1-5', prompt: '' })
    },
    inspectTool: async (name, b) => {
      const keyboard = b.matches(':focus-visible')
      const saved = b.closest<HTMLElement>('.saved-run')
      const run = saved && installedRun(options.messages(), Number(saved.dataset.step))
      const changed = () => Error(tr('The executable changed. Reopen this tool.'))
      if (saved && (!run || run.id !== name || run.proof !== required('.proof-info code', saved).textContent)) {
        throw changed()
      }
      const profile = await api('toolSource', { id: name, view: 'inspector', ...(run && { receipt: run.receipt }) })
      if (!b.isConnected || modal.open) return
      if (!profile || typeof profile === 'string') throw changed()
      const { script, receipt, calendar } = profile
      if (!script || typeof script !== 'string' || !proofDigest(receipt) || (calendar !== undefined &&
          (!calendar || !durationRule(name, calendar) ||
            !proofDigest(calendar.proof) || calendar.receipt !== receipt))) {
        throw Error(tr('Ratchet server unavailable'))
      }
      const tool: InstalledTool = { name, script, receipt, calendar, proof: calendar?.proof }
      // A replacement may have the very same executable. Check both identities.
      if (run) {
        if (receipt !== run.receipt || (calendar && run.proof !== calendar.proof)) throw changed()
        tool.proof = run.proof
        const current = await api('verifyTool', inspectionRequest(tool, ''))
        if (!b.isConnected || modal.open) return
        checkInspection(current, false, tool)
      }
      dialog(tr('Try your own input'), codeEditor(tool))
      const form = required<HTMLFormElement>('.code-check', modal)
      installed.set(form, tool)
      if (keyboard) required<HTMLTextAreaElement>('[name=input]', form).focus({ preventScroll: true })
      // Closing a native dialog leaves its DOM mounted. Drop this form and
      // its private trial data, even when another dialog replaces it.
      modal.addEventListener('close', function clearInspection() {
        if (modal.open && form.isConnected) return
        modal.removeEventListener('close', clearInspection)
        installed.delete(form)
        form.remove()
      })
      resetCases(form)
      form.oninput = () => {
        resetCases(form)
        required('#jobSummary', form).replaceChildren()
        required('.hex-error', form).replaceChildren()
        required('.dry-run', form).hidden = true
        required('.dry-run', form).replaceChildren()
      }
    },
    openToolFile: (_, b) => {
      const tool = b.form && installed.get(b.form)
      if (tool) chooseFile(b, wait, active, tool, 'text')
    },
    openEventFile: (_, b) => {
      const tool = b.form && installed.get(b.form)
      if (tool?.calendar) chooseFile(b, wait, active, tool, 'calendar')
    },
    discardToolFile: (_, b) => {
      if (b.form && installed.has(b.form) && b.form.ariaBusy !== 'true') discardFile(b.form)
    },
    openExamples: (_, b) => transferExamples(b, false),
    downloadExamples: (_, b) => transferExamples(b, true),
    captureToolCase: (_, b) => captureCase(b),
    addToolCase: (_, b) => changeCases(b, true),
    removeToolCase: (_, b) => changeCases(b, false),
    runToolCases: async (_, b) => {
      const f = b.form
      if (!f || f.ariaBusy === 'true') return
      const tool = installed.get(f)
      if (!tool) return
      const summary = required('#jobSummary', f)
      summary.replaceChildren()
      required('.dry-run', f).hidden = true
      resetCases(f)
      await wait(f, b, tr('Executing'), async () => {
        const done = await runCases(f, tool,
          input => api('previewTool', inspectionRequest(tool, input)),
          () => active(f))
        if (done) summary.innerHTML = proofBadge(tool.proof, 'preview')
      })
    },
    verifyJob: (_, b) => inspect(b, false),
    testJob: (_, b) => inspect(b, true),
  }
  return { actions, inspect, invalidate }
}
