import { button, h, ib } from './controls.js'
import { required } from './dom.js'
import { tr } from './i18n.js'
import { icon } from './art.js'
import type { Inspection } from './types.js'

const limit = 6
type Sample = { input: string; expected: string }
const pending = new WeakMap<HTMLFormElement, Sample>()

export interface InstalledTool {
  name: string
  script: string
  proof?: string
}

// Pin the first receipt for the open editor. The server independently checks
// the stored source on every request. Neither check grades the output.
export function checkInspection(result: Inspection, preview: boolean, tool?: InstalledTool) {
  if (typeof result?.output !== 'string' || (!preview && result.output !== '') ||
      typeof result.proof !== 'string' || !/^[0-9a-f]{64}$/.test(result.proof))
    throw Error(tr('Ratchet server unavailable'))
  if (tool && tool.proof && result.proof !== tool.proof)
    throw Error(tr('The executable changed. Reopen this tool.'))
  if (tool) tool.proof = result.proof
}

function row() {
  return `<div class="tool-case">
    <div class="case-pair">
      <label>${tr('Input')}<textarea class="given" rows="2" spellcheck="false"></textarea></label>
      <label>${tr('Expected output')}<textarea class="expected" rows="2" spellcheck="false"></textarea></label>
    </div>
    ${ib('removeToolCase', 'trash', tr('Delete'))}
    <output hidden></output>
  </div>`
}

export function toolCases() {
  return `<div class="case-capture"></div><details class="tool-cases">
    <summary>${icon('table', 16)} ${tr('Test cases')}${icon('down', 15)}</summary>
    <div class="case-list">${row()}</div>
    <div class="code-actions">
      ${button('addToolCase', 'plus', tr('Add'))}
      ${button('runToolCases', 'play', tr('Run tests'), '', 'primary')}
    </div>
    <div class="case-total" role="status"></div>
  </details>`
}

const cases = (form: HTMLFormElement) => [...form.querySelectorAll<HTMLElement>('.tool-case')]
const field = (row: HTMLElement, name: string) => required<HTMLTextAreaElement>('.' + name, row)
const values = (item: HTMLElement): Sample => ({ input: field(item, 'given').value, expected: field(item, 'expected').value })

// A captured result is an editable suggestion. Never replace a partial
// example or silently normalize CRLF in the expected output textarea.
export function captureIndex(rows: Sample[], sample: Sample) {
  if (!sample.expected || sample.expected.includes('\r') || rows.length > limit) return -1
  const free = rows.findIndex(item => !item.input && !item.expected)
  if (rows.some(item => item.input === sample.input && (item.input || item.expected))) return -1
  return free >= 0 ? free : rows.length < limit ? rows.length : -1
}

export function offerCase(form: HTMLFormElement, input: string, expected: string) {
  const sample = { input, expected }
  if (captureIndex(cases(form).map(values), sample) < 0) return
  pending.set(form, sample)
  required('.case-capture', form).innerHTML = button('captureToolCase', 'plus', tr('Add to test cases'), '', 'quiet')
}

export function captureCase(b: HTMLButtonElement) {
  const form = b.form
  if (!form || form.ariaBusy === 'true') return
  const sample = pending.get(form)
  if (!sample || required<HTMLTextAreaElement>('[name=input]', form).value !== sample.input) return
  const rows = cases(form)
  const index = captureIndex(rows.map(values), sample)
  if (index < 0) return
  if (index === rows.length) required('.case-list', form).insertAdjacentHTML('beforeend', row())
  const item = cases(form)[index]
  field(item, 'given').value = sample.input
  field(item, 'expected').value = sample.expected
  required<HTMLDetailsElement>('.tool-cases', form).open = true
  form.dispatchEvent(new Event('input'))
  field(item, 'expected').focus({ preventScroll: true })
  item.scrollIntoView({ block: 'center', behavior: 'instant' })
}

export function resetCases(form: HTMLFormElement) {
  if (!form.querySelector('.tool-cases')) return
  pending.delete(form)
  required('.case-capture', form).replaceChildren()
  const rows = cases(form)
  for (const item of rows) {
    const out = required('output', item)
    out.hidden = true
    out.replaceChildren()
    required<HTMLButtonElement>('[data-act=removeToolCase]', item).hidden = rows.length === 1
  }
  required('.case-total', form).replaceChildren()
  required<HTMLButtonElement>('[data-act=addToolCase]', form).disabled = rows.length >= limit
  required<HTMLButtonElement>('[data-act=runToolCases]', form).disabled =
    !rows.length || rows.some(item => !field(item, 'expected').value)
}

export function changeCases(b: HTMLButtonElement, add: boolean) {
  const form = b.form
  if (!form || form.ariaBusy === 'true') return
  const count = cases(form).length
  if (add && count < limit) required('.case-list', form).insertAdjacentHTML('beforeend', row())
  if (!add && count > 1) b.closest('.tool-case')?.remove()
  form.dispatchEvent(new Event('input'))
  field(cases(form).at(-1)!, 'given').focus()
}

export async function compareCases(
  samples: Sample[],
  tool: InstalledTool,
  preview: (input: string) => Promise<Inspection>,
  active: () => boolean,
) {
  if (!samples.length || samples.length > limit || samples.some(s => !s.expected)) return
  if (samples.some(sample => new TextEncoder().encode(sample.input).length > 16384))
    throw Error(tr('Enter a message up to 16 KB'))
  const results: { output: string; match: boolean }[] = []
  for (const sample of samples) {
    if (!active()) return
    const response = await preview(sample.input)
    if (!active()) return
    checkInspection(response, true, tool)
    results.push({ output: response.output, match: response.output === sample.expected })
  }
  return results
}

export async function runCases(form: HTMLFormElement, tool: InstalledTool,
  preview: (input: string) => Promise<Inspection>, active: () => boolean) {
  const rows = cases(form)
  const samples = rows.map(values)
  const results = await compareCases(samples, tool, preview, () => active() && rows.every((item, index) =>
    field(item, 'given').value === samples[index].input && field(item, 'expected').value === samples[index].expected))
  if (!results) return false
  results.forEach(({ output, match }, index) => {
    const out = required('output', rows[index])
    out.hidden = false
    out.className = match ? 'matched' : 'mismatch'
    out.innerHTML = match ? icon('check', 16) + h(tr('Passed')) :
      `${icon('close', 16)} ${tr('Actual output')}<code>${h(JSON.stringify(output))}</code>`
  })
  const total = required('.case-total', form)
  total.textContent = tr('Passed') + ' · ' + results.filter(r => r.match).length + ' / ' + results.length
  total.scrollIntoView({ block: 'nearest' })
  return true
}
