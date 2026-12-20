import { button, h, ib } from '../controls.js'
import { required } from '../dom.js'
import { tr } from '../i18n.js'
import { icon } from '../art.js'
import type { Inspection, EventProfile } from '../types.js'

const limit = 6
type Sample = { input: string; expected: string }
const pending = new WeakMap<HTMLFormElement, Sample>()

export interface InstalledTool {
  receipt: string
  name: string
  script: string
  proof?: string
  calendar?: EventProfile
}

export function proofDigest(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
}

// Pin the first receipt for the open editor. The server independently checks
// the stored source on every request. Neither check grades the output.
export function checkInspection(result: Inspection, preview: boolean, tool?: InstalledTool) {
  if (typeof result?.output !== 'string' || (!preview && result.output !== '') ||
      !proofDigest(result.proof))
    throw Error(tr('Ratchet server unavailable'))
  if (tool && tool.proof && result.proof !== tool.proof)
    throw Error(tr('The executable changed. Reopen this tool.'))
  if (tool) tool.proof = result.proof
}

// Hex rejects blank transform outputs. Preserve all whitespace in a
// nonblank result, including newlines at the beginning and end.
const nonblank = (text: string) => /\P{White_Space}/u.test(text)

// Report positions in Unicode code points, then use UTF-16 offsets for
// textarea selection. A shorter string has a caret at its end.
export function firstDifference(expected: string, actual: string) {
  let index = 0, line = 1, column = 1
  for (const point of expected) {
    if (point.codePointAt(0) !== actual.codePointAt(index)) break
    index += point.length
    if (point === '\n') {
      line++
      column = 1
    } else column++
  }
  if (index === expected.length && index === actual.length) return
  const at = (text: string) => index < text.length ? String.fromCodePoint(text.codePointAt(index)!) : ''
  return { index, line, column, expected: at(expected), actual: at(actual) }
}

function character(value: string) {
  if (!value) return tr('End of text')
  const number = value.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')
  return JSON.stringify(value) + ' · U+' + number
}

function showDifference(out: HTMLElement, expected: HTMLTextAreaElement, actual: string) {
  const diff = firstDifference(expected.value, actual)
  if (!diff) return
  const label = tr('First difference') + ' · ' + diff.line + ':' + diff.column
  const jump = document.createElement('button')
  jump.type = 'button'
  jump.className = 'quiet case-jump'
  jump.textContent = label
  jump.onclick = () => {
    if (!expected.isConnected) return
    expected.focus()
    expected.setSelectionRange(diff.index, diff.index + diff.expected.length)
  }
  const pair = document.createElement('span')
  pair.className = 'case-change'
  pair.dir = 'ltr'
  pair.textContent = character(diff.expected) + ' → ' + character(diff.actual)
  out.append(jump, pair)
}

const fileLimit = 1024 * 1024
const bytes = (value: string) => new TextEncoder().encode(value).length
const portable = (value: unknown): value is string =>
  typeof value === 'string' && !/[\r\u0000\uD800-\uDFFF]/u.test(value)

// Only examples travel between installations. A proof, a previous pass,
// source code or a permission grant can never be loaded from a test file.
export function readExamples(name: string, text: string): Sample[] | undefined {
  if (bytes(text) > fileLimit) return
  try {
    const data = JSON.parse(text)
    if (data?.format !== 'ratchet.examples.v1' || data.tool !== name || Object.keys(data).length !== 3 ||
        !Array.isArray(data.examples) || !data.examples.length || data.examples.length > limit) return
    const result: Sample[] = []
    for (const sample of data.examples) {
      if (!portable(sample?.input) || !portable(sample.expected) || Object.keys(sample).length !== 2 ||
          !nonblank(sample.expected) || bytes(sample.input) > 16384) return
      result.push({ input: sample.input, expected: sample.expected })
    }
    return result
  } catch {
    return
  }
}

export function writeExamples(name: string, rows: Sample[]) {
  const text = JSON.stringify({ format: 'ratchet.examples.v1', tool: name,
    examples: rows.map(({ input, expected }) => ({ input, expected })) }, null, 2) + '\n'
  return readExamples(name, text) ? text : undefined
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
    <div class="case-file">
      ${button('openExamples', null, tr('Open test file'), '', 'quiet')}
      ${button('downloadExamples', null, tr('Download tests'), '', 'quiet')}
      <small>${tr('The file contains inputs and expected outputs. Keep private data local.')}</small>
    </div>
  </details>`
}

const cases = (form: HTMLFormElement) => [...form.querySelectorAll<HTMLElement>('.tool-case')]
const field = (row: HTMLElement, name: string) => required<HTMLTextAreaElement>('.' + name, row)
const values = (item: HTMLElement): Sample => ({ input: field(item, 'given').value, expected: field(item, 'expected').value })

// A captured result is an editable suggestion. Never replace a partial
// example or silently normalize CRLF in the expected output textarea.
export function captureIndex(rows: Sample[], sample: Sample) {
  if (!nonblank(sample.expected) || sample.expected.includes('\r') || rows.length > limit) return -1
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
    out.className = ''
    out.replaceChildren()
    const expected = field(item, 'expected')
    const blank = expected.value.length > 0 && !nonblank(expected.value)
    expected.setAttribute('aria-invalid', String(blank))
    if (blank) {
      out.hidden = false
      out.className = 'mismatch'
      out.textContent = tr('Enter an expected value with at least one non-space character.')
    }
    required<HTMLButtonElement>('[data-act=removeToolCase]', item).hidden = rows.length === 1
  }
  required('.case-total', form).replaceChildren()
  required<HTMLButtonElement>('[data-act=addToolCase]', form).disabled = rows.length >= limit
  const unfinished = !rows.length || rows.some(item => !nonblank(field(item, 'expected').value))
  required<HTMLButtonElement>('[data-act=runToolCases]', form).disabled = unfinished
  required<HTMLButtonElement>('[data-act=downloadExamples]', form).hidden = unfinished
  required<HTMLButtonElement>('[data-act=openExamples]', form).hidden = !vacant(form)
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
  if (!samples.length || samples.length > limit || samples.some(s => !nonblank(s.expected))) return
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
    if (!match) showDifference(out, field(rows[index], 'expected'), output)
  })
  const total = required('.case-total', form)
  total.textContent = tr('Passed') + ' · ' + results.filter(r => r.match).length + ' / ' + results.length
  total.scrollIntoView({ block: 'nearest' })
  return true
}

function vacant(form: HTMLFormElement) {
  const rows = cases(form)
  return rows.length === 1 && !field(rows[0], 'given').value && !field(rows[0], 'expected').value
}

export function exampleFile(form: HTMLFormElement, name: string, save: boolean, active: () => boolean) {
  const report = () => {
    const message = required('.hex-error', form)
    message.textContent = tr('Use a valid JSON test file for this tool, up to 1 MiB.')
    message.scrollIntoView({ block: 'nearest' })
  }
  if (save) {
    const text = writeExamples(name, cases(form).map(values))
    if (!text) return report()
    const link = document.createElement('a')
    link.download = name + '.tests.json'
    link.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }))
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 1000)
    return
  }
  if (!vacant(form)) return
  const picker = document.createElement('input')
  picker.type = 'file'
  picker.accept = '.json,application/json'
  picker.onchange = async () => {
    const file = picker.files?.[0]
    if (!file) return
    let samples
    try {
      if (file.size <= fileLimit)
        samples = readExamples(name, new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()))
    } catch {
      // A file can disappear or contain malformed UTF-8.
    }
    if (!active() || !vacant(form)) return
    if (!samples) return report()
    required('.case-list', form).innerHTML = samples.map(row).join('')
    cases(form).forEach((item, index) => {
      field(item, 'given').value = samples[index].input
      field(item, 'expected').value = samples[index].expected
    })
    form.dispatchEvent(new Event('input'))
    field(cases(form)[0], 'given').focus()
  }
  picker.click()
}
