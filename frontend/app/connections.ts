import { icon } from '../art.js'
import { date, h } from '../controls.js'
import { required } from '../dom.js'
import { tr } from '../i18n.js'
import type { Agenda, SyncSource } from '../types.js'
import { button, confirmSource, valid } from './agenda-view.js'
import { needsAttention, report } from './sync-status.js'
import type { Workspace } from './workspace.js'

export type ConnectionChange =
  | { action: 'disconnect' | 'erase-source'; id: string }
  | { action: 'name-source'; id: string; label: string }

const services = {
  calendar: ['Google Calendar', 'calendar', () => tr('Events from one calendar you own')],
  drive: ['Google Drive', 'folder', () => tr('File names and dates in one folder')],
  github: ['GitHub', 'route', () => tr('Open issues in one public repository')],
  manual: ['', 'key', () => tr('Use an existing token or a private repository')],
} as const
type Service = keyof typeof services
const serviceName = (id: Service) => services[id][0] || tr('Enter manually')
const badge = (id: Service) => `<span class="sync-symbol" data-kind="${id}">${icon(services[id][1], 19)}</span>`
const subtitle = (link: SyncSource) => `<small>${link.label ? h(serviceName(link.service)) + ' · ' : ''}${link.hint}</small>`
const title = (link: SyncSource) => `<div class="sync-title">${badge(link.service)}
  <div><strong><bdi>${h(link.label || serviceName(link.service))}</bdi></strong>${subtitle(link)}</div></div>`

function sourceCard(link: SyncSource) {
  const checked = link.checked === null ? tr('Waiting for the first check') : tr('Last checked') + ' · ' + date(link.checked)
  return `<section class="agenda-connection" data-source="${link.id}">
    <div class="sync-head">${title(link)}<button type="button" class="icon" data-agenda="name-source"
      title="${h(tr('Rename'))}" aria-label="${h(tr('Rename'))}">${icon('edit', 16)}</button></div>
    ${report(link)}
    <p>${h(checked)} · ${h(tr('Saved'))} ${link.count}</p>
    <div class="agenda-buttons">
      ${button('locate-source', tr('Check status'), 'terminal', 'secondary')}
      ${link.enabled ? button('disconnect', tr('Stop'), 'pause', 'secondary') : ''}
      ${button('erase-source', tr('Delete'), 'trash')}
    </div></section>`
}

function choices(back: boolean) {
  return `<div class="sync-pick"><p>${h(tr('Choose a source to sync'))}</p>
    ${(Object.keys(services) as Service[]).map(id => `<button type="button" data-service="${id}">${badge(id)}
      <span><strong>${h(serviceName(id))}</strong><small>${h(services[id][2]())}</small></span>${icon('right', 16)}</button>`).join('')}
    </div><div class="agenda-buttons">${back ? button('sources', tr('Back'), 'left') : ''}
    ${button('link', tr('Mail accounts'), 'mail', 'secondary')}</div>`
}

export function connections(sources: SyncSource[]) {
  if (!sources.length) return choices(false)
  return `<div class="sync-head sync-tools">
    ${button('check-source', tr('Refresh'), 'refresh')}
    ${sources.length < 6 ? button('add-source', tr('Add'), 'plus', 'secondary') : h(tr('All six source slots are in use.'))}
    </div><div role="status"></div>${sources.map(sourceCard).join('')}
    <div class="agenda-buttons">${button('link', tr('Mail accounts'), 'mail')}
    ${button('cancel', tr('Close'), 'close', 'secondary')}</div>`
}

function terminal(command: string) {
  return `<p>${h(tr('Run this command on the computer hosting Ratchet.'))}</p>
    <section class="snippet"><div class="row"><small class="grow">${h(tr('Terminal'))}</small>
      <button type="button" class="icon" data-agenda="copy-command" aria-label="${h(tr('Copy command'))}">
        ${icon('copy', 16)}</button></div><pre class="agenda-help">./ratchet personal sync ${h(command)}</pre></section>`
}

function locate(link: SyncSource) {
  return `${title(link)}
    ${terminal('locate ' + link.hint)}
    <p>${h(tr('Find the matching setup on this computer. Verify the folder before running the suggested status command.'))}</p>
    ${link.enabled && link.health?.status === 'ok' ? `<p>${h(tr('On macOS, preview sync at login with the suggested command. Installation requires confirmation.'))}</p>` : ''}
    <div role="status"></div>
    <div class="agenda-buttons">${button('sources', tr('Back'), 'left', 'secondary')}</div>`
}

function guide(id: Service) {
  const command = id === 'manual' ? 'setup' : 'connect ' + id
  const scope = id === 'drive' ? tr('Google grants access to metadata across Drive. Ratchet syncs only the folder you choose.') :
    id === 'calendar' ? tr('Google grants access to your calendar list and events on calendars you own. Ratchet syncs one calendar.') : ''
  return `<div class="sync-title">${badge(id)}<div>
    <strong>${h(serviceName(id))}</strong><small>${h(services[id][2]())}</small></div></div>
    ${scope ? `<p class="agenda-hint">${h(scope)}</p>` : ''}
    ${terminal(command)}
    ${id === 'manual' ? '' : `<p>${h(tr('Enter your OAuth app details in the terminal. Review access in the browser.'))}</p>`}
    <p>${h(tr('Approve the source and start sync. Then check for the first update here.'))}</p>
    <div role="status"></div>
    <div class="agenda-buttons">${button('pick-source', tr('Back'), 'left')}
      ${button('check-source', tr('Check'), 'refresh', 'primary')}</div>`
}

// Only the authenticated agenda API can report new grants. No callback URL,
// window message, credential or account identifier goes through this picker.
export function bindConnections(app: Workspace, box: HTMLElement, initial: Agenda,
  current: (snapshot: Agenda) => boolean, accept: (next: Agenda) => void,
  write: (change: ConnectionChange) => void, close: () => void, mail: () => void) {
  const owner = app.user
  let snapshot = initial
  let selected: Service | undefined
  let edit: SyncSource | undefined
  let confirm: ConnectionChange | undefined
  let serial = 0
  const alive = () => app.user === owner && current(snapshot)
  // Only update elapsed deadlines. Never poll a provider or replace an
  // active review while a person is reading it.
  const timer = window.setInterval(() => {
    if (!box.isConnected || !app.modal.open || app.user !== owner) {
      window.clearInterval(timer)
      return
    }
    if (!alive()) return
    for (const link of snapshot.connections || []) {
      const card = box.querySelector('[data-source="' + link.id + '"]')
      const line = card?.querySelector('.sync-report')
      if (line && link.health?.next && !line.matches('[data-state=late]') &&
          needsAttention(link)) line.outerHTML = report(link)
    }
  }, 30000)
  app.modal.addEventListener('close', () => window.clearInterval(timer), { once: true })
  function show(body: string) {
    serial++
    box.innerHTML = body
    app.modal.scrollTop = 0
    box.querySelector<HTMLElement>('input,button')?.focus({ preventScroll: true })
  }
  async function copyCommand() {
    const seq = serial
    const command = required('.agenda-help', box)
    const status = required('[role=status]', box)
    try {
      await navigator.clipboard.writeText(command.textContent!)
      if (alive() && seq === serial) status.textContent = tr('Copied')
    } catch {
      if (!alive() || seq !== serial) return
      const range = document.createRange()
      range.selectNodeContents(command)
      const selection = window.getSelection()
      selection?.removeAllRanges()
      selection?.addRange(range)
      status.textContent = tr('Copy the selected result manually.')
    }
  }
  async function check() {
    const progress = required('[role=status]', box)
    const control = required<HTMLButtonElement>('[data-agenda=check-source]', box)
    if (control.disabled || !alive()) return
    const seq = ++serial
    control.disabled = true
    progress.textContent = tr('Loading…')
    try {
      const result = await app.api('agenda', { action: 'read', expected: { tenant: owner.tenant, username: owner.username } })
      if (!alive() || seq !== serial) return
      if (!valid(result) || !result.connections) throw Error()
      const added = result.connections.find(entry => entry.enabled && (selected === 'manual' || entry.service === selected)
        && !snapshot.connections?.some(old => old.id === entry.id))
      snapshot = result
      accept(result)
      if (selected && !added && result.connections.length < 6) {
        progress.textContent = tr('No new connection yet.')
        return
      }
      selected = undefined
      show(connections(result.connections))
      if (added) {
        const card = required('[data-source="' + added.id + '"]', box)
        card.classList.add('sync-new')
        card.scrollIntoView({ block: 'nearest' })
      }
    } catch {
      if (alive() && seq === serial) progress.textContent = tr('Could not update your inbox. Refresh to check what was saved.')
    } finally { control.disabled = false }
  }
  function rename(link: SyncSource) {
    edit = link
    show(`${title(link)}<label class="sync-name">${h(tr('Name'))}
      <input name="source-label" maxlength="48" autocomplete="off" value="${h(link.label || '')}"
        placeholder="${h(serviceName(link.service))}"></label>
      <div class="agenda-buttons">${button('sources', tr('Cancel'), 'close')}
      ${button('save-name', tr('Save'), 'check', 'primary')}</div>`)
    const name = required<HTMLInputElement>('[name=source-label]', box)
    const save = required<HTMLButtonElement>('[data-agenda=save-name]', box)
    const validate = () => {
      save.disabled = name.value.trim() === (link.label || '') || /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(name.value)
    }
    name.oninput = validate
    name.onkeydown = e => {
      if (e.key === 'Enter' && e.isTrusted && !e.isComposing && !save.disabled && alive() && edit === link) {
        e.preventDefault()
        write({ action: 'name-source', id: link.id, label: name.value.trim() })
      }
    }
    validate()
    name.select()
  }
  box.onclick = e => {
    if (!e.isTrusted || e.detail > 1 || !alive() || !(e.target instanceof Element)) return
    const target = e.target.closest<HTMLButtonElement>('button')
    if (!target || target.disabled) return
    const key = target.dataset.agenda, id = target.dataset.service
    const sources = snapshot.connections || []
    if (key === 'cancel') close()
    else if (key === 'link') mail()
    else if (key === 'copy-command' && box.querySelector('.agenda-help')) void copyCommand()
    else if (key === 'check-source') void check()
    else if (key === 'pick-source' || key === 'add-source') {
      selected = undefined
      show(choices(!!sources.length))
    } else if (key === 'sources') {
      edit = undefined
      show(connections(sources))
    } else if (id && Object.hasOwn(services, id)) {
      selected = id as Service
      show(guide(selected))
    } else if (key === 'name-source' || key === 'locate-source' || key === 'disconnect' || key === 'erase-source') {
      const handle = target.closest<HTMLElement>('[data-source]')?.dataset.source
      const link = sources.find(item => item.id === handle)
      if (!link || (key === 'disconnect' && !link.enabled)) return
      if (key === 'locate-source') return show(locate(link))
      if (key === 'name-source') return rename(link)
      confirm = { action: key, id: link.id }
      show(confirmSource(link, key === 'erase-source'))
    } else if (key === 'confirm-source' && confirm) write(confirm)
    else if (key === 'save-name' && edit) {
      write({ action: 'name-source', id: edit.id, label: required<HTMLInputElement>('[name=source-label]', box).value.trim() })
    }
  }
}
