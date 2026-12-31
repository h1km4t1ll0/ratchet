import { required, errorMessage } from '../dom.js'
import { tr } from '../i18n.js'
import { commandMatches } from '../chat/composer.js'
import { icon } from '../art.js'
import { h } from '../controls.js'
import { tools } from '../ui.js'
import type { Workspace, Action } from './workspace.js'
import { find as $ } from '../dom.js'

function playHex(hex: HTMLElement) {
  const next = { ready: 'dive', dive: 'found', found: 'ready' }[hex.dataset.pose ?? 'ready']
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
    hex.dataset.pose = next
    return
  }
  if (hex.getAnimations().length) return
  // Change pose below the edge of the button, out of sight.
  const jump = [
    { transform: 'translateY(0)', easing: 'ease-out' },
    { transform: 'translateY(-7%)', offset: 0.35, easing: 'ease-in' },
    { transform: 'translateY(105%)' },
  ]
  const drop = hex.animate(jump, { duration: 250, fill: 'forwards' })
  drop.onfinish = () => {
    hex.dataset.pose = next
    drop.cancel()
    hex.animate(jump, { duration: 310, direction: 'reverse' })
  }
}

interface Controls {
  action: Action
  form: (form: HTMLFormElement) => Promise<unknown>
  commandAllowed: (key: string) => boolean
  mcpMatches: (value: string) => string[]
}

export function listen(app: Workspace, { action, form, commandAllowed, mcpMatches }: Controls) {
  const { notice, modal } = app
  document.addEventListener('click', (e) => {
    if (!(e.target instanceof Element)) return
    const b = e.target.closest<HTMLButtonElement>('button[data-act]')
    if ((b?.dataset.act === 'copy' || b?.dataset.act === 'radar') && !e.isTrusted) return
    if (b?.dataset.act === 'hex') return playHex(required('.hex', b))
    if (b?.dataset.act === 'snippet') {
      navigator.clipboard
        .writeText(b.closest('.snippet')?.querySelector('pre')?.textContent ?? '')
        .then(() => notice(tr('Copied')))
      return
    }
    if (b?.dataset.act === 'reveal') b.focus()
    if (b?.dataset.act) action(b.dataset.act, b.dataset.id || '', b).catch((err) => notice(errorMessage(err)))
  })
  document.addEventListener('submit', (e) => {
    e.preventDefault()
    if (e.target instanceof HTMLFormElement && !e.target.closest('[inert]')) form(e.target).catch((err) => notice(errorMessage(err)))
  })
  document.addEventListener('input', (e) => {
    if (!(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) return
    if (e.target.form && e.target.matches('#toolPlan textarea')) {
      const f = e.target.form
      required('.dry-run', f).hidden = true
      required('.hex-error', f).textContent = ''
    }
    if (e.target.name === 'tenant' && e.target.closest('.tenant'))
      required('.tenant summary').textContent = `${tr('Workspace')} · ` + e.target.value
    if (e.target.id === 'skillFilter') {
      const cards = [...document.querySelectorAll<HTMLElement>('.saved-skill')]
      for (const card of cards)
        card.hidden = !commandMatches(required('h3', card).textContent ?? '', e.target.value)
      required('#noSkills').hidden = cards.some(card => !card.hidden)
    }
    if (e.target.id === 'filter')
      for (const x of document.querySelectorAll('.page .item'))
        x.classList.toggle('hide', !x.textContent.toLowerCase().includes(e.target.value.toLowerCase()))
    if (e.target.closest('#compose')) {
      e.target.style.height = 'auto'
      e.target.style.height = Math.max(66, e.target.scrollHeight) + 'px'
      const value = e.target.value
      const aliases = mcpMatches(value)
      const list = required('.tools')
      if (aliases.length) {
        list.innerHTML = aliases.map((alias, n) =>
          `<button role="option" aria-selected="${n === 0}" type="button" data-act="completeMcp" data-id="${h(alias)}"
            data-prefix="${h(value)}">${icon('server', 16)} <code>/mcp ${h(alias)}</code></button>`
        ).join('')
        list.scrollTop = 0
        return
      }
      const term = value.toLowerCase()
      const hits = /^\/[a-z]*$/.test(term)
        ? app.state.config.tools.split(',').filter((k) => commandAllowed(k) && ('/' + k).startsWith(term))
        : []
      const task = app.user.role === 'admin' && term.startsWith('/') && '/task'.startsWith(term)
      list.innerHTML = hits
        .map(
          (k, n) =>
            `<button role="option" aria-selected="${n === 0}" type="button" data-act="insert" data-id="${k}">${icon(tools[k][0], 16)} <code>/${k}</code> ${h(tools[k][1])}</button>`,
        )
        .join('') + (task
          ? `<button role="option" aria-selected="${!hits.length}" type="button" data-act="insert" data-id="task">${icon('route', 16)} <code>/task</code> ${h(tr('Background task'))}</button>`
          : '')
    }
  })
  document.addEventListener('keydown', (e) => {
    if (e.target instanceof Element && e.target.closest('#developPanel:modal')) return
    if (e.key === 'Escape') document.body.classList.remove('open')
    if (!app.user?.authenticated || app.user.role === 'viewer' || modal.open) return
    if ((e.metaKey || e.ctrlKey) && e.code === 'Slash' && !e.isComposing && app.page === 'chat') {
      e.preventDefault()
      const trigger = $<HTMLButtonElement>('[data-act=quickCommands]')
      if (trigger && !trigger.disabled && !app.pending) {
        if (!$('#commandSearch')) trigger.click()
        $<HTMLInputElement>('#commandSearch')?.focus({ preventScroll: true })
      }
      return
    }
    if ((e.metaKey || e.ctrlKey) && e.code === 'KeyK') {
      e.preventDefault()
      action('new').catch((err) => notice(errorMessage(err)))
    }
    if (!(e.target instanceof Element) || e.isComposing) return
    // Holding Enter after completing a command must not submit the new draft.
    if (e.repeat && e.key === 'Enter' && !e.shiftKey && e.target.matches('#compose textarea')) {
      e.preventDefault()
      return
    }
    const selected = $('.tools [aria-selected=true]')
    if (selected && e.target.matches('#compose textarea')) {
      if (e.key === 'Escape') {
        required('.tools').innerHTML = ''
        return
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        const next = e.key === 'ArrowDown' ? selected.nextElementSibling : selected.previousElementSibling
        if (next) {
          selected.ariaSelected = 'false'
          next.ariaSelected = 'true'
          next.scrollIntoView({ block: 'nearest' })
        }
        return
      }
      if (['Enter', 'Tab'].includes(e.key) && !e.shiftKey) {
        e.preventDefault()
        selected.click()
        return
      }
    }
    if (e.target.matches('#compose textarea') && e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault()
      required<HTMLFormElement>('#compose').requestSubmit()
    }
  })
}
