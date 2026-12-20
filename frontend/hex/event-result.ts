import { button, h } from '../controls.js'
import { required } from '../dom.js'
import { locale, tr } from '../i18n.js'
import type { EventProfile, Notice } from '../types.js'

const seconds = { weeks: 604800, days: 86400, hours: 3600, minutes: 60, seconds: 1 } as const
type Unit = keyof typeof seconds
function unit(name: string | undefined): name is Unit {
  return typeof name === 'string' && Object.hasOwn(seconds, name)
}

// The engine has already recognized the complete program and pinned its
// executable. Independently validate the units and original interval before
// labelling a numeric result. This check can only reject an existing trial.
export function eventAnswer(name: string, calendar: EventProfile, input: string,
  result: { proof: string; output: string; operand?: unknown }) {
  const parts = name.split('_to_')
  const [from, to] = parts
  if (parts.length !== 2 || !unit(from) || !unit(to) || seconds[from] <= seconds[to] ||
      seconds[from] !== calendar.unitMinutes * 60 || result.proof !== calendar.proof) return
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
      const range = document.createRange()
      range.selectNodeContents(value)
      const selection = window.getSelection()
      selection?.removeAllRanges()
      selection?.addRange(range)
      notice(tr('Copy the selected result manually.'))
    } finally {
      if (copy.isConnected) copy.disabled = false
    }
  }
}
