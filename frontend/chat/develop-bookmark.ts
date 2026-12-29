import type { Workspace } from '../app/workspace.js'
import type { User } from '../types.js'
import { icon } from '../art.js'
import { h } from '../controls.js'
import { find, required } from '../dom.js'
import { tr } from '../i18n.js'
import { selectQuantity } from '../hex/event-result.js'

const key = 'ratchet.development'
const name = (id: string) => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(id)
export const runId = (id: string) => typeof id === 'string' && /^[a-f0-9]{32}$/.test(id)
type Target = { id: string; run: string }

// A link names a result. It carries neither the control ID used to stop
// a mission nor any of its content. The host still authorizes each read.
export async function missionDigest(tenant: string, id: string, run: string) {
  if (!name(id) || !name(tenant) || !runId(run) || !crypto.subtle) return
  const bytes = new TextEncoder().encode(JSON.stringify(['ratchet.hex/1', tenant, id, run]))
  try {
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
    return Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('')
  } catch { return }
}

export async function offerMissionLink(root: HTMLElement, app: Workspace, run: string, active: () => boolean) {
  const pin = required('.develop-pin', root)
  const { chatId, user } = app
  const digest = await missionDigest(user.tenant, chatId, run)
  if (!digest || !active() || !root.contains(pin)) return
  const link = new URL('#/chats/' + chatId + '/hex/' + digest, location.origin + location.pathname).href
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'quiet'
  button.innerHTML = icon('link', 16) + h(tr('Copy link'))
  const fallback = document.createElement('code')
  fallback.hidden = true
  pin.append(button)
  const current = () => active() && app.user === user && root.contains(button) && !!button.closest('details[open]')
  button.onclick = async event => {
    if (!event.isTrusted || !current()) return
    try {
      await navigator.clipboard.writeText(link)
      if (current()) app.notice(tr('Link copied'))
    } catch {
      if (!current()) return
      pin.append(fallback)
      fallback.hidden = false
      fallback.textContent = link
      selectQuantity(fallback, app.notice)
    }
  }
}

// A dialog-only mission need not create a saved conversation. The tab
// remembers how to reach it, never its contents or any approval.
function serialize(user: User, { id, run }: Target) {
  const { tenant, username } = user
  if (user.authenticated === true && user.role === 'admin' && name(tenant) && name(username) && name(id) && runId(run))
    return JSON.stringify({ id, run, tenant, username })
  return undefined
}

export function missionBookmark(app: Workspace, readOnly: () => boolean, open: (expected: string) => void) {
  let owner: User | undefined
  let latest: Target | undefined
  let live: (Target & { title: string; scope: string }) | undefined

  // These links only reveal existing controls in the open mission. They
  // cannot poll the host, start a new mission or grant any approval.
  function sections(actions: HTMLElement, current?: Target) {
    const root = current && find('#developPanel[open] #develop')
    actions.toggleAttribute('data-mission', !!root)
    const links = [
      ['usage', '.hex-usage', 'stats'],
      ['diff', '.develop-diff', 'edit'],
      ['pr', '.develop-pr', 'log'],
    ] as const
    for (const [jump, selector, glyph] of links) {
      const old = actions.querySelector<HTMLButtonElement>(`[data-jump="${jump}"]`)
      const section = root?.querySelector<HTMLDetailsElement>(selector)
      if (!current || !section || section.hidden) {
        old?.remove()
        continue
      }
      const label = jump === 'usage' ? (section.hasAttribute('data-workers') ? tr('Reported tokens') : tr('Usage by phase'))
        : jump === 'diff' ? tr('View diff') : tr('PR draft')
      const link = old ?? document.createElement('button')
      if (!old) {
        link.type = 'button'
        link.dataset.jump = jump
        link.innerHTML = icon(glyph, 16) + '<strong></strong>'
        actions.append(link)
      }
      const text = required('strong', link)
      if (text.textContent !== label) text.textContent = label
      link.onclick = () => {
        if (owner !== app.user || app.user.role !== 'admin' || readOnly() || app.page !== 'chat' ||
            app.chatId !== current.id || live?.run !== current.run || !link.isConnected ||
            section.hidden || !section.closest('#developPanel[open]')) return
        const summary = required('summary', section)
        section.open = true
        summary.focus({ preventScroll: true })
        summary.scrollIntoView({ block: 'center' })
      }
    }
  }

  function threadEntry(available: boolean) {
    const button = find('#compose .develop-return')
    const feed = find('#feed')
    if (!available || !feed?.querySelector('.thread') || find('#developPanel[open]')) {
      button?.remove()
      return
    }
    if (button) return
    const pinned = feed.scrollHeight - feed.clientHeight - feed.scrollTop <= 2
    find('#compose')?.insertAdjacentHTML('afterbegin',
      `<button class="develop-return" type="button" data-act="showDevelopment" aria-haspopup="dialog">
        <span class="hex" aria-hidden="true" data-pose="ready"></span>
        <span>Hex</span>${h(tr('Show progress'))}${icon('right', 16)}
      </button>`)
    if (pinned) feed.scrollTop = feed.scrollHeight
  }

  // Only an open panel has live information. A bookmark can offer a
  // status lookup, never restore a phase or assume a run is still active.
  function entry() {
    const actions = find('#feed .suggestions .code-actions')
    const allowed = owner && owner === app.user && owner.authenticated && owner.role === 'admin' &&
      app.page === 'chat' && !readOnly()
    const resume = allowed && latest?.id === app.chatId ? latest : undefined
    threadEntry(!!resume && !actions)
    if (!actions) return
    const current = resume && live?.id === resume.id && live.run === resume.run ? live : undefined
    const title = required('#feed .greeting h1')
    const subtitle = required('#feed .greeting p')
    if (current) {
      if (!subtitle.classList.contains('develop-source')) {
        title.dataset.welcome = title.textContent ?? ''
        subtitle.dataset.welcome = subtitle.textContent ?? ''
      }
      if (title.textContent !== current.title) title.textContent = current.title
      if (subtitle.textContent !== current.scope) subtitle.textContent = current.scope
      subtitle.classList.add('develop-source')
    } else if (subtitle.classList.contains('develop-source')) {
      title.textContent = title.dataset.welcome ?? ''
      subtitle.textContent = subtitle.dataset.welcome ?? ''
      delete title.dataset.welcome
      delete subtitle.dataset.welcome
      subtitle.classList.remove('develop-source')
    }
    sections(actions, current)
    const action = resume ? 'showDevelopment' : 'develop'
    const button = actions.querySelector<HTMLButtonElement>('.develop-entry')
    if (allowed && button?.dataset.act === action) return
    button?.remove()
    if (!allowed) return
    const name = resume ? tr('Show progress') : tr('Develop with Hex')
    const hint = resume ? tr('Hex development') : tr('Draft a Rattle change with Codex.')
    actions.insertAdjacentHTML('afterbegin', `<button type="button" class="develop-entry" data-act="${action}">
      ${icon(resume ? 'route' : 'terminal', 20)}
      <span><strong>${h(name)}</strong><small>${h(hint)}</small></span>${icon('right', 17)}
    </button>`)
  }

  function present(sample?: typeof live) {
    live = sample
    entry()
  }

  function forget(id?: string, run?: string) {
    if (id && (latest?.id !== id || (run && latest.run !== run))) return
    latest = undefined
    present()
    find('#rail [data-act=showDevelopment]')?.remove()
    try { sessionStorage.removeItem(key) } catch { /* Storage is optional. */ }
  }

  function session(user?: User) {
    owner = user
    live = undefined
    latest = undefined
    try {
      const raw = sessionStorage.getItem(key)
      if (user && raw && raw.length <= 300) {
        const { id, run } = JSON.parse(raw)
        // Require an exact account match and reject any extra fields.
        if (serialize(user, { id, run }) === raw) {
          latest = { id, run }
          return
        }
      }
    } catch { /* Discard malformed bookmarks or continue in memory. */ }
    forget()
  }

  function paint() {
    find('#rail [data-act=showDevelopment]')?.remove()
    if (!latest) return
    if (!owner || owner !== app.user || !serialize(owner, latest)) return forget()
    required('#rail .navtitle').insertAdjacentHTML('beforebegin',
      `<button type="button" class="develop-link" data-act="showDevelopment">
        <span class="hex" aria-hidden="true" data-pose="ready"></span>
        <span class="grow">${h(tr('Hex development'))}<small>${h(tr('Show progress'))}</small></span>
        ${icon('right', 16)}</button>`)
  }

  function remember(id: string, run: string, previous?: string) {
    if (!owner || owner !== app.user || (previous && (latest?.id !== id || latest.run !== previous))) return
    const raw = serialize(owner, { id, run })
    if (!raw) return forget()
    latest = { id, run }
    entry()
    try { sessionStorage.setItem(key, raw) } catch {
      try { sessionStorage.removeItem(key) } catch { /* Use the in-memory shortcut. */ }
    }
    paint()
  }

  async function showDevelopment() {
    const target = latest
    if (!target || !owner || owner !== app.user || !app.user.authenticated || app.user.role !== 'admin' ||
        app.modal.open || document.body.classList.contains('locked')) return
    if (readOnly()) return app.notice(tr('Read only'))
    if (app.pending) return app.notice(tr('Finish the current task first'))
    if (app.page !== 'chat' || app.chatId !== target.id) await app.render('chat', true, target.id)
    if (latest !== target || owner !== app.user || app.chatId !== target.id || app.page !== 'chat') return
    document.body.classList.remove('open')
    // Let the mobile drawer release the inert composer first.
    await Promise.resolve()
    if (latest !== target || app.chatId !== target.id || owner !== app.user) return
    open(target.run)
  }
  return { session, paint, showDevelopment, remember, forget, present, entry }
}
