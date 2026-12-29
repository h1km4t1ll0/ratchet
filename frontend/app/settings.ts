import { required, errorMessage } from '../dom.js'
import { dismissMcpMatches } from '../chat/mcp.js'
import type { Change } from '../types.js'
import { tr } from '../i18n.js'
import { pick, label } from '../models.js'
import { h, ib } from '../controls.js'
import type { Workspace, Commands } from './workspace.js'
import { find as $ } from '../dom.js'

export function modelSettings(app: Workspace) {
  const { api, dialog, modal, notice, render } = app
  async function connectionStatus() {
    const target = $('#probeResult')
    const { provider, model } = app.state.config
    if (!target || !['mlx', 'local'].includes(provider)) return
    target.textContent = tr('Checking availability…')
    try {
      const ids = await api('models', { provider })
      if (target.dataset.probed) return
      target.textContent = ids.includes(model) ? tr('Model available') : tr('Server available, select a model')
      if (ids.includes(model)) target.classList.add('live')
    } catch (e) {
      if (!target.dataset.probed) target.textContent = errorMessage(e)
    }
  }
  let stepTimer: number
  async function saveSteps(el = $<HTMLInputElement>('#steps')) {
    clearTimeout(stepTimer)
    if (!el || !el.reportValidity() || el.value === app.state.config.steps) return
    const steps = el.value
    try {
      await api('limits', { steps })
      app.state.config.steps = steps
    } catch (e) {
      el.value = app.state.config.steps
      notice(errorMessage(e))
    }
  }
  function openPicker(show = dialog, dismiss = () => modal.close(), target?: { provider: string; selected(): void }) {
    if (app.user.role !== 'admin') return
    if (app.state.busy || app.pending) return notice(tr('Wait for the task to complete'))
    if (!modal.open) modal.querySelector('#picker')?.remove()
    pick(app.state.config, api, show, async (data) => {
      const f = $('#picker')
      if (!f || (f.closest('dialog') && !modal.open)) return
      await api('connection', data)
      const resume = target && f.isConnected && modal.open && target.provider === data.provider
      if (f.isConnected) dismiss()
      await render()
      notice(`${tr('Selected')} · ` + label(app.state.config))
      if (resume && target.provider === app.state.config.provider) target.selected()
    }, target?.provider)
  }

  function showPatch(text: Change, status = 'ready') {
    const cmd =
      (app.user.tenant === 'default' ? '' : 'RATCHET_TENANT=' + app.user.tenant + ' ') + './ratchet review ' + text.id
    const next =
      status === 'ready'
        ? `<p>${tr('Build separately')}</p><section class="snippet"><div class="row"><small class="grow">${tr('Terminal')}</small>${ib('snippet', 'copy', tr('Copy command'))}</div><pre>${h(cmd)}</pre></section>`
        : `<p>${status === 'present' ? tr('The proposed snippet is already in the code.') : tr('Source code has changed. Request a new edit.')}</p>`
    return dialog(
      `${tr('Change')} ` + text.module + '.rt',
      `${text.task ? '<p>' + h(text.task) + '</p>' : ''}<p>${tr('Before')}</p><pre class="removed">${h(text.old)}</pre><p>${tr('Suggestion')}</p><pre class="added">${h(text.input)}</pre><p>${tr('How to verify')}</p><div class="pre">${h(text.test)}</div>${next}`,
    )
  }

  function step(direction: 'minus' | 'plus') {
    const el = required<HTMLInputElement>('#steps')
    if (direction === 'minus') el.stepDown()
    else el.stepUp()
    clearTimeout(stepTimer)
    stepTimer = setTimeout(() => saveSteps(el), 220)
    return
  }

  document.addEventListener('change', async (e) => {
    const el = e.target
    if (!(el instanceof HTMLInputElement || el instanceof HTMLSelectElement)) return
    if (el.id === 'steps') return saveSteps()
    if (el.name === 'module')
      required('#generate .primary').textContent = el.value ? tr('Prepare patch') : tr('Prepare skill')
    if (!(el instanceof HTMLInputElement) || !el.dataset.tool) return
    const tools = [...document.querySelectorAll<HTMLInputElement>('[data-tool]:checked')].map((x) => x.dataset.tool).join(',')
    try {
      await api('permissions', { tools })
      app.state.config.tools = tools
      if (!tools.split(',').includes('mcp')) dismissMcpMatches()
      const aliases = $('.mcp-servers')
      if (aliases && el.isConnected) aliases.hidden = !tools.split(',').includes('mcp')
    } catch (err) {
      el.checked = !el.checked
      notice(errorMessage(err))
    }
  })

  const actions: Commands = {
    minus: () => step('minus'),
    plus: () => step('plus'),
    async patch(k) {
      return showPatch(await api('patch', { id: k }), app.state.patches?.find((x) => x.id === k)?.status)
    },
    async probe() {
      if (app.state.config.provider === 'codex') return
      const result = required('#probeResult')
      const btn = required<HTMLButtonElement>('[data-act=probe]')
      result.dataset.probed = '1'
      result.className = 'model-status'
      btn.disabled = true
      result.textContent = tr('Waiting for model response…')
      try {
        const response = await api('probe')
        result.textContent = `${tr('Response received in')} ` + (response / 1000).toFixed(2) + ` ${tr('s')}`
        result.className = 'model-status live'
      } catch (e) {
        result.className = 'model-status danger'
        result.textContent = errorMessage(e)
      } finally {
        btn.disabled = false
      }
      return
    },
  }
  return { actions, connectionStatus, openPicker, saveSteps, showPatch }
}
