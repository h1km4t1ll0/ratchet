import { required, errorMessage } from '../dom.js'
import type { Api, State, Dialog, User, Notice } from '../types.js'
import { tr, localized } from '../i18n.js'
import { h, button, ib } from '../controls.js'
import { icon } from '../art.js'
import { label } from '../models.js'
import { styleChoices } from '../choices.js'
import { mcpServers, unavailable } from '../ui.js'
import { dismissMcpMatches } from './mcp.js'

const modes = localized(() => [
  ['read', tr('Read only'), tr('Read files and memory without making changes.')],
  ['ask', tr('Ask'), tr('Ask before making changes.')],
  ['auto', tr('Auto'), tr('Allow notes to be saved for one request.')],
  ['full', tr('Full access'), tr('Allow file and note changes in the workspace for one request.')],
])
const levelInfo: Record<string, string[]> = localized(() => ({
  off: [tr('Fast'), tr('Answer without extra reasoning')],
  low: [tr('Low'), tr('Short reasoning')],
  medium: [tr('Medium'), tr('More detailed reasoning')],
  high: [tr('High'), tr('Deep reasoning')],
  xhigh: [tr('Maximum'), tr('Maximum reasoning depth')],
}))
// Skills produce editable text. A saved instruction beginning with a slash
// must never become a direct command, even when the draft was empty.
export function skillDraft(name: string, instruction: string, draft: string) {
  return `${tr('Skill')} · ${name}\n${instruction}\n\n${draft}`
}

// Match visible names and command identifiers without searching the
// contents of private skills or making network requests.
function normalizeCommand(s: string) {
  return s.normalize('NFKC').toLowerCase().trim().replace(/^\/+/, '').trim()
}

export function commandMatches(label: string, query: string) {
  const name = normalizeCommand(label)
  return normalizeCommand(query).split(/\s+/).every(word => name.includes(word))
}

function bindCommandSearch(dialog: HTMLElement) {
  const search = required<HTMLInputElement>('#commandSearch', dialog)
  const empty = required('.command-empty', dialog)
  const groups = [...dialog.querySelectorAll<HTMLElement>('[role=group]')]
  const items = [...dialog.querySelectorAll<HTMLButtonElement>('.quick-link')].map((button, index) => {
    button.id = 'commandOption' + index
    button.setAttribute('role', 'option')
    button.ariaSelected = 'false'
    button.tabIndex = -1
    const id = button.dataset.id ?? ''
    const kind = button.dataset.act === 'applySkill' ? tr('Skill') : id.startsWith('use ') ? tr('Rattle tools') : ''
    return { button, label: [button.textContent, id, kind].join(' ') }
  })
  let matches: HTMLButtonElement[] = []
  let current = -1
  function select(index: number) {
    if (matches[current]) matches[current].ariaSelected = 'false'
    current = index
    const next = matches[index]
    if (!next) return search.removeAttribute('aria-activedescendant')
    next.ariaSelected = 'true'
    search.setAttribute('aria-activedescendant', next.id)
    next.scrollIntoView({ block: 'nearest' })
  }
  function filter() {
    select(-1)
    matches = []
    for (const { button, label } of items) {
      button.hidden = !commandMatches(label, search.value)
      if (!button.hidden) matches.push(button)
    }
    for (const group of groups) group.hidden = !group.querySelector('.quick-link:not([hidden])')
    empty.hidden = matches.length > 0
    dialog.scrollTop = 0
    const saved = dialog.querySelector('.saved-commands > div:last-child')
    if (saved) saved.scrollTop = 0
    const term = normalizeCommand(search.value)
    if (matches.length && term) {
      // A saved name containing the command must not take its Enter key.
      const exact = matches.findIndex(button => button.dataset.id === term && button.dataset.act !== 'applySkill')
      select(exact < 0 ? 0 : exact)
    }
  }
  search.oninput = filter
  search.onkeydown = event => {
    if (event.isComposing || event.altKey || event.metaKey || event.ctrlKey) return
    if (event.key === 'Enter') {
      event.preventDefault()
      if (!event.repeat) matches[current]?.click()
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (!matches.length) return
      const step = event.key === 'ArrowDown' ? 1 : -1
      const start = current < 0 && step < 0 ? 0 : current
      select((start + step + matches.length) % matches.length)
    } else if (event.key === 'Escape' && search.value) {
      event.preventDefault()
      event.stopPropagation()
      search.value = ''
      filter()
    }
  }
  filter()
  // Keep the software keyboard closed when opening the menu by touch.
  if (!matchMedia('(pointer: coarse)').matches) search.focus({ preventScroll: true })
}

const mlxLevels = ['off', 'low', 'medium', 'xhigh']
interface ComposerOptions {
  state: () => State
  user: () => User
  api: Api
  notice: Notice
  tools: Record<string, string[]>
  allowed: (key: string) => boolean
  picker: (show: Dialog, dismiss: () => void) => void
}
const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s)
export function composer({ state, user, api, notice, tools, allowed, picker }: ComposerOptions) {
  let mode = 'ask',
    depth = 0,
    kind = '',
    anchor: HTMLButtonElement | null = null
  const admin = () => user().role === 'admin'
  function efforts() {
    const config = state().config
    return config.efforts ?? (config.provider === 'mlx' ? mlxLevels : [])
  }
  function levelText(index: number) {
    const ids = efforts()
    const value = ids[index]
    // MLX has no separate high step, so keep its existing top label.
    if (value === 'xhigh' && !ids.includes('high')) return [levelInfo.high[0], levelInfo.xhigh[1]]
    return levelInfo[value]
  }
  const popup = () => $('#quick')
  function refresh() {
    if (!$('#compose')) return
    const access = $('.mode-btn'),
      model = $<HTMLButtonElement>('.provider')
    if (!access || !model) return
    access.hidden = !admin()
    access.innerHTML = `${icon('shield', 16)}<span>${modes.find((x) => x[0] === mode)![1]}</span>`
    access.dataset.mode = mode
    access.ariaLabel = `${tr('Permissions')} · ` + access.innerText
    const name = label(state().config)
    const current = levelText(depth)
    const compact =
      current && state().config.provider === 'local' ? '<span class="short-model">Muse 1.5</span>' : ''
    model.innerHTML = `<span class="clip">${h(name)}</span>${compact}${current ? `<span class="depth-label">${current[0]}</span>` : ''}${icon('down', 13)}`
    model.ariaLabel = tr('Model') + ' · ' + name + (current ? ' · ' + current[0] : '')
    model.disabled = !admin() && !current
  }
  function close(focus = false) {
    const el = popup()
    if (el) {
      el.hidden = true
      el.replaceChildren()
    }
    anchor?.setAttribute('aria-expanded', 'false')
    if (focus) anchor?.focus({ preventScroll: true })
    kind = ''
    anchor = null
  }
  function position() {
    const el = popup()
    if (!kind || !el || !anchor?.isConnected) return
    const b = anchor.getBoundingClientRect()
    const dock = required('#compose').getBoundingClientRect()
    const right = kind === 'depth' || kind === 'catalog-pop'
    el.style.maxHeight = Math.max(94, b.top - 22) + 'px'
    const left = right ? b.right - el.offsetWidth : Math.max(dock.left, b.left - 5)
    el.style.left = Math.max(10, Math.min(innerWidth - el.offsetWidth - 10, left)) + 'px'
    el.style.bottom = innerHeight - b.top + 8 + 'px'
  }
  function open(name: string, btn: HTMLButtonElement, body: string, title: string) {
    close()
    required('.tools').replaceChildren()
    kind = name
    anchor = btn
    const el = required('#quick')
    el.className = 'quick ' + name
    el.innerHTML = body
    styleChoices(el)
    el.ariaLabel = title
    el.hidden = false
    btn.setAttribute('aria-expanded', 'true')
    el.scrollTop = 0
    position()
    const first = el.querySelector<HTMLElement>('input[type=range], [aria-pressed=true]') || el.querySelector('button')
    first?.focus({ preventScroll: true })
  }
  function permission(btn: HTMLButtonElement) {
    const enabled = state().config.tools.split(',').filter(Boolean)
    const rows = modes
      .map(
        ([id, text, note]) =>
          `<button type="button" class="mode-row" data-act="setMode" data-id="${id}" aria-pressed="${mode === id}"><span>${text}<small>${note}</small></span>${mode === id ? icon('check') : ''}</button>`,
      )
      .join('')
    open(
      'permission',
      btn,
      `<div class="quick-title">${tr('Agent permissions')}</div>${rows}
    <div class="scope-note">${enabled.some((k) => ['write', 'edit', 'move', 'mkdir'].includes(k)) ? tr('Access limited to workspace.') : tr('File writing disabled.')} ${enabled.includes('remember') ? tr('Note writing enabled.') : tr('Note writing disabled.')} ${tr('Plugins and edit suggestions require consent.')}${allowed('mcp') ? ' ' + tools.mcp[2] : ''}${state().project && enabled.includes('organize') ? `<br><b>${tr('Project root')}</b> · ${tr('Ask')}<br>${h(state().project)}` : ''}</div>
    ${button('quickTools', 'tool', `${tr('Tools')} · ${enabled.length} ${tr('of')} ${Object.keys(tools).length - (state().project ? 0 : 1)}`, '', 'quick-link')}`,
      tr('Agent permissions'),
    )
  }
  function toolList(btn: HTMLButtonElement) {
    const c = state().config
    const rows = Object.entries(tools).filter(([k]) => k !== 'organize' || state().project).map(([k, [ic, title]]) => {
      const disabled = unavailable(state(), k)
      const enabled = c.tools.split(',').includes(k) && !(k === 'mcp' && disabled)
      const setup = k === 'mcp' && disabled
        ? `<a class="quick-link" href="#/tools/mcp">${icon('right', 16)}${h(tr('MCP setup guide'))}</a>` : ''
      return `<label class="inline-tool">${icon(ic, 16)}<span class="grow">${h(title)}</span><input type="checkbox" class="switch" data-quick="${k}" ${enabled ? 'checked' : ''} ${disabled ? 'disabled' : ''}></label>${setup}`
    })
    open(
      'permission',
      btn,
      `<div class="row">${ib('quickBack', 'left', tr('Back'))}<b>${tr('Tools')}</b></div><p class="scope-note">${tr('Changes apply to the entire workspace.')}</p>${rows.join('')}`,
      tr('Tools'),
    )
  }
  function model(btn: HTMLButtonElement) {
    if (!efforts().length) return catalog(btn)
    const [title] = levelText(depth)
    open(
      'depth',
      btn,
      `<div class="depth-top">${ib('fast', 'bolt', tr('Fast response'))}<div><strong id="levelName">${title}</strong><button type="button" data-act="catalog" ${admin() ? '' : 'disabled'}>${h(label(state().config))}${admin() ? icon('right', 13) : ''}</button></div>${ib('resetLevel', 'history', tr('Reset level'))}</div>
   <div class="range-track"><div class="range-dots"><i></i><i></i><i></i><i></i></div><input type="range" aria-describedby="levelHint" min="0" max="3" step="1" value="${depth}" aria-label="${tr('Reasoning depth')}"></div>
   <small id="levelHint"></small>`,
      tr('Reasoning depth'),
    )
    level(depth)
  }
  function level(n: number) {
    const [title, hint] = levelText(n)
    depth = n
    const range = required<HTMLInputElement>('.range-track input')
    range.value = String(n)
    range.setAttribute('aria-valuetext', title)
    required('.range-track').style.setProperty('--amount', (n * 100) / 3 + '%')
    required('#levelName').textContent = title
    required('#levelHint').textContent = hint
    refresh()
  }
  function catalog(btn: HTMLButtonElement) {
    if (!admin()) return
    picker(
      (title, html) =>
        open(
          'catalog-pop',
          btn,
          `<div class="row">${efforts().length ? ib('quickModel', 'left', tr('Back')) : ''}<b class="grow">${title}</b>${ib('quickClose', 'close', tr('Close'))}</div>${html}`,
          title,
        ),
      close,
    )
    position()
  }
  function commands(btn: HTMLButtonElement) {
    const links = Object.entries(tools)
      .filter(([key]) => allowed(key))
      .map(([k, [ic, t]]) => button('insert', ic, k === 'list' && state().project ? t + ' · workspace' : t, k, 'quick-link'))
    if (allowed('mcp')) for (const alias of mcpServers(state()))
      links.push(button('insert', 'search', '/mcp ' + alias, 'mcp ' + alias, 'quick-link'))
    if (allowed('read')) links.push(
      button('countFile', 'stats', tr('Count in a file'), 'count', 'quick-link'),
      button('csvQuery', 'table', 'CSV · ' + tr('Sum a column'), 'sum_csv', 'quick-link'),
      button('csvQuery', 'table', 'CSV · ' + tr('Filter rows'), 'select_csv', 'quick-link'),
    )
    if (admin() && mode !== 'read') {
      if (state().config.provider !== 'offline') links.unshift(button('insert', 'plus', tr('Create tool'), 'tool', 'quick-link'))
      links.unshift(button('develop', 'terminal', tr('Develop with Hex'), 'develop', 'quick-link'))
    }
    if (state().project && allowed('list'))
      links.unshift(button('run', 'folder', tr('Project root'), '/project', 'quick-link'))
    if (admin()) links.unshift(button('backgroundTask', 'route', tr('Background task'), 'task', 'quick-link'))
    const shortcuts = [
      ...(allowed('skill') ? state().skills.map(name =>
        button('applySkill', 'skill', name, name, 'quick-link', tr('Use in chat') + ' · ' + name)) : []),
      ...(admin() && mode !== 'read' ? (state().custom || []).map(name =>
        button('insert', 'shield', name, 'use ' + name, 'quick-link', tr('Run tool') + ' · ' + name)) : []),
    ]
    const saved = shortcuts.length ? `<div class="saved-commands" role="group" aria-labelledby="savedTitle">
      <div class="quick-title" id="savedTitle">${tr('Skills')} · ${tr('Rattle tools')}</div>
      <div>${shortcuts.join('')}</div>
    </div>` : ''
    open(
      'commands',
      btn,
      `<div class="command-search">${icon('search', 16)}
         <input type="search" id="commandSearch" role="combobox" autocomplete="off" spellcheck="false"
           aria-autocomplete="list" aria-expanded="true" aria-controls="commandResults"
           placeholder="${h(tr('Search by name'))}" aria-label="${h(tr('Search by name'))}">
       </div>
       <div role="listbox" id="commandResults" aria-label="${h(tr('Commands and tools'))}">
       ${saved}<div role="group" aria-labelledby="commandsTitle">
       <div class="quick-title" id="commandsTitle">${tr('Commands')}</div>${admin() ? button('chatSchedule', 'clock', tr('Schedule a task'), '', 'quick-link') + button('computer', 'monitor', tr('Computer'), '', 'quick-link') : ''}${links.join('')}${button('run', 'terminal', tr('Help'), '/help', 'quick-link')}</div></div>
       <p class="command-empty" role="status" hidden>${h(tr('Nothing matched'))}</p>`,
      tr('Commands'),
    )
    bindCommandSearch(required('#quick'))
  }
  function click(a: string, k: string, btn: HTMLButtonElement) {
    if (a === 'permissions' && admin()) {
      if (kind === 'permission') close()
      else permission(btn)
      return true
    }
    if (a === 'quickModel') {
      if (btn === anchor) close()
      else model(required<HTMLButtonElement>('.provider'))
      return true
    }
    if (a === 'quickCommands') {
      if (kind === 'commands') close()
      else commands(btn)
      return true
    }
    if (!kind || !anchor) return false
    if (a === 'quickTools') toolList(anchor)
    else if (a === 'quickBack') permission(anchor)
    else if (a === 'setMode') {
      mode = k
      close(true)
      refresh()
    } else if (a === 'fast' || a === 'resetLevel') level(0)
    else if (a === 'catalog') catalog(anchor)
    else if (a === 'quickClose' || a === 'close') close(true)
    else {
      if (a === 'insert' || a === 'run' || a === 'applySkill' || a === 'backgroundTask') close()
      return false
    }
    return true
  }
  document.addEventListener('pointerdown', (e) => {
    if (kind && e.target instanceof Element && !e.target.closest('#quick,.bar')) close()
  })
  document.addEventListener('focusin', (e) => {
    if (kind && e.target instanceof Element && !e.target.closest('#quick,.bar')) close()
  })
  document.addEventListener('keydown', (e) => {
    if (kind && !e.isComposing && e.key === 'Escape') {
      e.preventDefault()
      close(true)
    }
  })
  document.addEventListener('input', (e) => {
    if (e.target instanceof HTMLInputElement && e.target.matches('.range-track input')) level(+e.target.value)
  })
  document.addEventListener('change', async (e) => {
    const el = e.target
    if (!(el instanceof HTMLInputElement) || !el.dataset.quick) return
    const cfg = state().config
    const updated = [...document.querySelectorAll<HTMLInputElement>('[data-quick]:checked')]
      .map((t) => t.dataset.quick)
      .join(',')
    const toggles = document.querySelectorAll<HTMLInputElement>('[data-quick]:enabled')
    toggles.forEach((t) => (t.disabled = true))
    try {
      await api('permissions', { tools: updated })
      cfg.tools = updated
      if (state().config !== cfg) state().config.tools = updated
      if (!updated.split(',').includes('mcp')) dismissMcpMatches()
      if (anchor && kind === 'permission' && popup()?.querySelector('.mode-row')) permission(anchor)
    } catch (err) {
      el.checked = !el.checked
      notice(errorMessage(err))
    } finally {
      toggles.forEach((t) => (t.disabled = false))
    }
  })
  window.addEventListener('resize', position)
  return {
    click,
    refresh,
    close,
    reset() {
      close()
      mode = 'ask'
      depth = 0
    },
    consume() {
      const options = { access: admin() ? mode : 'read', effort: efforts()[depth] ?? 'off' }
      close()
      if (['auto', 'full'].includes(mode)) mode = 'ask'
      refresh()
      return options
    },
    readOnly: () => mode === 'read',
  }
}
