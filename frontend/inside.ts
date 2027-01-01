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
// Only interpolate a canonical DNS name into the command. The adapter checks
// public DNS resolution and pins the destination before starting Chromium.
function namedSite(value: string) {
  const host = value.trim().toLowerCase().replace(/^https:\/\//, '').replace(/\/$/, '')
  const labels = host.split('.')
  const end = labels.at(-1)!
  if (host.length > 230 || labels.length < 2 || !/^[a-z]{2,63}$/.test(end) ||
      /^(localhost|local|localdomain|internal|lan|home|onion|arpa)$/.test(end) ||
      !labels.every(item => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(item))) return ''
  return 'https://' + host
}

function setupDevice(modal: HTMLDialogElement, tenant: string) {
  const command = required('pre', modal)
  const copy = required<HTMLButtonElement>('.snippet button', modal)
  const retain = required<HTMLInputElement>('[data-persist]', modal)
  const origin = required<HTMLInputElement>('[data-origin]', modal)
  const name = required<HTMLInputElement>('[data-profile]', modal)
  const forget = required('[data-forget]', modal)
  const remove = required<HTMLDetailsElement>('.device-forget', modal)
  const options = required('.device-preview', modal)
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
    info.textContent = site ? tr('Replace example.org with one public HTTPS site.')
      : tr('Try a sample page in Docker. Chromium runs without network access.')
    options.hidden = mac
    privacy.hidden = !preview
    const saved = site && retain.checked
    const url = namedSite(origin.value)
    const validName = /^[a-z0-9][a-z0-9_-]{0,31}$/.test(name.value)
    required('.device-site', modal).hidden = !site
    required('.device-fields', modal).hidden = !saved
    required('.device-exit', modal).hidden = saved
    info.hidden = mac || saved
    origin.setAttribute('aria-invalid', String(!!origin.value && !url))
    name.setAttribute('aria-invalid', String(!validName))
    const base = 'RATCHET_TENANT=' + tenant + ' ./ratchet computer browser ' + url
    const valid = saved && url && validName
    copy.disabled = saved && !valid
    remove.hidden = !valid
    remove.open = false
    forget.textContent = valid ? base + ' --forget-profile ' + name.value : ''
    const start = saved ? base + ' --profile ' + name.value :
      prefix + (mac ? 'mac com.apple.TextEdit' : 'browser' + (site ? ' https://example.org' : ''))
    command.textContent = copy.disabled ? '' : start + (preview ? ' --watch' : '')
    for (const button of targets) button.setAttribute('aria-pressed', String(button.dataset.target === target))
  }
  for (const button of targets) button.onclick = () => {
    if (target === button.dataset.target) return
    target = button.dataset.target!
    retain.checked = false
    origin.value = ''
    name.value = 'work'
    watch.checked = false
    update()
  }
  watch.onchange = update
  retain.onchange = update
  origin.oninput = name.oninput = update
  update()
}

// The session code belongs only in the open picker. It is never a device.
function pairingHint(modal: HTMLDialogElement, rows: Intent[], current: () => boolean) {
  const pending = rows.filter(row => row.device === 'pairing')
  if (pending.length !== 1 || document.hidden) return
  const row = pending[0]
  if (!('until' in row) || row.until !== 0 || !/^Chromium pairing · [a-f0-9]{16}$/.test(row.label)) return
  const hint = document.createElement('section')
  hint.className = 'device-pairing'
  hint.setAttribute('role', 'status')
  hint.textContent = tr('Review the request in your private terminal. To pair this login, enter this command there and refresh here.')
  const code = document.createElement('code')
  code.dir = 'ltr'
  code.textContent = '/confirm share ' + row.label.slice(-16)
  hint.append(code)
  required('.devices', modal).prepend(hint)
  const limit = performance.now() + 60000
  const timer = window.setInterval(() => {
    if (!hint.isConnected || !modal.open || !current() || performance.now() >= limit) clear()
  }, 500)
  // Refresh replaces the old picker before its queued close event fires.
  const closed = () => { if (!modal.open || !hint.isConnected) clear() }
  function clear() {
    window.clearInterval(timer)
    hint.remove()
    document.removeEventListener('visibilitychange', clear)
    window.removeEventListener('pagehide', clear)
    modal.removeEventListener('close', closed)
  }
  document.addEventListener('visibilitychange', clear)
  window.addEventListener('pagehide', clear)
  modal.addEventListener('close', closed)
}

// The terminal owns the grant. This timer can disable a stale choice but
// cannot extend a grant, renew one or submit a different device.
function deviceChoices(modal: HTMLDialogElement, devices: Intent[], current: () => boolean) {
  const rows = modal.querySelectorAll<HTMLButtonElement>('.device-row')
  const wall = Date.now(), start = performance.now()
  const timers = devices.map((device, i) => {
    if (!('until' in device) && !device.label.startsWith('Chromium profile · ')) return
    const until = 'until' in device && typeof device.until === 'number' ? device.until : 0
    const duration = Number.isSafeInteger(until) && until <= wall + 300000 ? Math.max(0, until - wall) : 0
    const time = document.createElement('time')
    time.title = tr('Check time remaining')
    rows[i].append(time)
    return { time, duration }
  })
  const valid = () => current() && modal.open && modal.contains(rows[0])
  let elapsed = 0
  function render() {
    if (!valid()) return
    elapsed = Math.max(elapsed, performance.now() - start, Date.now() - wall)
    let ticking = false
    timers.forEach((timer, i) => {
      if (!timer) return
      const seconds = Math.max(0, Math.ceil((timer.duration - elapsed) / 1000))
      const label = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
      if (timer.time.textContent !== label) timer.time.textContent = label
      if (!seconds) rows[i].disabled = true
      else ticking = true
    })
    if (ticking) window.setTimeout(render, 250)
  }
  if (rows.length) render()
  return (index: number) => valid() && rows[index] && !rows[index].disabled &&
    (!timers[index] || Math.max(elapsed, performance.now() - start, Date.now() - wall) < timers[index].duration)
}

export function controls({ api, modal, dialog, notice, user, readOnly }: Context & { user: () => User; readOnly: () => boolean }) {
  let lookup = 0
  let canChoose: (index: number) => boolean = () => false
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
      const current = () => lookup === seq && hash === location.hash && user() === owner && !readOnly()
      const login = /^[a-z0-9_-]{2,40}$/.test(owner.username) ? owner.username : ''
      devices = list.filter(row => row.device !== 'pairing')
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
      <div class="device-site device-options" hidden>
        <label>${icon('shield', 17)}<span>${h(tr('Save a browser profile'))}</span>
          <input type="checkbox" class="switch" data-persist></label>
        <div class="device-fields" hidden>
          <label>${h(tr('Site domain'))}<input data-origin placeholder="example.org" autocomplete="off" spellcheck="false" autocapitalize="off"></label>
          <label>${h(tr('Profile name'))}<input data-profile value="work" autocomplete="off" spellcheck="false" autocapitalize="off">
            <small>a–z · 0–9 · _ · − &nbsp; (1–32)</small></label>
          <p>${h(tr('Enter the passphrase in the terminal. Sharing lets Hex and workspace admins use this site.'))}</p>
          ${login ? `<div class="device-personal"><code dir="ltr">/share 5 ${h(login)}</code>
            <span>${h(tr('Only this login can control the browser. Refresh here for the code. Chats remain shared.'))}</span></div>` : ''}
          <dl class="device-commands">
            <dt><code>/share 5</code></dt><dd>${h(tr('Choose 1–5 whole minutes. Omit the number for 5 minutes.'))}</dd>
            <dt><code>/confirm share</code></dt><dd>${h(tr('Review and confirm each grant. Sharing never renews automatically.'))}</dd>
            <dt><code>/status</code></dt><dd>${h(tr('Check time remaining'))}</dd>
            <dt><code>/takeover</code></dt><dd>${h(tr('Take back control'))}</dd>
            <dt><code>/save-exit</code></dt><dd>${h(tr('Save and close'))}</dd>
          </dl>
          <p>${h(tr('After each grant, select the device again in chat and request a fresh inspection.'))}</p>
        </div>
      </div>
      <div class="device-options device-preview">
        <label>${icon('eye', 17)}<span>${h(tr('Show a live preview'))}</span>
          <input type="checkbox" class="switch" data-watch aria-describedby="device-privacy"></label>
        <p id="device-privacy" class="device-private" hidden>${h(tr('Open the private link printed in the terminal on this computer. Keep it secret. Page text may be visible.'))}</p>
      </div>
      <p>${h(tr('Run this command from the Ratchet folder. Then select Refresh here.'))}</p>
      <section class="snippet"><div class="row"><small class="grow">${h(tr('Terminal'))}</small>${ib('snippet', 'copy', tr('Copy command'))}</div><pre aria-live="polite"></pre></section>
      <p class="device-exit">${h(tr('Keep the terminal open. Press Ctrl+C to disconnect.'))}</p>
      <details class="device-forget" hidden><summary>${h(tr('Delete local profile'))}</summary><code data-forget></code></details></details>
      <div class="hex-bottom">${button('computer', 'refresh', tr('Refresh'), '', 'quiet')}${button('close', null, tr('Close'), '', 'primary')}</div></div>`,
      )
      setupDevice(modal, tenant)
      pairingHint(modal, list, current)
      canChoose = deviceChoices(modal, devices, current)
    },
    chooseDevice: (index) => {
      const device = devices[+index]
      if (!device || !canChoose(+index)) return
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
