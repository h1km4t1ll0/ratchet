import { button, h } from '../controls.js'
import { required } from '../dom.js'
import { locale, tr } from '../i18n.js'
import type { EventProfile, Notice } from '../types.js'

const seconds = { weeks: 604800, days: 86400, hours: 3600, minutes: 60, seconds: 1 } as const
type Unit = keyof typeof seconds
function unit(name: string | undefined): name is Unit {
  return typeof name === 'string' && Object.hasOwn(seconds, name)
}

function conversion(name: string) {
  const parts = name.split('_to_')
  const [from, to] = parts
  if (parts.length !== 2 || !unit(from) || !unit(to) || seconds[from] <= seconds[to]) return
  return { from, to }
}

function profileUnits(name: string, calendar: EventProfile) {
  const rule = conversion(name)
  if (!rule || seconds[rule.from] !== calendar.unitMinutes * 60) return
  return rule
}

// The profile exists only for a recognized, installed duration program.
// Show the declared scale without executing an example on the user's behalf.
export function durationRule(name: string, calendar: EventProfile) {
  const rule = profileUnits(name, calendar)
  if (!rule) return
  const label = (unit: Unit, n: number) => new Intl.NumberFormat(locale, {
    style: 'unit', unit: unit.slice(0, -1), unitDisplay: 'long', useGrouping: false, numberingSystem: 'latn',
  }).format(n)
  return label(rule.from, 1) + ' = ' + label(rule.to, seconds[rule.from] / seconds[rule.to])
}

export function checkedDuration(name: string, calendar: EventProfile, input: string,
  result: { proof: string; output: string; localKind?: string }) {
  const rule = profileUnits(name, calendar)
  if (!rule || result.proof !== calendar.proof || result.localKind !== 'decimal' ||
      !/^[0-9]{1,10}$/.test(input) || Number(input) > 4294967295) return
  const factor = seconds[rule.from] / seconds[rule.to]
  if (result.output !== String(Number(input) * factor)) return
  return durationResult(name, result.output)
}

// File and fixed-input reports keep the raw output in the receipt. Label
// only exact multiples possible for this approved u32 conversion. Never
// reconstruct or show the private source quantity, title or filename.
export function durationResult(name: string, output: string) {
  const rule = conversion(name)
  if (!rule || !/^(?:0|[1-9][0-9]{0,15})$/.test(output)) return
  const factor = seconds[rule.from] / seconds[rule.to]
  const value = Number(output)
  if (!Number.isSafeInteger(value) || value % factor || value > 4294967295 * factor) return
  const parts = new Intl.NumberFormat(locale, {
    style: 'unit', unit: rule.to.slice(0, -1), unitDisplay: 'long', useGrouping: false, numberingSystem: 'latn',
  }).formatToParts(value)
  if (!parts.some(p => p.type === 'unit') || !parts.some(p => p.type === 'integer' && p.value === output)) return
  const text = parts.map(p => p.type === 'integer' ? `<span class="pre">${h(p.value)}</span>` : h(p.value))
  return {
    text: parts.map(p => p.value).join(''),
    html: `<div class="report-quantity">${text.join('')}</div>`,
  }
}

// The engine has already recognized the complete program and pinned its
// executable. Independently validate the units and original interval before
// labelling a numeric result. This check can only reject an existing trial.
export function eventAnswer(name: string, calendar: EventProfile, input: string,
  result: { proof: string; output: string; operand?: unknown }) {
  const rule = profileUnits(name, calendar)
  if (!rule || result.proof !== calendar.proof) return
  const { from, to } = rule
  const minutes = Number(input)
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 4294967295 || String(minutes) !== input) return
  const total = minutes * 60
  if (total % seconds[from] !== 0 || result.operand !== String(total / seconds[from])) return
  const value = total / seconds[to]
  if (result.output !== String(value)) return
  return new Intl.NumberFormat(locale, {
    style: 'unit', unit: to.slice(0, -1), unitDisplay: 'long', useGrouping: false,
  }).format(value)
}

export function selectQuantity(value: HTMLElement, notice: Notice) {
  const range = document.createRange()
  range.selectNodeContents(value)
  const selection = window.getSelection()
  selection?.removeAllRanges()
  selection?.addRange(range)
  notice(tr('Copy the selected result manually.'))
}

// Only the visible converted quantity leaves this panel on a deliberate
// click. Never read the clipboard or copy the raw attachment, proof or input.
export function offerEventCopy(output: HTMLElement, answer: string, current: () => boolean, notice: Notice) {
  output.innerHTML = `<div class="event-answer row"><strong class="grow">${h(answer)}</strong>${button('copyEventResult', 'copy', tr('Copy'), '', 'quiet', tr('Copy') + ' · ' + answer)}</div>`
  const copy = required<HTMLButtonElement>('[data-act=copyEventResult]', output)
  const value = required('.event-answer strong', output)
  const fresh = () => copy.isConnected && value.isConnected && value.textContent === answer && current()
  copy.onclick = async event => {
    event.stopPropagation()
    if (!event.isTrusted || !fresh() || copy.disabled) return
    copy.disabled = true
    try {
      await navigator.clipboard.writeText(answer)
      if (fresh()) notice(tr('Copied'))
    } catch {
      if (!fresh()) return
      selectQuantity(value, notice)
    } finally {
      if (copy.isConnected) copy.disabled = false
    }
  }
}
