import { h } from '../controls.js'
import { required } from '../dom.js'
import { icon } from '../art.js'
import { tr } from '../i18n.js'
import type { MailResult } from '../types.js'
import type { Workspace } from './workspace.js'

const providers = [
  ['gmail', 'Gmail', 'gmail.com'],
  ['icloud', 'iCloud', 'icloud.com'],
  ['yandex', 'Yandex', 'yandex.ru'],
] as const
const envelope = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true"><rect x="2.5" y="4.5" width="19" height="15" rx="3"/><path d="m3 6 9 7 9-7"/></svg>'

function valid(r: MailResult, provider: string) {
  return r && r.provider === provider && typeof r.available === 'boolean' &&
    typeof r.linked === 'boolean' && typeof r.address === 'string' && !!r.address === r.linked &&
    typeof r.revision === 'string' && /^[a-f0-9-]{36}$/.test(r.revision) &&
    Array.isArray(r.messages) && r.messages.length <= 5 && r.messages.every(item =>
      item && /^[0-9a-f]{64}$/.test(item.id) && [item.sender, item.title, item.date].every(s => typeof s === 'string'))
}

const command = (key: string, label: string, primary = false) =>
  `<button type="button" data-mail="${key}" class="${primary ? 'primary' : 'secondary'}">${h(label)}</button>`

// Keep secrets and transient headers inside one authenticated dialog.
// No form submission, web storage, thread state or background polling.
export function mailSettings(app: Workspace) {
  const { modal } = app
  let clear: (() => void) | undefined
  function end() { clear?.() }
  function button() {
    return `<button type="button" data-inbox="mail" aria-label="${h(tr('Mail'))}">${envelope}<span>${h(tr('Mail'))}</span></button>`
  }
  function open(trigger: HTMLButtonElement) {
    const owner = app.user
    const expected = { tenant: owner.tenant, username: owner.username }
    const current = () => app.user === owner && owner.authenticated && owner.role !== 'viewer' &&
      expected.tenant === owner.tenant && expected.username === owner.username && app.page === 'inbox' &&
      location.hash === '#/inbox' && !document.body.classList.contains('locked')
    if (!current() || !trigger.isConnected || modal.open) return
    end()
    app.dialog(tr('Mail accounts'), '<section id="mail-panel"></section>')
    const root = required('#mail-panel', modal)
    let selected = 0, pending = false, closed = false
    let record: MailResult | undefined
    const active = () => !closed && current() && modal.open && modal.contains(root)
    function dispose() {
      if (closed) return
      closed = true
      record = undefined
      root.remove()
      window.removeEventListener('hashchange', close)
      if (clear === close) clear = undefined
    }
    function close() {
      if (modal.contains(root) && modal.open) modal.close()
      dispose()
    }
    clear = close
    window.addEventListener('hashchange', close)
    modal.addEventListener('close', () => { if (!modal.open || !modal.contains(root)) dispose() }, { once: true })

    function render(body: string) {
      root.innerHTML = `<div class="mail-services">${providers.map(([,label],i) =>
        `<button type="button" aria-pressed="${selected === i}" data-provider="${i}" ${pending ? 'disabled' : ''}>${label}</button>`
      ).join('')}</div>
      <p class="mail-info">${icon('shield',16)}${h(tr('Read-only. Hex checks up to five unread headers on request. No email bodies or attachments.'))}</p>${body}`
    }
    function show(data: MailResult, checked: boolean) {
      const offline = !data.available || !window.isSecureContext
      const status = !data.available ? `<p class="mail-off">${h(tr('Mail is off on this server.'))}
        ${owner.role === 'admin' ? '<code>./ratchet mail</code>' : ''}</p>` : offline ? '<p>HTTPS / localhost</p>' : ''
      if (!data.linked) {
        render(offline ? status + command('read',tr('Refresh')) : `
          <form autocomplete="off">
            <label>${h(tr('Email address'))}
              <input type="email" name="address" maxlength="254" placeholder="name@${providers[selected][2]}" autocapitalize="off" spellcheck="false" required>
            </label>
            <label>${h(tr('App password'))}
              <input type="password" name="password" minlength="12" maxlength="128" autocomplete="new-password" spellcheck="false" required>
            </label>
            <small>${h(tr('Use an app password, never your main password.'))}</small>
            <button type="submit" class="primary">${icon('link',16)}${h(tr('Link account'))}</button>
          </form>`)
        return
      }
      const rows = data.messages.map(item => `<article>
        <bdi>${h(item.sender)}</bdi>
        <strong dir="auto">${h(item.title || '—')}</strong><time>${h(item.date)}</time>
      </article>`).join('')
      render(`<div class="mail-linked">${icon('check',16)}<bdi>${h(data.address!)}</bdi></div>
        ${status}<div class="mail-actions">${offline ? '' : command('refresh',tr('Check mail'),true)}
          ${command('remove',tr('Disconnect'))}</div>
        ${rows || (checked ? `<p>${h(tr('No unread messages'))}</p>` : '')}`)
    }

    async function request(action: 'read' | 'link' | 'refresh' | 'disconnect', fields = {}) {
      if (!active() || pending || (action !== 'read' && !record)) return
      const provider = providers[selected][0]
      pending = true
      const revision = action === 'read' ? undefined : record?.revision
      render(`<p role="status">${h(tr('Loading…'))}</p>`)
      try {
        const data = await app.api('mail', { action, provider, expected, revision, ...fields })
        if (!active()) return
        if (!valid(data, provider) || (action !== 'read' && (revision === data.revision ||
            data.linked !== (action !== 'disconnect')))) throw Error()
        record = data
        pending = false
        show(data, action === 'link' || action === 'refresh')
      } catch {
        if (!active()) return
        pending = false
        record = undefined
        render(`<p role="alert">${h(tr('Could not check mail. Verify the address and app password.'))}</p>` +
          command('read',tr('Refresh')))
      }
    }
    root.addEventListener('submit', event => {
      event.preventDefault()
      event.stopPropagation()
      const form = event.target
      if (!(form instanceof HTMLFormElement) || pending || !active() || !window.isSecureContext || !record?.available) return
      const address = required<HTMLInputElement>('[name=address]',form).value.trim()
      const secret = required<HTMLInputElement>('[name=password]',form)
      const password = secret.value
      secret.value = ''
      void request('link',{ address, password })
    })
    root.addEventListener('click', event => {
      const control = event.target instanceof Element && event.target.closest('button')
      if (!control || !active() || pending) return
      if (control.dataset.provider !== undefined) {
        const index = Number(control.dataset.provider)
        if (!providers[index] || selected === index) return
        selected = index
        record = undefined
        return void request('read')
      }
      const action = control.dataset.mail
      if (action === 'remove') {
        render(`<p>${h(tr('Remove this link from Ratchet and revoke the app password with your provider.'))}</p>
          <div class="mail-actions">${command('read',tr('Cancel'))}${command('disconnect',tr('Disconnect'),true)}</div>`)
      } else if (action === 'read' || action === 'refresh' || action === 'disconnect') void request(action)
    })
    void request('read')
  }
  return { button, open, end }
}
