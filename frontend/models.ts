import { errorMessage, required } from './dom.js'
import type { Config, State, Api, Dialog } from './types.js'
import { tr, localized } from './i18n.js'
import { h, button, ib } from './controls.js'
import { icon } from './art.js'

export const providers: Record<string, string> = localized(() => ({
  mlx: tr('MLX on this Mac'),
  local: tr('Local API'),
  openai: 'OpenAI',
  codex: 'Codex',
  deepseek: 'DeepSeek',
  openrouter: 'OpenRouter',
  relay: tr('Operator'),
  offline: tr('No model'),
}))
const codexCommand = './ratchet codex'
const requiresKey = (p: string) => ['openai', 'deepseek', 'openrouter'].includes(p)
const noModel = (p: string) => p === 'relay' || p === 'offline'
export const label = (c: Config) => (c.provider === 'mlx' ? 'Qwen3.8-27B' : c.model || providers[c.provider])
const description: Record<string, string> = localized(() => ({
  mlx: tr('On this Mac · MLX · 4-bit'),
  local: tr('Local server'),
  codex: tr('Provider will receive chat context upon sending.'),
  offline: tr('Commands available via /'),
  relay: tr('Responses entered manually'),
}))
export function connection(s: State & { totalTools: number }) {
  const c = s.config
  const canTest = !noModel(c.provider) && c.provider !== 'codex'
  const status = c.provider === 'codex'
    ? `<code>${codexCommand}</code>`
    : canTest ? tr('Check model response with the button above.') : tr('Model not in use')
  return `<section class="connection">
  <div class="model-title"><div class="chip-icon">${icon('model', 24)}</div><div class="grow"><h2>${h(label(c))}</h2><p>${h(description[c.provider] || providers[c.provider])}</p></div></div>
  <div class="model-actions">${button('picker', 'settings', noModel(c.provider) ? tr('Select model') : tr('Change model'), '', 'primary')}${canTest ? button('probe', 'log', tr('Check')) : ''}</div>
  <div class="model-status" id="probeResult" role="status">${status}</div>
  </section>
  <h2 class="section-title">${tr('Agent settings')}</h2>
  <form id="limits" class="pref-line"><div class="grow"><label for="steps">${tr('Step limit')}</label><p>${tr('Number of model calls allowed per task.')}</p></div>
  <div class="stepper">${ib('minus', 'minus', tr('Decrease'))}<input id="steps" name="steps" type="number" value="${h(c.steps)}" min="1" max="40" required>${ib('plus', 'plus', tr('Increase'))}</div></form>
  <div class="pref-line"><div class="grow"><h3>${tr('Tool permissions')}</h3><p>${tr('Available')} ${c.tools.split(',').filter(Boolean).length} ${tr('of')} ${s.totalTools}</p></div>${button('page', 'shield', tr('Configure'), 'tool')}</div>
  <h2 class="section-title">${tr('Storage')}</h2>
  <div class="pref-line storage">${icon('memory', 19)}<div class="grow">${h(s.database === 'postgresql' ? 'PostgreSQL' : s.database)}</div><span class="live">${tr('Connected')}</span></div>`
}

function preferred(p: string, ids: string[]) {
  const preferred =
    p === 'openai'
      ? ['gpt-4.1-mini', 'gpt-4o-mini', 'gpt-4.1', 'gpt-4o']
      : p === 'deepseek'
        ? ['deepseek-chat', 'deepseek-v4-flash']
        : p === 'openrouter'
          ? ['openai/gpt-4.1-mini', 'openai/gpt-4o-mini', 'openrouter/auto']
          : []
  return preferred.find((x) => ids.includes(x)) || ids[0]
}

// One dialog for the composer and settings. The saved model stays active until
// the user commits a valid selection. Ignore late replies from previous keys.
export function pick(c: Config, api: Api, dialog: Dialog, save: (values: Record<string, string>) => Promise<void>,
                     initial = c.provider) {
  const options = Object.entries(providers)
    .map(([v, n]) => `<option value="${v}" ${v === initial ? 'selected' : ''}>${n}</option>`)
    .join('')
  dialog(
    tr('Model selection'),
    `<form id="picker">
  <label>${tr('Provider')}<select name="provider">${options}</select></label>
  <div class="source-slot">
   <label id="credential"><span></span><div class="password"><input type="password" autocomplete="off" name="token" maxlength="4096" spellcheck="false">${ib('reveal', 'eye', tr('Show key'))}</div></label>
   <div id="sourceHint"></div>
  </div>
  <div class="model-slot">
   <div class="row"><label for="modelChoice" class="grow">${tr('Model')}</label>${button('manual', null, tr('Enter manually'), '', 'link')}</div>
   <div class="catalog"><select name="model" id="modelChoice"></select><input name="custom" aria-label="${tr('Custom model')}" placeholder="${tr('Model name')}" maxlength="160" spellcheck="false" hidden>${ib('reloadModels', 'refresh', tr('Refresh list'))}</div>
  </div>
  <label id="callFormat" hidden>${tr('Tool calls')}
    <select name="toolProtocol">
      <option value="auto">${tr('Auto-select')}</option><option value="native">OpenAI · tool_calls</option><option value="json">JSON</option>
    </select>
  </label>
  <div id="lookup" role="status"></div>
  <div class="save-row">${button('close', null, tr('Cancel'))}<button class="primary" type="submit">${tr('Select')}</button></div>
 </form>`,
  )
  const f = required<HTMLFormElement>('#picker')
  const el = <T extends HTMLElement = HTMLElement>(sel: string) => required<T>(sel, f)
  const provider = el<HTMLSelectElement>('[name=provider]')
  const model = el<HTMLSelectElement>('[name=model]')
  const custom = el<HTMLInputElement>('[name=custom]')
  const protocol = el<HTMLSelectElement>('[name=toolProtocol]')
  protocol.value = c.toolProtocol ?? 'auto'
  const token = el<HTMLInputElement>('[name=token]')
  const credential = () => token.disabled ? '' : token.value.trim()
  const manual = el('[data-act=manual]'),
    reload = el('[data-act=reloadModels]'),
    status = el('#lookup'),
    submit = el<HTMLButtonElement>('[type=submit]')
  let seq = 0,
    timer: number | undefined,
    customMode = false,
    loaded = false
  const modal = f.closest('dialog')
  modal?.addEventListener('close', function clearPicker() {
    if (modal.open && f.isConnected) return
    ++seq
    clearTimeout(timer)
    token.value = ''
    modal.removeEventListener('close', clearPicker)
  })
  function say(msg: string, error = false) {
    status.classList.toggle('danger', error)
    status.textContent = msg
  }
  function valid() {
    const p = provider.value
    const saved = c.provider === p && c.key
    const hasKey = !requiresKey(p) || saved || credential()
    const chosen = customMode ? custom.value.trim() : loaded ? model.value : ''
    el('#callFormat').hidden = p !== 'local' || chosen.toLowerCase() === 'muse-glimmer-1.5-30b'
    submit.disabled = !hasKey || (!noModel(p) && !chosen)
  }
  function resetList(msg: string) {
    loaded = false
    model.replaceChildren(new Option(msg, ''))
    model.disabled = true
    valid()
  }
  async function load() {
    clearTimeout(timer)
    if ((modal && !modal.open) || !f.isConnected) return
    const ticket = ++seq,
      p = provider.value
    if (noModel(p)) {
      resetList(tr('Not required'))
      return say(description[p])
    }
    if (requiresKey(p) && !credential() && !(p === c.provider && c.key)) {
      resetList(tr('Auto-select'))
      return say(tr('Enter key. Ratchet will fetch available models from provider.'))
    }
    if (customMode) {
      valid()
      return say(tr('Specify model name on provider server.'))
    }
    resetList(tr('Loading models…'))
    say(tr('Fetching list without sending messages.'))
    try {
      const ids = await api('models', { provider: p, token: credential() })
      if (ticket !== seq || !f.isConnected) return
      if (!ids.length || (p === 'codex' && (ids.length !== 1 || ids[0] !== providers.codex)))
        return say(tr('Provider has no available models.'), true)
      const auto = preferred(p, ids)
      const current = c.provider === p && ids.includes(c.model) ? c.model : auto
      const sorted = [auto, ...ids.filter((x) => x !== auto).sort()]
      model.replaceChildren(...sorted.map((id) => new Option(id, id)))
      model.value = current
      model.disabled = ids.length === 1
      loaded = true
      valid()
      if (p === 'codex') return say(`${tr('Model available')} · ${codexCommand}`)
      const info = requiresKey(p) ? tr('Provider will receive chat context upon sending.') : ''
      say(
        (current === auto ? `${tr('Model selected automatically.')} ` : `${tr('Current model selected.')} `) +
          info,
      )
    } catch (e) {
      if (ticket !== seq || !f.isConnected) return
      resetList(tr('No model list'))
      say(errorMessage(e), true)
    }
  }
  function changeProvider() {
    const p = provider.value
    customMode = false
    token.value = custom.value = ''
    token.disabled = !requiresKey(p) && p !== 'local'
    token.type = 'password'
    const eye = el('[data-act=reveal]')
    eye.ariaPressed = 'false'
    eye.ariaLabel = eye.title = tr('Show key')
    token.placeholder =
      p === c.provider && c.key
        ? tr('Saved · enter to replace')
        : p === 'local'
          ? tr('Optional')
          : `${tr('Paste key')} ` + providers[p]
    el('#credential span').textContent = tr('API key')
    el('#credential').hidden = token.disabled
    el('#sourceHint').hidden = !token.disabled
    el('#sourceHint').textContent =
      p === 'mlx'
        ? tr('Model runs on this Mac. Messages stay on device.')
        : description[p] || ''
    custom.hidden = true
    model.hidden = false
    manual.textContent = tr('Enter manually')
    manual.hidden = token.disabled
    reload.hidden = noModel(p)
    load()
  }
  manual.onclick = (event) => {
    event.stopPropagation()
    if (manual.hidden) return
    customMode = !customMode
    custom.hidden = !customMode
    model.hidden = customMode
    manual.textContent = customMode ? tr('Select from list') : tr('Enter manually')
    reload.hidden = customMode
    load()
    if (customMode) custom.focus()
  }
  reload.onclick = load
  provider.onchange = changeProvider
  model.onchange = () => {
    valid()
    say(`${tr('Model selected')} ` + model.value)
  }
  custom.oninput = valid
  token.oninput = () => {
    ++seq
    clearTimeout(timer)
    if (customMode) return valid()
    resetList(tr('Auto-select'))
    timer = setTimeout(load, 650)
  }
  f.onsubmit = async (e) => {
    e.preventDefault()
    e.stopPropagation()
    if (submit.disabled) return
    const p = provider.value
    submit.disabled = true
    provider.disabled = true
    say(tr('Saving connection…'))
    try {
      const selected = customMode ? custom.value.trim() : model.value
      await save({
        provider: p,
        model: p === 'codex' ? providers.codex : noModel(p) ? '' : selected,
        token: credential(),
        ...(p === 'local' ? { toolProtocol: el('#callFormat').hidden ? 'auto' : protocol.value } : {}),
      })
    } catch (err) {
      provider.disabled = false
      valid()
      say(errorMessage(err), true)
    }
  }
  changeProvider()
}
