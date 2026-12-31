import type { Context, User, Intent } from './types.js'
import { h, button, ib } from './controls.js'
import { tr } from './i18n.js'
import { icon } from './art.js'
import { dismissMcpMatches } from './chat/mcp.js'
import { required } from './dom.js'

const pages: Record<string, string> = {
  knowledge: 'memory',
  skills: 'skill',
  scripts: 'clock',
  tools: 'tool',
  chats: 'history',
  inbox: 'inbox',
  brain: 'brain',
  missions: 'missions',
  computer: 'computer',
  rules: 'evolve',
  evolution: 'evolve',
  stats: 'stats',
  settings: 'settings',
  access: 'access',
}
export function route(hash: string) {
  const mission = hash.match(/^#\/chats\/([A-Za-z0-9_-]{1,64})\/hex\/([0-9a-f]{64})$/)
  if (mission) return { page: 'chat', key: mission[1], mission: mission[2] }
  const match = hash.match(/^#\/([a-z]+)(?:\/([A-Za-z0-9_-]{1,64}))?$/)
  if (!match || !Object.hasOwn(pages, match[1])) return null
  const [, section, key] = match
  if (key && !['skills', 'scripts', 'tools', 'chats'].includes(section)) return null
  return { page: key && section === 'chats' ? 'chat' : pages[section], key }
}
export function locationFor(page: string, id: string) {
  if (page === 'chat') return '#/chats/' + id
  return '#/' + Object.keys(pages).find((key) => pages[key] === page)
}
export function copyLink(fragment: string) {
  return ib('copyLink', 'link', tr('Copy link'), fragment)
}
export function linksMarkdown(text: string) {
  return text.replace(
    /(?:\x60([^\x60\n]+)\x60)|\[([^\[\]\n]{1,150})\]\((#\/[a-z]+(?:\/[A-Za-z0-9_-]+)?)\)/g,
    (all, code, title, hash) => {
      if (code) return '<code>' + code + '</code>'
      if (!route(hash)) return all
      return `<a class="deep-link" href="${hash}">${title}${icon('right', 13)}</a>`
    },
  )
}
// Only generate commands from fixed choices and a validated tenant. The
// private viewer link is created on the host and never enters this page.
function setupDevice(modal: HTMLDialogElement, tenant: string) {
  const command = required('pre', modal)
  const options = required('.device-options', modal)
  const title = required('.device-title', modal)
  const info = required('.device-info', modal)
  const watch = required<HTMLInputElement>('[data-watch]', modal)
  const privacy = required('.device-private', modal)
  const targets = modal.querySelectorAll<HTMLButtonElement>('[data-target]')
  const prefix = (tenant === 'default' ? '' : 'RATCHET_TENANT=' + tenant + ' ') + './ratchet computer '
  let target = 'offline'
  function update() {
    const mac = target === 'mac', site = target === 'site'
    const preview = !mac && watch.checked
    title.textContent = mac ? 'Mac · TextEdit' : 'Chromium · Docker'
    info.hidden = mac
    info.textContent = site ? tr('Replace example.org with one public HTTPS site.')
      : tr('Try a sample page in Docker. Chromium runs without network access.')
    options.hidden = mac
    privacy.hidden = !preview
    command.textContent = prefix + (mac ? 'mac com.apple.TextEdit' :
      'browser' + (site ? ' https://example.org' : '') + (preview ? ' --watch' : ''))
    for (const button of targets) button.setAttribute('aria-pressed', String(button.dataset.target === target))
  }
  for (const button of targets) button.onclick = () => {
    if (target === button.dataset.target) return
    target = button.dataset.target!
    watch.checked = false
    update()
  }
  watch.onchange = update
  update()
}

export function controls({ api, modal, dialog, notice, user, readOnly }: Context & { user: () => User; readOnly: () => boolean }) {
  let lookup = 0
  let mode: Intent | null = null,
    devices: Intent[] = []
  function paint() {
    const node = document.querySelector<HTMLElement>('#intent')
    if (!node) return
    node.hidden = !mode
    node.innerHTML = mode
      ? button('unsetMode', mode.device ? 'monitor' : 'clock', mode.label, '', 'intent-pill')
      : ''
    const t = document.querySelector<HTMLTextAreaElement>('#compose textarea')
    if (t) t.placeholder = mode?.placeholder || tr('Type a message')
  }
  function choose(value: Intent | null) {
    mode = value
    if (value) dismissMcpMatches()
    paint()
    if (value) document.querySelector<HTMLTextAreaElement>('#compose textarea')?.focus()
  }
  const actions: Record<string, (key: string) => unknown> = {
    unsetMode: () => choose(null),
    chatSchedule: () =>
      choose({
        intent: 'schedule',
        label: tr('Schedule a task'),
        placeholder: tr('Describe the task and when to run it'),
      }),
    revisePlan: (token) =>
      choose({
        intent: 'schedule',
        revision: token,
        label: tr('Edit task'),
        placeholder: tr('What should change?'),
      }),
    computer: async () => {
      if (readOnly()) return notice(tr('Read only'))
      const owner = user(), hash = location.hash, seq = ++lookup
      const previous = modal.open ? modal.querySelector('.devices') : null
      const list = await api('devices')
      if (lookup !== seq || hash !== location.hash || user() !== owner || readOnly() ||
          (previous ? !modal.open || !modal.contains(previous) : modal.open)) return
      const tenant = owner.tenant
      if (!/^[a-z0-9_-]{1,32}$/.test(tenant)) return notice(tr('Ratchet server unavailable'))
      devices = list
      dialog(
        tr('Computer'),
        `<div class="devices">
      ${devices.map((d, i) => button('chooseDevice', 'monitor', d.label, i, 'device-row')).join('')}
      <div class="device-access">${icon('shield', 18)}<p>${h(tr('One request only. Confirm each action.'))} ${h(tr('The selected model receives interface text.'))}</p></div>
      <details ${devices.length ? '' : 'open'}><summary>${tr('Connect a device')}</summary>
      <div class="device-targets" role="group" aria-label="${h(tr('Connect a device'))}">
        <button type="button" data-target="offline">${h(tr('Offline demo'))}</button>
        <button type="button" data-target="site">${h(tr('One website'))}</button>
        <button type="button" data-target="mac">Mac</button>
      </div>
      <h3 class="device-title"></h3><p class="device-info"></p>
      <div class="device-options">
        <label>${icon('eye', 17)}<span>${h(tr('Show a live preview'))}</span>
          <input type="checkbox" class="switch" data-watch aria-describedby="device-privacy"></label>
        <p id="device-privacy" class="device-private" hidden>${h(tr('Open the private link printed in the terminal on this computer. Keep it secret. Page text may be visible.'))}</p>
      </div>
      <p>${h(tr('Run this command from the Ratchet folder. Then select Refresh here.'))}</p>
      <section class="snippet"><div class="row"><small class="grow">${h(tr('Terminal'))}</small>${ib('snippet', 'copy', tr('Copy command'))}</div><pre aria-live="polite"></pre></section>
      <p>${h(tr('Keep the terminal open. Press Ctrl+C to disconnect.'))}</p></details>
      <div class="hex-bottom">${button('computer', 'refresh', tr('Refresh'), '', 'quiet')}${button('close', null, tr('Close'), '', 'primary')}</div></div>`,
      )
      setupDevice(modal, tenant)
    },
    chooseDevice: (index) => {
      const device = devices[+index]
      if (!device) return
      modal.close()
      choose(device)
    },
  }
  return {
    paint,
    choose,
    actions,
    current: () => mode,
    consume() {
      const { device, intent, revision } = mode || {}
      choose(null)
      return { device, intent, revision }
    },
  }
}
