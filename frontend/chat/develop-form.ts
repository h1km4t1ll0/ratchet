import type { DevelopmentInfo } from '../types.js'
import { locale, tr } from '../i18n.js'
import { icon } from '../art.js'
import { h } from '../controls.js'
import { required } from '../dom.js'

export function pinned(base: string) {
  return `<div class="develop-pin">${tr('Pinned revision')}<code>${h(base)}</code></div>`
}

function choices(info: DevelopmentInfo, restored: boolean) {
  const files = info.files.map(path => `<label><input type="checkbox" autocomplete="off"><code>${h(path)}</code></label>`)
  return `<label>${tr('What should change?')}<textarea rows="3" autocomplete="off" aria-describedby="goalSize goalError"></textarea></label>
    <div class="develop-size">
      <span id="goalError" role="alert"></span><span id="goalSize"></span>
    </div>
    ${restored ? `<p class="develop-confirm">${h(tr('Review the files again before starting.'))}</p>` : ''}
    <fieldset><legend>${tr('Allowed files')}</legend><div>${files.join('')}</div></fieldset>
    ${pinned(info.base)}
    <div id="developConsent">
      <p>${icon('send', 16)}${tr('Codex receives only your goal and the files you select. Up to 16 model calls.')}</p>
      <p>${icon('shield', 16)}${tr('Hex runs full checks on a private draft. Your checkout stays unchanged.')}</p>
      ${info.lowMemory === true ? `<p class="develop-memory">${tr('Docker has less than 3 GiB of memory. A Rattle proof may fail after you spend Codex calls. Consider increasing Docker memory first.')}</p>` : ''}
    </div>
    <div class="develop-actions"><button type="button" class="primary" aria-describedby="developConsent" disabled>
      ${icon('play', 16)}${tr('Start mission')}</button></div>`
}

// Measure the trimmed goal sent to the Rattle engine, including multibyte
// characters. Re-read all fields on submit, even after a valid input event.
export function missionForm(root: HTMLElement, info: DevelopmentInfo, draft: string, edited?: string) {
  root.innerHTML = choices(info, edited !== undefined)
  const goal = required<HTMLTextAreaElement>('textarea', root)
  const boxes = [...root.querySelectorAll<HTMLInputElement>('input')]
  const start = required<HTMLButtonElement>('.primary', root)
  const size = required('#goalSize', root)
  const error = required('#goalError', root)
  const limit = 4096
  const encoder = new TextEncoder()
  goal.value = edited ?? draft

  function selection() {
    const text = goal.value.trim()
    const bytes = encoder.encode(text).length
    const excess = bytes > limit
    const files = info.files.filter((_, n) => boxes[n].checked)
    size.textContent = bytes.toLocaleString(locale) + ' / ' + limit.toLocaleString(locale) + ' ' + tr('UTF-8 bytes')
    goal.setAttribute('aria-invalid', String(excess))
    const message = excess ? tr('Shorten the goal to 4,096 bytes.') : ''
    if (error.textContent !== message) error.textContent = message
    start.disabled = excess || !text || !files.length
    return start.disabled ? undefined : { run: info.token, base: info.base, goal: text, files }
  }
  goal.oninput = selection
  for (const box of boxes) box.onchange = selection
  selection()
  if (!matchMedia('(pointer: coarse)').matches) goal.focus({ preventScroll: true })
  return { start, goal, selection }
}
