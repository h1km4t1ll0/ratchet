import type { DevelopmentInfo, Notice } from '../types.js'
import { selectQuantity } from '../hex/event-result.js'
import { locale, tr } from '../i18n.js'
import { icon } from '../art.js'
import { h } from '../controls.js'
import { required } from '../dom.js'

export function pinned(base: string) {
  return `<div class="develop-pin">${tr('Pinned revision')}<code>${h(base)}</code></div>`
}

function option(value: string, label: string, budget: string, symbol: 'bolt' | 'route') {
  return `<label><input type="radio" name="developMode" value="${value}" autocomplete="off"
      aria-label="${h(label)}" aria-describedby="budget-${value}">
    ${icon(symbol, 17)}<span>${h(label)}<small id="budget-${value}">${h(budget)}</small></span></label>`
}

function choices(info: DevelopmentInfo, restored: boolean, missionOnly: boolean) {
  const files = info.files.map(path => `<label><input type="checkbox" autocomplete="off"><code>${h(path)}</code></label>`)
  const modes = info.focusBytes && Object.keys(info.focusBytes).length ? `
    <fieldset class="develop-mode" aria-label="${h(tr('Task options'))}">
      ${option('focused', tr('Focused'), tr('Up to 4 calls'), 'bolt')}
      ${option('full', tr('Full research'), tr('Up to 16 calls'), 'route')}
    </fieldset>` : ''
  const consent = modes ? `
    <span data-share="empty">${h(tr('Select files to see what Codex will receive.'))}</span>
    <span data-share="focused">${h(tr('Codex receives your goal and the entire selected file. Up to 4 model calls, including independent review.'))}</span>
    <span data-share="blocked" class="develop-confirm">${h(tr('Focused mode needs one file and a goal that fit together. Choose Full research to continue with this selection.'))}</span>` : ''
  return `${missionOnly ? `<p class="develop-paired">${icon('check', 16)}${h(tr('The development bridge is connected.'))}</p>` : ''}
    <label>${tr('What should change?')}<textarea rows="3" autocomplete="off" aria-describedby="goalSize goalError"></textarea></label>
    <div class="develop-size">
      <span id="goalError" role="alert"></span><span id="goalSize"></span>
    </div>
    ${restored ? `<p class="develop-confirm">${h(tr('Review the files again before starting.'))}</p>` : ''}
    <fieldset><legend>${tr('Allowed files')}</legend><div>${files.join('')}</div></fieldset>
    ${modes}
    ${pinned(info.base)}
    <div id="developConsent">
      ${missionOnly ? `<p>${icon('model', 16)}${h(tr('This mission uses Codex. Chats and scheduled tasks keep their current model.'))}</p>` : ''}
      <p>${icon('send', 16)}<span id="developShare" aria-live="polite">
        ${consent}
        <span data-share="full">${h(tr('Codex receives only your goal and the files you select. Up to 16 model calls.'))}</span>
      </span></p>
      <p>${icon('shield', 16)}${tr('Hex runs full checks on a private draft. Your checkout stays unchanged.')}</p>
      ${info.lowMemory === true ? `<p class="develop-memory">${tr('Docker has less than 3 GiB of memory. A Rattle proof may fail after you spend Codex calls. Consider increasing Docker memory first.')}</p>` : ''}
    </div>
    <div class="develop-actions"><button type="button" class="primary" aria-describedby="developConsent" disabled>
      ${icon('play', 16)}${tr('Start mission')}</button></div>`
}

// Measure the trimmed goal sent to the Rattle engine, including multibyte
// characters. Re-read all fields on submit, even after a valid input event.
export function missionForm(root: HTMLElement, info: DevelopmentInfo, missionOnly: boolean, draft: string, edited?: string) {
  root.innerHTML = choices(info, edited !== undefined, missionOnly)
  const goal = required<HTMLTextAreaElement>('textarea', root)
  const boxes = [...root.querySelectorAll<HTMLInputElement>('input[type=checkbox]')]
  const mode = root.querySelector<HTMLFieldSetElement>('.develop-mode')
  const notices = root.querySelectorAll<HTMLElement>('#developShare [data-share]')
  let preference: 'focused' | 'full' | undefined
  const start = required<HTMLButtonElement>('.primary', root)
  const size = required('#goalSize', root)
  const error = required('#goalError', root)
  const limit = 4096
  const encoder = new TextEncoder()
  goal.value = edited ?? draft

  // Never raise an already selected four-call allowance as the goal or
  // files change. Explicitly choosing full research lifts that restriction.
  function route(files: string[], bytes: number) {
    if (!mode) return 'full'
    const focus = required<HTMLInputElement>('[value=focused]', mode)
    const full = required<HTMLInputElement>('[value=full]', mode)
    const allowed = files.length === 1 && bytes <= (info.focusBytes?.[files[0]] ?? -1)
    if (allowed && !preference) preference = 'focused'
    focus.disabled = !allowed
    full.disabled = !files.length
    focus.checked = !!files.length && preference === 'focused'
    full.checked = !!files.length && !focus.checked
    if (!files.length) return 'empty'
    if (!focus.checked) return 'full'
    return allowed ? 'focused' : 'blocked'
  }

  function selection() {
    const text = goal.value.trim()
    const bytes = encoder.encode(text).length
    const excess = bytes > limit
    const files = info.files.filter((_, n) => boxes[n].checked)
    const choice = route(files, bytes)
    for (const note of notices) {
      const hidden = String(note.dataset.share !== choice)
      if (note.ariaHidden !== hidden) note.ariaHidden = hidden
    }
    size.textContent = bytes.toLocaleString(locale) + ' / ' + limit.toLocaleString(locale) + ' ' + tr('UTF-8 bytes')
    goal.setAttribute('aria-invalid', String(excess))
    const message = excess ? tr('Shorten the goal to 4,096 bytes.') : ''
    if (error.textContent !== message) error.textContent = message
    start.disabled = excess || !text || !files.length || choice === 'blocked'
    if (start.disabled) return
    return { run: info.token, base: info.base, goal: text, files, focused: choice === 'focused' ? true : undefined } as const
  }
  goal.oninput = selection
  for (const box of boxes) box.onchange = selection
  if (mode) mode.onchange = event => {
    if (event.isTrusted) preference = required<HTMLInputElement>('[value=full]', mode).checked ? 'full' : 'focused'
    selection()
  }
  selection()
  if (!matchMedia('(pointer: coarse)').matches) goal.focus({ preventScroll: true })
  return { start, goal, selection }
}

// Keep file names inside the dialog. Only the operator can start a bridge,
// which checks the proposed scope against the committed checkout on the host.
function allowedSource(path: string) {
  return path.length <= 512 && /^src\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.rt$/.test(path) &&
    !/(?:^|[/_-])(?:secrets?|credentials?|passwords?|keys?|tokens?)(?:[/_.-]|$)/i.test(path)
}

function bridgeCommand(tenant: string, value: string) {
  const paths = value.replace(/\n$/, '').split('\n')
  if (paths.length > 8 || new Set(paths).size !== paths.length || !paths.every(allowedSource)) return ''
  // Pin even the default tenant. The host shell may export a different one.
  return 'RATCHET_TENANT=' + tenant + ' ./ratchet codex --develop ' + paths.join(' ')
}

// Suggestions come only from the unsent draft. Never turn a substring of
// an absolute path, URL, traversal or longer filename into a file grant.
function mentions(message: string) {
  const found = new Set<string>()
  const names = /(?:^|\s)[`"'(\[«]?(src\/[A-Za-z0-9_/-]{1,505}\.rt)[`"'\])»]?[.,!?]?(?=\s|$)/g
  for (const [, path] of message.matchAll(names)) {
    if (allowedSource(path)) found.add(path)
    if (found.size === 8) break
  }
  return Array.from(found)
}

export function bridgeSetup(root: HTMLElement, tenant: string, message: string, active: () => boolean, notice: Notice) {
  let draft = ''
  const found = mentions(message)
  const options = found.length ? found : ['src/tasks/restart.rt']
  const label = found.length ? tr('From your message') : tr('Example file')
  return (unavailable: string, refresh: () => void) => {
    const valid = typeof tenant === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(tenant)
    const fields = valid ? `<p>${h(tr('Choose which files this workspace can share with Codex.'))}</p>
      <div class="bridge-sources" role="group" aria-label="${h(label)}">
        <small>${h(label)}</small>
        ${options.map(path => `<button type="button" aria-pressed="false">${icon('plus', 15)}<code>${h(path)}</code></button>`).join('')}
      </div>
      <label>${h(tr('Allowed files'))}
        <textarea placeholder="src/…" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false"
          aria-describedby="bridgePaths" rows="2"></textarea></label>
      <p id="bridgePaths" aria-live="polite"></p>
      <section class="snippet"><div class="row"><small class="grow">${h(tr('Terminal'))}</small>
        <button type="button" class="quiet" disabled>${icon('copy', 15)}${h(tr('Copy command'))}</button></div>
        <pre dir="ltr"></pre></section>
      <p>${h(tr('Run this command from the Ratchet checkout and leave it running.'))}</p>`
      : `<p>${h(unavailable)}</p>`
    root.innerHTML = `<div class="develop-setup"><h3>${icon('terminal')}${tr('Connect the development bridge')}</h3>
      ${fields}<button type="button" class="secondary">${icon('refresh', 16)}${tr('Check status')}</button></div>`
    required('.secondary', root).onclick = refresh
    if (!valid) return
    const paths = required<HTMLTextAreaElement>('textarea', root)
    const hint = required('#bridgePaths', root)
    const output = required('pre', root)
    const copy = required<HTMLButtonElement>('.snippet button', root)
    const choices = root.querySelectorAll<HTMLButtonElement>('.bridge-sources button')
    const current = () => active() && root.contains(paths)
    const selected = () => paths.value ? paths.value.replace(/\n$/, '').split('\n') : []
    function update() {
      if (!current()) return
      draft = paths.value
      const command = bridgeCommand(tenant, draft)
      const files = selected()
      choices.forEach((button, i) => {
        const pressed = files.includes(options[i])
        button.disabled = !!draft && (!command || (!pressed && files.length >= 8))
        if (button.getAttribute('aria-pressed') === String(pressed)) return
        button.setAttribute('aria-pressed', String(pressed))
        required('svg', button).outerHTML = icon(pressed ? 'check' : 'plus', 15)
      })
      paths.setAttribute('aria-invalid', String(!!draft && !command))
      copy.disabled = !command
      output.textContent = command
      const message = !draft || command ? tr('Enter up to 8 paths under src/, one .rt file per line.')
        : tr('Use distinct Rattle paths without spaces or private filenames.')
      if (hint.textContent !== message) hint.textContent = message
    }
    paths.value = draft
    paths.oninput = update
    choices.forEach((button, i) => {
      button.onclick = event => {
        if (!event.isTrusted || !current() || !root.contains(button) || button.disabled) return
        if (paths.value !== draft || button.textContent !== options[i]) return update()
        const files = selected(), path = options[i]
        paths.value = (files.includes(path) ? files.filter(item => item !== path) : [...files, path]).join('\n')
        update()
      }
    })
    update()
    copy.onclick = async event => {
      if (!event.isTrusted || !current() || copy.disabled) return
      const command = bridgeCommand(tenant, paths.value)
      if (!command || command !== output.textContent) return update()
      try {
        await navigator.clipboard.writeText(command)
        if (current() && output.textContent === command) notice(tr('Copied'))
      } catch {
        if (current() && output.textContent === command) selectQuantity(output, notice)
      }
    }
  }
}
