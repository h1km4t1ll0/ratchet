import { button, h } from '../controls.js'
import { required } from '../dom.js'
import { tr } from '../i18n.js'
import type { Notice } from '../types.js'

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
