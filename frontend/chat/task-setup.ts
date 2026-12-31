import { icon } from '../art.js'
import { h } from '../controls.js'
import { required } from '../dom.js'
import { locale, tr } from '../i18n.js'
import { autoResumeHint, autoResumeTitle } from './task-review.js'

function stepper(name: 'phases' | 'callLimit', label: string, range: string) {
  const phases = name === 'phases'
  const attrs = phases ? 'value="3" min="2" max="12"' : 'aria-describedby="taskLimitHint"'
  const change = (up: boolean) => `<button type="button" class="icon" data-step="${name}:${up ? 'up' : 'down'}"
    aria-label="${h((up ? tr('Increase') : tr('Decrease')) + ' · ' + label)}">${icon(up ? 'plus' : 'minus', 16)}</button>`
  return `<div class="phase-limit task-control">
    <label for="task-${name}">${label}<small id="${phases ? 'phaseRange' : 'taskRange'}">${range}</small></label>
    <div class="stepper">${change(false)}
      <input id="task-${name}" type="number" name="${name}" ${attrs} required step="1" autocomplete="off">
      ${change(true)}
    </div>
  </div>`
}

export function taskOptions(steps: number, provider: string) {
  const pairing = ['local', 'openai', 'deepseek', 'openrouter', 'codex'].includes(provider)
    ? `<label class="phase-limit"><span class="grow"><span>${tr('Run independent phases in pairs')}</span>
        <small>${tr('Phases')} · 4–12</small></span>
        <input type="checkbox" class="switch" name="parallelism"></label>` : ''
  const retryHint = provider === 'codex'
    ? tr('Wait for the same Codex host before sending. Hex never resends a dispatched Codex request.')
    : tr('After a saved observation, wait 1, 5 or 15 minutes. Each retry counts toward the original limit.')
  return `<div class="task-budget">
    ${stepper('phases', tr('Phases'), '2–12')}
    ${stepper('callLimit', tr('Model attempt limit'), '')}
    <div class="budget-choices" role="group" aria-label="${h(tr('Model attempt limit'))}" hidden>
      <button type="button" data-budget="min">${tr('Minimum')}<b></b></button>
      <button type="button" data-budget="max">${tr('Default limit')}<b></b></button>
    </div>
    <small id="minimumHint" hidden>${tr('One attempt per phase. Review and file checks have separate allowances. No spare attempts for tools or corrections.')}</small>
    <small id="taskLimitHint">${tr('Failed and cancelled calls count toward the limit.')}</small>
  </div>
  <details class="task-options">
    <summary>${icon('settings', 17)}<span>${tr('Task options')}
      <small>${pairing ? tr('Timing, parallel work, review and recovery') : tr('Timing, review and recovery')}</small>
      <small class="option-values" hidden></small></span>${icon('down', 16)}</summary>
    <div class="option-fields">
    ${intervalOptions()}
    ${pairing}
    ${reviewOption(steps)}
    <label class="phase-limit">
      <span class="grow"><span id="autoResumeTitle">${autoResumeTitle()}</span><small id="autoResumeHint">${autoResumeHint()}</small></span>
      <input type="checkbox" class="switch" name="autoResume" autocomplete="off"
        aria-labelledby="autoResumeTitle" aria-describedby="autoResumeHint">
    </label>
    <label class="phase-limit" id="providerRetryOption" hidden>
      <span class="grow"><span id="providerRetryTitle">${tr('Retry temporary provider failures')}</span>
        <small id="providerRetryHint">${retryHint}</small></span>
      <input type="checkbox" class="switch" name="retryProvider" autocomplete="off" disabled
        aria-labelledby="providerRetryTitle" aria-describedby="providerRetryHint"
        ${provider === 'relay' || provider === 'offline' ? 'data-unavailable' : ''}>
    </label>
    </div>
  </details>`
}

function waitDuration(minutes: number, unitDisplay: 'long' | 'short') {
  const parts: string[] = []
  for (const [unit, scale] of [['day', 1440], ['hour', 60], ['minute', 1]] as const) {
    const count = Math.floor(minutes / scale)
    if (count) parts.push(new Intl.NumberFormat(locale, { style: 'unit', unit, unitDisplay }).format(count))
    minutes %= scale
  }
  return new Intl.ListFormat(locale, { style: 'narrow', type: 'unit' }).format(parts)
}

function intervalOptions() {
  const choices = [1, 5, 15, 30, 60, 180, 360, 720, 1440].map(minutes =>
    `<option value="${minutes}">${h(waitDuration(minutes, 'long'))}</option>`)
  return `<label>${tr('Time between observations')}
    <select name="intervalMinutes" autocomplete="off" aria-describedby="intervalHint">
      <option value="">${tr('No delay')}</option>${choices.join('')}
      <option value="custom">${tr('Custom interval')}</option>
    </select>
    <small id="intervalHint">${tr('Use at least 3 phases, one at a time. Hex starts now and summarizes right after the last observation.')}</small>
  </label>
  <label class="phase-limit" id="customInterval" hidden>
    <span>${tr('Interval in minutes')}<small>1–1440</small></span>
    <input type="number" name="customInterval" autocomplete="off" min="1" max="1440" step="1" required disabled>
  </label>`
}

// A pair would collect both observations at once. Keep the two opt-ins
// mutually exclusive, without changing the budget or restart policy.
export function taskTiming(form: HTMLFormElement, phases: HTMLInputElement) {
  const pair = form.querySelector<HTMLInputElement>('[name=parallelism]')
  const interval = required<HTMLSelectElement>('[name=intervalMinutes]', form)
  const option = required('#customInterval', form)
  const custom = required<HTMLInputElement>('[name=customInterval]', form)
  const restart = required<HTMLInputElement>('[name=autoResume]', form)
  const retry = required<HTMLInputElement>('[name=retryProvider]', form)
  const retryOption = required('#providerRetryOption', form)
  // Keep the total in view beside the submit controls on a narrow screen.
  required('.hex-bottom', form).insertAdjacentHTML('beforebegin', `
    <div id="taskWait" class="task-status" aria-live="polite" aria-atomic="true" hidden>
      <span>${tr('Minimum total wait')}</span><strong></strong>
    </div>`)
  const wait = required('#taskWait', form)
  const total = required('strong', wait)
  function preview(minutes?: number) {
    // The first observation and the final synthesis have no preceding gap.
    const gaps = phases.valueAsNumber - 2
    const value = !minutes ? '' : gaps === 1 ? waitDuration(minutes, 'short')
      : `${gaps.toLocaleString(locale)} × ${waitDuration(minutes, 'short')} = ${waitDuration(gaps * minutes, 'short')}`
    wait.hidden = !value
    if (total.textContent !== value) total.textContent = value
  }
  function update() {
    if (pair) {
      pair.disabled = !phases.validity.valid || phases.valueAsNumber < 4 || !!interval.value
      if (pair.disabled) pair.checked = false
    }
    if (phases.validity.valid && phases.valueAsNumber < 3) {
      interval.value = ''
      custom.value = ''
    }
    interval.disabled = !phases.validity.valid || phases.valueAsNumber < 3 || !!pair?.checked
    option.hidden = interval.value !== 'custom'
    custom.disabled = option.hidden || interval.disabled
    const valid = custom.disabled || custom.validity.valid
    retryOption.hidden = !restart.checked || interval.disabled || !interval.value || !valid || retry.hasAttribute('data-unavailable')
    retry.disabled = retryOption.hidden
    if (retry.disabled) retry.checked = false
    preview(valid ? request().intervalMinutes : undefined)
    return valid
  }
  function request() {
    if (pair?.checked && !pair.disabled) return { parallelism: 2 }
    if (interval.disabled || !interval.value) return {}
    const intervalMinutes = interval.value === 'custom' ? custom.valueAsNumber : Number(interval.value)
    return retry.checked && !retry.disabled && restart.checked ? { intervalMinutes, retryProvider: 1 } : { intervalMinutes }
  }
  return { update, request }
}

function reviewOption(steps: number) {
  const hint = steps > 1
    ? tr('One extra attempt lets the model check the answer before posting. Two more allow one correction and a second check.')
    : tr('Set the step limit to at least 2 to enable review.')
  return `<label class="phase-limit">
    <span class="grow"><span id="reviewTitle">${tr('Review the final answer')}</span><small id="reviewHint">${hint}</small></span>
    <input type="checkbox" class="switch" name="review" aria-labelledby="reviewTitle" aria-describedby="reviewHint"
      ${steps > 1 ? '' : 'disabled'}>
  </label>
  <label class="phase-limit" id="inspectOption" hidden>
    <span class="grow"><span id="inspectTitle">${tr('Check against a workspace file')}</span><small id="inspectHint"></small></span>
    <input type="checkbox" class="switch" name="inspect" autocomplete="off" disabled
      aria-labelledby="inspectTitle" aria-describedby="inspectHint">
  </label>`
}

// Keep permissions and delays visible even when the controls are folded away.
function showOptions(form: HTMLFormElement) {
  const interval = required<HTMLSelectElement>('[name=intervalMinutes]', form)
  const custom = required<HTMLInputElement>('[name=customInterval]', form)
  const names = []
  if (!interval.disabled && interval.value) {
    const minutes = interval.value === 'custom' ? custom.valueAsNumber : Number(interval.value)
    names.push(custom.validity.valid && minutes ? waitDuration(minutes, 'long') : tr('Interval in minutes'))
  }
  for (const input of form.querySelectorAll<HTMLInputElement>('.option-fields input[type=checkbox]:checked')) {
    const text = input.labels?.[0]?.querySelector('.grow > span')?.textContent
    if (text && !input.disabled) names.push(text)
  }
  const values = required('.option-values', form)
  values.textContent = names.join(' · ')
  values.hidden = !names.length
  values.classList.toggle('danger', !custom.validity.valid)
}

// Only an explicit preset tracks later changes to the required number of calls.
export function taskLimits(form: HTMLFormElement, steps: number, canRead: boolean) {
  const phases = required<HTMLInputElement>('[name=phases]', form)
  const limit = required<HTMLInputElement>('[name=callLimit]', form)
  const range = required('#taskRange', form)
  const review = required<HTMLInputElement>('[name=review]', form)
  const option = required('#inspectOption', form)
  const inspect = required<HTMLInputElement>('[name=inspect]', form)
  required('#inspectHint', form).textContent = canRead
    ? tr('If an attempt remains, Hex can send one page of a workspace file to the model for another check.')
    : tr('File reading is disabled.')
  const reviewing = () => review.checked && !review.disabled
  const inspecting = () => reviewing() && canRead && inspect.checked && !inspect.disabled
  const choices = required('.budget-choices', form)
  const minimum = required('#minimumHint', form)
  const presets = ['min', 'max'] as const
  let mode: typeof presets[number] | 'manual' = 'max'
  const buttons = presets.map(key => {
    const button = required<HTMLButtonElement>(`[data-budget="${key}"]`, choices)
    button.onclick = () => {
      if (button.matches(':disabled') || !phases.validity.valid) return
      mode = key
      limit.value = limit[key]
      form.dispatchEvent(new Event('input', { bubbles: true }))
    }
    return { key, button }
  })
  const controls = [phases, limit].map(field => {
    const down = required<HTMLButtonElement>(`[data-step="${field.name}:down"]`, form)
    const up = required<HTMLButtonElement>(`[data-step="${field.name}:up"]`, form)
    function step(increase: boolean) {
      if (field.matches(':disabled')) return
      if (increase) field.stepUp()
      else field.stepDown()
      field.dispatchEvent(new Event('input', { bubbles: true }))
    }
    down.onclick = () => step(false)
    up.onclick = () => step(true)
    return { field, down, up }
  })
  function update(event?: Event) {
    option.hidden = !reviewing()
    inspect.disabled = option.hidden || !canRead
    if (inspect.disabled) inspect.checked = false
    if (event?.target === limit) mode = 'manual'
    if (phases.validity.valid && (!event || event.target === phases || event.target === review || event.target === inspect)) {
      const count = phases.valueAsNumber
      limit.min = String(count + Number(reviewing()) + Number(inspecting()))
      limit.max = String(count * steps)
      if (mode !== 'manual') limit.value = limit[mode]
      range.textContent = limit.min === limit.max ? limit.min : `${limit.min}–${limit.max}`
    }
    range.classList.toggle('danger', !limit.validity.valid)
    choices.hidden = limit.min === limit.max
    for (const { key, button } of buttons) {
      button.disabled = !phases.validity.valid
      button.setAttribute('aria-pressed', String(mode === key))
      required('b', button).textContent = limit[key]
    }
    for (const { field, down, up } of controls) {
      down.disabled = field.valueAsNumber <= Number(field.min)
      up.disabled = field.valueAsNumber >= Number(field.max)
    }
    minimum.hidden = !limit.validity.valid || limit.valueAsNumber !== Number(limit.min)
    limit.setAttribute('aria-describedby', minimum.hidden ? 'taskLimitHint' : 'minimumHint taskLimitHint')
    showOptions(form)
  }
  function request() {
    if (!reviewing()) return {}
    return inspecting() ? { review: 1, inspect: 1 } : { review: 1 }
  }
  return { phases, limit, update, request }
}
