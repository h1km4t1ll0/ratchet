import { icon } from '../art.js'
import { h } from '../controls.js'
import { find, required } from '../dom.js'
import { tr } from '../i18n.js'

// Move the existing watch node between layouts. Resizing must never create
// a second status loop, replace a disclosure, submit a form or cancel a run.
export function developmentPanel(modal: HTMLDialogElement, dismissed: () => void) {
  const narrow = matchMedia('(max-width: 1099px)')
  let panel: HTMLDialogElement | undefined

  function close(restore = false) {
    if (!panel) return
    const old = panel
    panel = undefined
    old.close()
    const toast = old.querySelector('#toast')
    if (toast) document.body.append(toast)
    old.remove()
    dismissed()
    if (restore && !modal.open) find('#compose textarea')?.focus({ preventScroll: true })
  }

  function position() {
    if (!panel || !panel.isConnected) return close()
    if (panel.open && panel.matches(':modal') === narrow.matches) return
    // A separate approval dialog takes precedence over a responsive sheet.
    if (modal.open) return close()
    const root = required('#develop', panel)
    const focus = panel.querySelector<HTMLElement>(':focus')
    const scroll = root.scrollTop
    if (panel.open) panel.close()
    if (narrow.matches) panel.showModal()
    else panel.show()
    focus?.focus({ preventScroll: true })
    root.scrollTop = scroll
  }
  narrow.addEventListener('change', position)

  function focus() {
    if (!panel?.isConnected || !panel.open) return false
    required('[data-dismiss]', panel).focus({ preventScroll: true })
    return true
  }

  function dock(root: HTMLElement) {
    if (panel?.contains(root)) return
    close()
    if (modal.contains(root)) modal.close()
    panel = document.createElement('dialog')
    panel.id = 'developPanel'
    panel.setAttribute('aria-labelledby', 'developTitle')
    panel.innerHTML = `<header class="develop-bar">
      <span class="hex" data-pose="ready" aria-hidden="true"></span>
      <h2 id="developTitle">${h(tr('Develop with Hex'))}</h2>
      <button type="button" data-dismiss aria-label="${h(tr('Close'))}">${icon('close', 18)}</button>
    </header>`
    required('[data-dismiss]', panel).onclick = () => close(true)
    panel.oncancel = event => { event.preventDefault(); close(true) }
    panel.onkeydown = event => {
      if (event.key === 'Escape' && !event.isComposing && !event.defaultPrevented) {
        event.preventDefault()
        close(true)
      }
    }
    panel.onclick = event => {
      if (!panel || event.target !== panel || !panel.matches(':modal')) return
      const r = panel.getBoundingClientRect()
      if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom)
        close(true)
    }
    panel.append(root)
    required('#view').append(panel)
    position()
  }
  const contains = (root: HTMLElement) => !!panel?.isConnected && panel.open && panel.contains(root)
  return { dock, focus, contains, close }
}
