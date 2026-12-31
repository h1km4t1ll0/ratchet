import { icon } from '../art.js'
import { h } from '../controls.js'
import { required } from '../dom.js'
import { tr } from '../i18n.js'
import type { PersonalSuggestions, User } from '../types.js'
import type { Workspace } from './workspace.js'

type Request = { action: 'read' } | { action: 'enable' | 'reset', revision: string } |
  { action: 'vote', revision: string, item: number, useful: boolean }

// Stable item IDs cross the wire. The text belongs to this language and never leaves the dialog.
function starters() {
  return [
    { glyph: 'clock', title: tr('Plan my day'),
      text: tr('Help me plan today. Ask about my priorities and how much time I have.') },
    { glyph: 'send', title: tr('Follow up'),
      text: tr('Help me write a short follow-up. Ask who it’s for and what I need.') },
    { glyph: 'table', title: tr('Compare options'),
      text: tr('Help me compare my options. Ask what matters most to me.') },
    { glyph: 'route', title: tr('Review a decision'),
      text: tr('Help me check a decision. Ask what I chose and which risks I considered.') },
  ]
}

function valid(result: PersonalSuggestions, request: Request) {
  const profile = result?.profile
  if (!profile || typeof profile.enabled !== 'boolean' || typeof profile.revision !== 'string' ||
      !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(profile.revision) ||
      !Array.isArray(profile.counts) || profile.counts.length !== 4 ||
      !profile.counts.every(pair => Array.isArray(pair) && pair.length === 2 &&
        pair.every(n => Number.isInteger(n) && n >= 0 && n <= 255 && (profile.enabled || n === 0)))) return false
  if (request.action !== 'read' &&
      (profile.revision === request.revision || profile.enabled !== (request.action !== 'reset'))) return false
  const { order } = result
  return Array.isArray(order) && order.length === (profile.enabled ? 4 : 0) &&
    new Set(order).size === order.length && order.every(id => Number.isInteger(id) && id >= 0 && id < 4)
}

const privacy = () => `<div class="personal-privacy">${icon('shield', 18)}
  <p>${h(tr('Only your private votes rank these four prompts. Hex won’t read your chats, call a model or change anything for your team.'))}</p></div>`

function vote(label: string, kind: string, count: number) {
  return `<button type="button" data-vote="${kind}" aria-label="${h(label)}"${count >= 255 ? ' disabled' : ''}>
    ${icon(kind === 'useful' ? 'plus' : 'minus', 15)}<span>${h(label)}</span><small>${count}</small></button>`
}

export function personalSuggestions(app: Workspace) {
  const { modal } = app
  const writes = new WeakMap<User, Promise<PersonalSuggestions>>()
  function close() {
    const root = modal.querySelector('#personal')
    if (!root) return
    root.remove()
    modal.close()
  }

  function open(trigger?: HTMLButtonElement) {
    const owner = app.user
    const { username, tenant } = owner
    const hash = location.hash
    const account = () => app.user === owner && owner.authenticated && username === owner.username &&
      tenant === owner.tenant && app.page === 'access' && location.hash === hash &&
      !document.body.classList.contains('locked') && trigger?.isConnected && !trigger.closest('[inert]')
    if (!account() || modal.open) return
    app.dialog(tr('Personal suggestions'), '<section id="personal"></section>')
    const root = required('#personal', modal)
    const active = () => account() && modal.open && modal.contains(root) && root.isConnected
    modal.addEventListener('close', () => { if (!modal.open) root.remove() }, { once: true })
    const prompts = starters()
    let busy = false
    function bind(selector: string, click: () => void, parent: ParentNode = root) {
      const button = required<HTMLButtonElement>(selector, parent)
      button.onclick = event => {
        if (event.isTrusted && event.detail <= 1 && !busy && !button.disabled && active() && root.contains(button)) click()
      }
      return button
    }

    async function update(request: Request) {
      if (busy || !active()) return
      busy = true
      root.setAttribute('aria-busy', 'true')
      if (request.action === 'read') {
        root.innerHTML = `<p role="status">${h(tr('Loading…'))}</p>`
      } else {
        for (const control of root.querySelectorAll('button')) control.disabled = true
      }
      try {
        // A quick close and reopen waits for the previous write, then reads
        // fresh state. A lost response must never submit a second vote.
        const previous = writes.get(owner)
        if (previous) await previous.catch(() => {})
        if (!active()) return
        const response = app.api('personal', { ...request, expected: { tenant, username } })
        if (request.action !== 'read') writes.set(owner, response)
        const result = await response.finally(() => {
          if (writes.get(owner) === response) writes.delete(owner)
        })
        if (!active()) return
        if (!valid(result, request)) throw Error()
        show(result)
        if (request.action !== 'read') app.notice(tr('Saved'))
        if (request.action === 'vote') {
          const item = required(`[data-item="${request.item}"]`, root)
          const vote = required<HTMLButtonElement>(`[data-vote="${request.useful ? 'useful' : 'less'}"]`, item)
          item.classList.add('personal-saved')
          vote.focus({ preventScroll: true })
          item.scrollIntoView({ block: 'nearest' })
        }
      } catch {
        if (!active()) return
        root.innerHTML = `<p role="alert">${h(tr('Couldn’t confirm your preferences. Refresh to check them.'))}</p>
          <button type="button" class="secondary" data-refresh>${icon('refresh')}${h(tr('Refresh'))}</button>`
        bind('[data-refresh]', () => update({ action: 'read' }))
      } finally {
        busy = false
        if (active()) root.removeAttribute('aria-busy')
      }
    }

    async function copy(value: HTMLElement, prompt: string) {
      if (value.textContent !== prompt) return
      const visible = () => active() && root.contains(value) && value.textContent === prompt
      try {
        await navigator.clipboard.writeText(prompt)
        if (visible()) app.notice(tr('Copied'))
      } catch {
        if (!visible()) return
        const range = document.createRange()
        range.selectNodeContents(value)
        const selection = window.getSelection()
        selection?.removeAllRanges()
        selection?.addRange(range)
        app.notice(tr('Copy the selected result manually.'))
      }
    }

    function show(result: PersonalSuggestions) {
      const { profile, order } = result
      const { revision } = profile
      if (!profile.enabled) {
        root.innerHTML = `${privacy()}<ul class="personal-preview">${prompts.map(p =>
          `<li>${icon(p.glyph, 16)}${h(p.title)}</li>`).join('')}</ul>
          <button type="button" class="primary" data-enable>${h(tr('Enable'))}</button>`
        bind('[data-enable]', () => update({ action: 'enable', revision }))
        return
      }

      root.innerHTML = `${privacy()}<ol>${order.map(id => {
        const { glyph, title, text } = prompts[id]
        const [useful, less] = profile.counts[id]
        return `<li data-item="${id}">
          <h3>${icon(glyph, 16)}${h(title)}</h3>
          <p>${h(text)}</p>
          <div class="personal-controls" role="group" aria-label="${h(title)}">
            ${vote(tr('Useful'), 'useful', useful)}${vote(tr('Less relevant'), 'less', less)}
            <button type="button" data-copy title="${h(tr('Copy'))}" aria-label="${h(tr('Copy'))}">
              ${icon('copy', 15)}<span>${h(tr('Copy'))}</span>
            </button>
          </div>
        </li>`
      }).join('')}</ol>
        <button type="button" data-reset>${icon('trash', 16)}${h(tr('Turn off and erase votes'))}</button>`
      for (const item of order) {
        const row = required(`[data-item="${item}"]`, root)
        bind('[data-copy]', () => copy(required('p', row), prompts[item].text), row)
        for (const useful of [true, false]) {
          bind(`[data-vote="${useful ? 'useful' : 'less'}"]`,
            () => update({ action: 'vote', revision, item, useful }), row)
        }
      }
      bind('[data-reset]', () => {
        root.innerHTML = `<p class="personal-question">${h(tr('Erase all your votes and turn off personal suggestions?'))}</p>
          <div class="personal-confirm">
            <button type="button" class="secondary" data-cancel>${h(tr('Cancel'))}</button>
            <button type="button" class="secondary danger" data-confirm>${icon('trash', 16)}${h(tr('Turn off and erase votes'))}</button>
          </div>`
        bind('[data-confirm]', () => update({ action: 'reset', revision }))
        bind('[data-cancel]', () => {
          show(result)
          required('[data-reset]', root).focus()
        }).focus()
      })
    }

    void update({ action: 'read' })
  }
  return { open, close }
}
