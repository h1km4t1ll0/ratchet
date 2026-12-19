import { h, button, ib } from './controls.js'
import { tr } from './i18n.js'
import { icon } from './art.js'

const pages = {
  knowledge: 'memory',
  skills: 'skill',
  scripts: 'clock',
  tools: 'tool',
  chats: 'history',
  rules: 'evolve',
  stats: 'stats',
  settings: 'settings',
  access: 'access',
}
export function route(hash) {
  const match = hash.match(/^#\/([a-z]+)(?:\/([A-Za-z0-9_-]{1,64}))?$/)
  if (!match || !Object.hasOwn(pages, match[1])) return null
  const [, section, key] = match
  if (key && !['skills', 'scripts', 'tools', 'chats'].includes(section)) return null
  return { page: key && section === 'chats' ? 'chat' : pages[section], key }
}
export function locationFor(page, id) {
  if (page === 'chat') return '#/chats/' + id
  return '#/' + Object.keys(pages).find((key) => pages[key] === page)
}
export function copyLink(fragment) {
  return ib('copyLink', 'link', tr('Copy link'), fragment)
}
export function linksMarkdown(text) {
  return text.replace(
    /(?:\x60([^\x60\n]+)\x60)|\[([^\[\]\n]{1,150})\]\((#\/[a-z]+(?:\/[A-Za-z0-9_-]+)?)\)/g,
    (all, code, title, hash) => {
      if (code) return '<code>' + code + '</code>'
      if (!route(hash)) return all
      return `<a class="deep-link" href="${hash}">${title}${icon('right', 13)}</a>`
    },
  )
}
export function controls({ api, modal, dialog, notice, user, readOnly }) {
  let mode = null,
    devices = []
  function paint() {
    const node = document.querySelector('#intent')
    if (!node) return
    node.hidden = !mode
    node.innerHTML = mode
      ? button('unsetMode', mode.device ? 'monitor' : 'clock', mode.label, '', 'intent-pill')
      : ''
    const t = document.querySelector('#compose textarea')
    t.placeholder = mode?.placeholder || tr('Type a message')
  }
  function choose(value) {
    mode = value
    paint()
    if (value) document.querySelector('#compose textarea')?.focus()
  }
  const actions = {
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
      devices = await api('devices')
      const tenant = user().tenant
      const cmd = (tenant === 'default' ? '' : 'RATCHET_TENANT=' + tenant + ' ') + './ratchet computer '
      const help = (title, code) =>
        `<h3>${title}</h3><section class="snippet"><div class="row"><small class="grow">${tr('Terminal')}</small>${ib('snippet', 'copy', tr('Copy command'))}</div><pre>${h(cmd + code)}</pre></section>`
      dialog(
        tr('Computer'),
        `<div class="devices"><p>${tr('One request only. Confirm each action.')}</p>
      ${devices.map((d, i) => button('chooseDevice', 'monitor', d.label, i, 'device-row')).join('')}
      <p>${tr('The selected model receives interface text.')}</p>
      <details ${devices.length ? '' : 'open'}><summary>${tr('Connect a device')}</summary>
      ${help('Chromium · Docker', 'browser https://example.org')}
      ${help('Mac · TextEdit', 'mac com.apple.TextEdit')}
      <p>${tr('Replace the site or app. Press Ctrl+C to disconnect.')}</p></details>
      <div class="hex-bottom">${button('computer', 'refresh', tr('Refresh'), '', 'quiet')}${button('close', null, tr('Close'), '', 'primary')}</div></div>`,
      )
    },
    chooseDevice: (index) => {
      const device = devices[index]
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
