import { icon } from './art.js'
import { h } from './controls.js'
import { tr } from './i18n.js'

const symbols: Record<string, Record<string, string>> = {
  unit: { lines: 'stats', blank: 'stats', nonblank: 'stats', words: 'stats', scalars: 'stats', bytes: 'stats' },
  provider: {
    mlx: 'chip',
    local: 'server',
    openai: 'orbit',
    codex: 'terminal',
    deepseek: 'waves',
    openrouter: 'route',
    relay: 'user',
    offline: 'offline',
  },
  role: { viewer: 'eye', operator: 'terminal', admin: 'shield' },
  module: { '': 'skill', agent: 'model', memory: 'memory', jobs: 'clock', api: 'server', evolve: 'evolve' },
}
let serial = 0

// A chat redraw may remove the entire picker without firing a close event.
// Viewport listeners must not keep a detached form or its credentials alive.
const anchors = new WeakMap<Element, (e: Event) => void>()
function alignMenu(event: Event) {
  const popup = document.querySelector('.choice-menu:popover-open')
  if (popup) anchors.get(popup)?.(event)
}

if (typeof HTMLElement !== 'undefined' && 'showPopover' in HTMLElement.prototype) {
  window.addEventListener('resize', alignMenu)
  window.visualViewport?.addEventListener('resize', alignMenu)
  document.addEventListener('scroll', alignMenu, true)
}

// The select remains the source of truth for forms, validation and async catalog updates.
export function styleChoices(root: ParentNode) {
  if (!HTMLElement.prototype.showPopover) return
  for (const select of root.querySelectorAll<HTMLSelectElement>('select:not(.choice-source):not([multiple])')) enhance(select)
}

function enhance(select: HTMLSelectElement) {
  const id = 'choice-' + ++serial
  const label = select.labels[0]
  const name = label?.firstChild?.textContent?.trim() || select.ariaLabel || select.name
  const field = document.createElement('button')
  field.id = id
  field.type = 'button'
  field.className = 'choice-field'
  field.dataset.choice = select.name
  field.setAttribute('role', 'combobox')
  field.setAttribute('aria-controls', id + '-list')
  const description = select.getAttribute('aria-describedby')
  if (description) field.setAttribute('aria-describedby', description)
  field.ariaExpanded = 'false'
  const popup = document.createElement('div')
  popup.popover = 'auto'
  popup.id = id + '-menu'
  popup.className = 'choice-menu'
  popup.dataset.choice = select.name
  popup.innerHTML = `<div role="listbox" class="choice-list" id="${id}-list" aria-label="${h(name)}"></div>`
  const list = popup.firstElementChild!
  // Keep the popup within its dialog for focus containment, outside the label.
  ;(select.form || select.closest('dialog') || document.body).append(popup)
  field.popoverTargetElement = popup
  select.after(field)
  select.classList.add('choice-source')
  if (label) label.htmlFor = id

  function caption(option: HTMLOptionElement) {
    const symbol = select.name === 'intervalMinutes' ? 'clock' : symbols[select.name]?.[option?.value] || 'model'
    return icon(symbol, 18) + '<span>' + h(option?.label) + '</span>'
  }
  function sync() {
    const option = select.selectedOptions[0]
    field.disabled = select.disabled
    field.hidden = select.hidden
    field.ariaLabel = name + ' · ' + (option?.label || '')
    field.innerHTML = caption(option) + (select.disabled ? '' : icon('down', 17))
    if (popup.matches(':popover-open')) popup.hidePopover()
  }
  new MutationObserver(sync).observe(select, {
    childList: true,
    attributes: true,
    attributeFilter: ['disabled', 'hidden'],
  })
  select.addEventListener('change', sync)
  sync()

  let active: Element | null,
    search: HTMLInputElement | null,
    prefix = '',
    typedAt = 0
  function highlight(row: Element | null) {
    active?.classList.remove('current')
    active = row
    const focus = search || field
    if (!active) return focus.removeAttribute('aria-activedescendant')
    active.classList.add('current')
    focus.setAttribute('aria-activedescendant', active.id)
    active.scrollIntoView({ block: 'nearest' })
  }
  function filter() {
    const term = search?.value.trim().toLowerCase() || ''
    const rows = []
    for (const option of select.options) {
      if (option.disabled || !option.label.toLowerCase().includes(term)) continue
      const group = select.name === 'provider' && ['openai', 'relay'].includes(option.value)
      rows.push(
        `<div role="option" class="choice-row${group ? ' divided' : ''}" id="${id}-${option.index}" data-index="${option.index}" aria-selected="${option.selected}">${caption(option)}${option.selected ? icon('check', 17) : ''}</div>`,
      )
    }
    list.innerHTML = rows.join('') || `<div class="choice-empty" role="status">${tr('No matches')}</div>`
    highlight(list.querySelector('[aria-selected=true]') || list.querySelector('[role=option]'))
  }
  function position() {
    const r = field.getBoundingClientRect()
    const viewport = window.visualViewport
    const top = viewport?.offsetTop || 0
    const bottom = top + (viewport?.height || innerHeight)
    const below = bottom - r.bottom - 16
    const above = r.top - top - 16
    const up = below < Math.min(344, select.length * 42 + 32) && above > below
    popup.classList.toggle('above', up)
    popup.style.width = r.width + 'px'
    popup.style.left = r.left + 'px'
    popup.style.top = up ? 'auto' : r.bottom + 6 + 'px'
    popup.style.bottom = up ? innerHeight - r.top + 6 + 'px' : 'auto'
    popup.style.maxHeight = Math.max(86, Math.min(344, up ? above : below)) + 'px'
  }

  popup.addEventListener('beforetoggle', (event) => {
    const open = event.newState === 'open'
    field.ariaExpanded = String(open)
    if (!open) {
      field.removeAttribute('aria-activedescendant')
      search?.parentElement?.remove()
      search = active = null
      list.replaceChildren()
      return
    }
    prefix = ''
    field.focus({ preventScroll: true })
    list.classList.remove('keyboard')
    if (select.name === 'model' && select.length > 8) {
      const hint = h(tr('Search by name'))
      list.insertAdjacentHTML(
        'beforebegin',
        `<div class="choice-filter">${icon('search', 17)}<input type="text" role="combobox" aria-controls="${list.id}" aria-expanded="true" aria-autocomplete="list" aria-label="${hint}" placeholder="${hint}" spellcheck="false" autocomplete="off"></div>`,
      )
      search = popup.querySelector('input')!
      search.oninput = filter
      if (matchMedia('(pointer: fine)').matches) search.autofocus = true
    }
    filter()
    position()
    // A fast click can land during the parent dialog's opening transition.
    for (const animation of field.closest('.quick, dialog, .scroll')?.getAnimations() || []) {
      animation.finished.then(
        () => {
          if (popup.matches(':popover-open')) position()
        },
        () => {},
      )
    }
  })
  anchors.set(popup, (e) => {
    if (e.type === 'scroll' && (!(e.target instanceof Node) || !e.target.contains(field))) return
    if (e.target instanceof Element) {
      const bounds = e.target.getBoundingClientRect()
      const button = field.getBoundingClientRect()
      if (button.bottom < bounds.top || button.top > bounds.bottom) return popup.hidePopover()
    }
    position()
  })
  popup.addEventListener('toggle', () => {
    if (popup.matches(':popover-open')) active?.scrollIntoView({ block: 'nearest' })
  })
  function choose(row: Element) {
    const index = Number(row.getAttribute('data-index'))
    popup.hidePopover()
    field.focus({ preventScroll: true })
    if (select.selectedIndex === index) return
    select.selectedIndex = index
    select.dispatchEvent(new Event('input', { bubbles: true }))
    select.dispatchEvent(new Event('change', { bubbles: true }))
  }
  list.addEventListener('pointermove', () => list.classList.remove('keyboard'))
  list.addEventListener('click', (e) => {
    if (!(e.target instanceof Element)) return
    const row = e.target.closest('[role=option]')
    if (row) choose(row)
  })
  function navigate(e: KeyboardEvent) {
    if (e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return
    const key = e.key
    const open = popup.matches(':popover-open')
    if (key === 'Tab' || key === 'Escape') {
      if (!open) return
      if (key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
      }
      popup.hidePopover()
      field.focus({ preventScroll: true })
      return
    }
    const typing = key.length === 1 && key !== ' '
    if (e.target === search && (typing || [' ', 'Home', 'End'].includes(key))) return
    if (!typing && !['ArrowUp', 'ArrowDown', 'Home', 'End', 'Enter', ' '].includes(key)) return
    e.preventDefault()
    if (!open) {
      popup.showPopover()
      if (['Enter', ' ', 'ArrowDown', 'ArrowUp'].includes(key)) return
    }
    list.classList.add('keyboard')
    if (key === 'Enter' || key === ' ') {
      if (active) choose(active)
    } else if (typing && search) {
      search.focus()
      search.value += key
      filter()
    } else if (typing) {
      prefix = (e.timeStamp - typedAt < 700 ? prefix : '') + key.toLowerCase()
      typedAt = e.timeStamp
      const match = [...list.children].find((row) => row.textContent?.toLowerCase().startsWith(prefix))
      if (match) highlight(match)
    } else if (key === 'Home') highlight(list.querySelector('[role=option]'))
    else if (key === 'End') highlight(list.querySelector('[role=option]:last-child'))
    else if (active)
      highlight((key === 'ArrowDown' ? active.nextElementSibling : active.previousElementSibling) || active)
  }
  field.addEventListener('keydown', navigate)
  popup.addEventListener('keydown', navigate)
}
