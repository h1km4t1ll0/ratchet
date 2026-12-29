import type { Mission } from '../types.js'
import { icon } from '../art.js'
import { h } from '../controls.js'
import { find, required } from '../dom.js'
import { tr } from '../i18n.js'
import { changedFiles } from './develop-status.js'

export function patchSummary(m: Mission) {
  const rows = changedFiles(m)
  if (!rows.length) return ''
  const counts = (add: number, remove: number) => `<b class="good">+${add}</b><b class="danger">−${remove}</b>`
  const added = rows.reduce((sum, row) => sum + row.added, 0)
  const removed = rows.reduce((sum, row) => sum + row.removed, 0)
  const summary = `<span>${icon('edit', 15)}${h(tr('Changed files'))} · ${rows.length}</span>${counts(added, removed)}`
  if (m.files.length === 1) return `<div class="develop-stats">${summary}</div>`
  return `<details class="develop-stats"><summary>${summary}</summary>
    ${rows.map(row => `<div><code>${h(row.path)}</code>${counts(row.added, row.removed)}</div>`).join('')}</details>`
}

export function headline({ stage, task, checkStage, recheck, focused }: Mission) {
  if (stage === 'ready') return tr('Rattle checks passed')
  if (stage === 'stopped') return tr('Stopped')
  if (stage === 'stopping') return tr('Stopping…')
  if (stage === 'starting' && recheck) return tr('Verifying…')
  if (stage === 'applying') return tr('Preparing the patch')
  if (stage === 'verifying') {
    if (focused && (checkStage === 'proof' || checkStage === 'tests')) return tr('Checking the change')
    if (checkStage === 'proof') return tr('Rattle proof and verdict')
    if (checkStage === 'tests') return tr('Offline engine tests')
    if (checkStage === 'interface') return tr('Exporting Rattle interfaces')
    if (checkStage === 'setup') return tr('Preparing Rattle inputs')
    if (checkStage === 'prepare') return tr('Preparing the patch')
    return tr('Checking the change')
  }
  if (stage === 'starting' || !task) return tr('Preparing the mission')
  if (focused && task.reviewState === 'checking' && !task.workerCalls?.[4]) return tr('Checking the change')
  if (task.reviewState === 'checking') return tr('Reviewing the change')
  if (task.reviewState === 'repairing') return tr('Model review · Correction')
  if (focused) return tr('Preparing the patch')
  if (task.completed === 1 && task.partner === 3) return tr('Source researcher') + ' + ' + tr('Boundary researcher')
  return [tr('Planner'), tr('Source researcher'), tr('Boundary researcher'), tr('Implementer'), tr('Preparing the patch')][task.completed]
}

// Move the existing watch node between layouts. Resizing must never create
// a second status loop, replace a disclosure, submit a form or cancel a run.
export function developmentPanel(modal: HTMLDialogElement, dismissed: () => void, entry: () => void) {
  const narrow = matchMedia('(max-width: 1099px)')
  let panel: HTMLDialogElement | undefined
  let onDismiss: (() => void) | undefined
  let compact: HTMLElement | undefined
  let label = ''
  let offset = 0

  function removeBar() {
    compact?.remove()
    compact = undefined
  }

  function close(restore = false) {
    if (!panel) return
    const old = panel
    panel = undefined
    // Only the user's Close, Escape or backdrop action consumes a pending
    // invitation. Session expiry and navigation must preserve the URL.
    if (restore) onDismiss?.()
    onDismiss = undefined
    removeBar()
    label = ''
    old.close()
    const toast = old.querySelector('#toast')
    if (toast) document.body.append(toast)
    old.remove()
    dismissed()
    if (restore && !modal.open) find('#compose textarea')?.focus({ preventScroll: true })
  }

  function position() {
    if (!panel || !panel.isConnected) return close()
    if (compact) return
    const overlay = narrow.matches || panel.hasAttribute('data-expanded')
    if (panel.open && panel.matches(':modal') === overlay) return
    // A separate approval dialog takes precedence over a responsive sheet.
    if (modal.open) return close()
    const root = required('#develop', panel)
    const focus = panel.querySelector<HTMLElement>(':focus')
    const scroll = root.scrollTop
    if (panel.open) panel.close()
    if (overlay) panel.showModal()
    else panel.show()
    focus?.focus({ preventScroll: true })
    root.scrollTop = scroll
  }
  narrow.addEventListener('change', position)

  function review() {
    if (!panel?.querySelector('.develop-diff, .develop-pr')) return
    required('[data-expand]', panel).hidden = false
  }

  function reviewControls(dialog: HTMLDialogElement, root: HTMLElement) {
    const button = required<HTMLButtonElement>('[data-expand]', dialog)
    const label = (expanded: boolean) => {
      button.title = tr(expanded ? 'Exit expanded view' : 'Expand review')
      button.setAttribute('aria-label', button.title)
      button.innerHTML = icon(expanded ? 'shrink' : 'expand', 18)
    }
    label(false)
    let restore: (() => void) | undefined
    let active: HTMLDetailsElement | undefined
    function remember({ target }: Event) {
      if (target instanceof Element) active = target.closest<HTMLDetailsElement>('.develop-diff, .develop-pr') ?? active
    }
    root.addEventListener('focusin', remember)
    root.addEventListener('click', remember)
    function back() {
      if (!restore) return close(true)
      restore()
      restore = undefined
    }
    button.onclick = () => {
      if (restore) return back()
      const items = Array.from(root.querySelectorAll<HTMLDetailsElement>('.develop-diff, .develop-pr'))
      if (!items.length || panel !== dialog) return
      const scroll = root.scrollTop
      const offsets = Array.from(root.querySelectorAll<HTMLElement>('pre, [role=region]'), el => [el, el.scrollTop] as const)
      const opened = items.filter(item => item.open)
      const bounds = root.getBoundingClientRect()
      const visible = opened.filter(item => {
        const box = item.getBoundingClientRect()
        return box.top < bounds.bottom && box.bottom > bounds.top
      })
      const target = visible.find(item => item === active) ?? visible[0] ?? opened[0]
      if (!target) items[0].open = true
      dialog.setAttribute('data-expanded', '')
      label(true)
      position()
      root.scrollTop = 0
      if (target && target !== items[0]) target.scrollIntoView({ block: 'start' })
      restore = () => {
        dialog.removeAttribute('data-expanded')
        label(false)
        if (!target) items[0].open = false
        position()
        root.scrollTop = scroll
        for (const [el, offset] of offsets) el.scrollTop = offset
        button.focus({ preventScroll: true })
      }
    }
    return back
  }

  function focus() {
    if (compact && panel?.isConnected && !modal.open) {
      removeBar()
      position()
      required('#develop', panel).scrollTop = offset
      entry()
    }
    if (!panel?.isConnected || !panel.open) return false
    required('[data-dismiss]', panel).focus({ preventScroll: true })
    return true
  }

  // The original dialog still owns the timeline, disclosures and pending
  // request. The compact view only mirrors its label and elapsed time.
  function activity(text: string, running: boolean, passed = false) {
    label = text
    if (panel) required('[data-minimize]', panel).hidden = !running
    if (!compact) return
    const caption = required('strong', compact)
    if (caption.textContent !== text) caption.textContent = text
    compact.toggleAttribute('data-passed', passed)
    required('.hex', compact).dataset.pose = passed ? 'found' : 'ready'
  }

  function clock() {
    if (!panel || !compact) return
    const sample = required<HTMLTimeElement>('.develop-bar time', panel)
    const time = required<HTMLTimeElement>('time', compact)
    time.hidden = sample.hidden
    time.dateTime = sample.dateTime
    time.textContent = sample.textContent
  }

  function minimize() {
    const composer = find('#compose')
    if (!composer || !panel?.open || modal.open || compact || !label || panel.hasAttribute('data-expanded')) return
    offset = required('#develop', panel).scrollTop
    panel.close()
    const toast = panel.querySelector('#toast')
    if (toast) document.body.append(toast)
    compact = document.createElement('div')
    compact.className = 'develop-mini'
    compact.innerHTML = `<button type="button" aria-haspopup="dialog" aria-labelledby="miniLabel miniStatus">
        <span class="hex" aria-hidden="true" data-pose="ready"></span>
        <span id="miniLabel" hidden>Hex · ${h(tr('Show progress'))}</span>
        <strong id="miniStatus" aria-live="polite"></strong><time hidden></time>${icon('expand', 15)}
      </button>
      <button type="button" aria-label="${h(tr('Close'))}">${icon('close', 16)}</button>`
    const [restore, dismiss] = compact.querySelectorAll('button')
    restore.onclick = event => {
      if (event.isTrusted && restore.isConnected && !modal.open && !restore.closest('[inert]')) focus()
    }
    dismiss.onclick = event => {
      if (event.isTrusted && dismiss.isConnected && !modal.open && !dismiss.closest('[inert]')) close(true)
    }
    activity(label, true)
    clock()
    const feed = required('#feed')
    const pinned = feed.scrollHeight - feed.clientHeight - feed.scrollTop <= 2
    composer.prepend(compact)
    entry()
    if (pinned) feed.scrollTop = feed.scrollHeight
    required('textarea', composer).focus({ preventScroll: true })
  }

  // Only advance when the worker publishes a snapshot. Keep the clock
  // outside the live region so a heartbeat never replaces an active step.
  function elapsed(seconds?: number) {
    if (!panel) return
    const time = required<HTMLTimeElement>('.develop-bar time', panel)
    if (seconds == null || !Number.isInteger(seconds) || seconds < 0 || seconds > 0xffffffff) {
      time.hidden = true
      time.textContent = ''
      time.removeAttribute('datetime')
      return clock()
    }
    const duration = 'PT' + seconds + 'S'
    if (time.dateTime === duration) return
    const pad = (part: number) => String(part).padStart(2, '0')
    const hours = Math.floor(seconds / 3600)
    time.dateTime = duration
    time.textContent = (hours ? hours + ':' : '') + pad(Math.floor(seconds / 60) % 60) + ':' + pad(seconds % 60)
    time.hidden = false
    clock()
  }

  function dock(root: HTMLElement, dismiss?: () => void) {
    if (panel?.contains(root)) return
    close()
    onDismiss = dismiss
    if (modal.contains(root)) modal.close()
    panel = document.createElement('dialog')
    panel.id = 'developPanel'
    panel.setAttribute('aria-labelledby', 'developTitle')
    panel.innerHTML = `<header class="develop-bar">
      <span class="hex" data-pose="ready" aria-hidden="true"></span>
      <h2 id="developTitle">${h(tr('Develop with Hex'))}</h2>
      <time hidden title="${h(tr('Elapsed time'))}"></time>
      <button type="button" data-minimize hidden title="${h(tr('Keep watching in chat'))}"
        aria-label="${h(tr('Keep watching in chat'))}">${icon('minus', 18)}</button>
      <button type="button" data-expand hidden></button>
      <button type="button" data-dismiss aria-label="${h(tr('Close'))}">${icon('close', 18)}</button>
    </header>`
    required('[data-dismiss]', panel).onclick = () => close(true)
    const mini = required('[data-minimize]', panel)
    mini.onclick = event => {
      if (event.isTrusted && mini.isConnected && !mini.hidden) minimize()
    }
    const back = reviewControls(panel, root)
    panel.oncancel = event => { event.preventDefault(); back() }
    panel.onkeydown = event => {
      if (event.key === 'Escape' && !event.isComposing && !event.defaultPrevented) {
        event.preventDefault()
        if (!event.repeat) back()
      }
    }
    panel.onclick = event => {
      if (!panel || event.target !== panel || !panel.matches(':modal')) return
      const r = panel.getBoundingClientRect()
      if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom)
        back()
    }
    panel.append(root)
    required('#view').append(panel)
    position()
  }
  const contains = (root: HTMLElement) => !!panel?.isConnected && (panel.open || !!compact?.isConnected) && panel.contains(root)
  return { dock, focus, contains, close, elapsed, review, activity }
}
