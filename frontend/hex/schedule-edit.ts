import type { Api, Job, Plan } from '../types.js'
import { localized, tr } from '../i18n.js'
import { h, liveLabel } from '../controls.js'
import { required } from '../dom.js'
import { Refusal } from '../app/client.js'
import { zone, frequency } from './calendar.js'
import { refreshTimeLabels } from './schedule-time.js'

const fields = ['title', 'cron', 'script'] as const
type Field = (typeof fields)[number]
type Draft = Pick<Plan, Field>
type Definition = Draft & { id: string; prompt: string; offset: string; executable?: string }
const sessions = new WeakMap<HTMLFormElement, { base: Definition; draft: Draft; visible: Draft }>()

function definition(job: Job): Definition {
  const { id, title, cron, prompt = '', offset, script, executable } = job
  return { id, title, cron, prompt, offset, script, executable }
}

const control = (form: HTMLFormElement, key: Field) =>
  required<HTMLInputElement | HTMLTextAreaElement>(`[name=${key}]`, form)

function load(form: HTMLFormElement, base: Definition, draft: Draft) {
  const visible: Draft = { title: '', cron: '', script: '' }
  for (const key of fields) {
    const input = control(form, key)
    input.value = draft[key]
    visible[key] = input.value
  }
  sessions.set(form, { base, draft, visible })
  form.dataset.offset = base.offset
  required('.plan-time small', form).textContent = zone(base.offset) + ' · ' + tr('Fixed timezone')
}

export function startEdit(form: HTMLFormElement, job: Job) {
  form.dataset.edit = 'true'
  const base = definition(job)
  load(form, base, base)
}

// A browser normalizes line endings even on assignment to textarea.value.
// Preview, verification and saving must agree on the exact program bytes.
function read(form: HTMLFormElement, key: Field) {
  const session = sessions.get(form)
  const value = control(form, key).value
  return session?.visible[key] === value ? session.draft[key] : value
}
export const scriptSource = (form: HTMLFormElement) => read(form, 'script')

const actions = localized(() => ({
  cancelEdit: [tr('Cancel'), ''],
  verifyJob: [tr('Verify without running'), tr('Verifying…')],
  testJob: [tr('Test run'), tr('Executing')],
  save: [tr('Save'), tr('Saving')],
}))

export function refreshEditButton(b: HTMLButtonElement) {
  const action = b.dataset.act ?? 'save'
  if (!Object.hasOwn(actions, action)) return
  const [label, busy] = actions[action as keyof typeof actions]
  if (action !== 'save') b.ariaLabel = b.title = label
  const spinner = b.querySelector('.spin')
  if (spinner) b.replaceChildren(spinner, busy)
  else if (action === 'save') b.textContent = label
  else if (action !== 'cancelEdit') required('.clip', b).textContent = label
}

// Keep the original controls, session and comparison handlers. Reopening the
// task would replace the base revision, discarding the user's conflict choices.
export function refreshEditLabels(form: HTMLFormElement) {
  for (const el of form.querySelectorAll<HTMLElement>('[data-label]')) el.textContent = tr(el.dataset.label!)
  for (const el of form.querySelectorAll<HTMLElement>('[data-frequency]')) el.textContent = frequency(el.dataset.frequency!)
  for (const b of form.querySelectorAll<HTMLButtonElement>('.plan-head button, .verify-row button, :scope > .hex-bottom button'))
    refreshEditButton(b)
  refreshTimeLabels(form)
}

function display(key: Field, value: string, offset: string) {
  if (key === 'cron') return `<span data-frequency="${h(value)}">${h(frequency(value))}</span> · ${zone(offset)}<code>${h(value)}</code>`
  if (key === 'title') return h(value)
  return '<code>' + h(value.replaceAll('\r', '␍').replaceAll('\0', '␀')) + '</code>'
}

function compare(form: HTMLFormElement, base: Definition, mine: Draft, saved: Definition, refresh: () => void) {
  const panel = document.createElement('section')
  panel.className = 'schedule-review'
  const labels = { title: liveLabel('Name'), cron: liveLabel('Schedule'), script: liveLabel('Rattle script') }
  const merged = { ...mine }
  const conflicts: Field[] = []
  const rows: string[] = []
  for (const key of fields) {
    if (base[key] === saved[key] && mine[key] === base[key]) continue
    const savedValue = display(key, saved[key], saved.offset)
    const draftValue = display(key, mine[key], saved.offset)
    if (mine[key] !== base[key] && saved[key] !== base[key] && mine[key] !== saved[key]) {
      conflicts.push(key)
      rows.push(`<fieldset data-field="${key}"><legend>${labels[key]}</legend>
        <label><input type="radio" name="resolve-${key}" value="draft"><span><b>${liveLabel('Draft')}</b>${draftValue}</span></label>
        <label><input type="radio" name="resolve-${key}" value="saved"><span><b>${liveLabel('Saved')}</b>${savedValue}</span></label></fieldset>`)
    } else {
      const current = saved[key] !== base[key]
      if (current) merged[key] = saved[key]
      rows.push(`<div data-field="${key}"><small>${labels[key]} · ${current ? liveLabel('Saved') : liveLabel('Draft')}</small>${current ? savedValue : draftValue}</div>`)
    }
  }
  if (saved.offset !== base.offset)
    rows.push(`<div><small>${liveLabel('Fixed timezone')}</small>${zone(base.offset)} → ${zone(saved.offset)}</div>`)
  if (saved.prompt !== base.prompt)
    rows.push(`<div><small>${liveLabel('Assignment')} · ${liveLabel('Saved')}</small>${h(saved.prompt) || '—'}</div>`)
  if (saved.script === base.script && saved.executable !== base.executable)
    rows.push(`<div><small>${liveLabel('Verified program changed')}</small><code>${h(saved.executable) || '—'}</code></div>`)

  panel.innerHTML = `<h3 tabindex="-1">${liveLabel('Task changed elsewhere')}</h3>
    <p>${conflicts.length ? liveLabel('Choose which version to keep for each conflict.') : liveLabel('The changes fit together.')}
    ${liveLabel('Review the draft before saving.')}</p>${rows.join('')}
    <div class="hex-bottom"><button type="button" class="quiet">${liveLabel('Back')}</button>
      <button type="button" class="primary" ${conflicts.length ? 'disabled' : ''}>${liveLabel('Apply to draft')}</button></div>`
  form.append(panel)
  form.classList.add('comparing')
  const apply = required<HTMLButtonElement>('.primary', panel)
  const selected = (key: Field) => panel.querySelector<HTMLInputElement>(`[name=resolve-${key}]:checked`)?.value
  panel.oninput = event => {
    event.stopPropagation()
    apply.disabled = conflicts.some(key => !selected(key))
  }
  const back = () => {
    panel.remove()
    form.classList.remove('comparing')
    control(form, 'title').focus()
  }
  required('.quiet', panel).onclick = back
  apply.onclick = () => {
    if (!panel.isConnected || conflicts.some(key => !selected(key))) return
    for (const key of conflicts) merged[key] = selected(key) === 'saved' ? saved[key] : mine[key]
    load(form, saved, merged)
    back()
    refresh()
    if (saved.script !== base.script || saved.executable !== base.executable)
      control(form, 'script').closest('details')!.open = true
  }
  const heading = required('h3', panel)
  heading.focus({ preventScroll: true })
  heading.scrollIntoView({ block: 'nearest' })
}

export async function saveEdit(form: HTMLFormElement, api: Api, active: () => boolean, refresh: () => void) {
  const base = sessions.get(form)?.base
  const conflict = 'Task changed. Reopen it before saving.'
  if (!base) throw Error(tr(conflict))
  const mine = { title: read(form, 'title'), cron: read(form, 'cron'), script: scriptSource(form) }
  try {
    await api('editJob', { id: base.id, prompt: base.prompt, offset: base.offset, ...mine, base })
    return true
  } catch (error) {
    // The language can change while the save is in flight.
    if (!active() || !(error instanceof Refusal) || error.reason !== conflict) throw error
    const job = (await api('state')).jobs.find(j => j.id === base.id)
    if (!active()) return false
    if (!job || fields.some(key => typeof job[key] !== 'string' || !job[key]) ||
        typeof job.offset !== 'string' || typeof job.prompt !== 'string' ||
        (job.executable !== undefined && (typeof job.executable !== 'string' || !/^[0-9a-f]{64}$/i.test(job.executable))))
      throw error
    const saved = definition(job)
    if (fields.every(k => saved[k] === base[k]) && saved.offset === base.offset &&
        saved.prompt === base.prompt && saved.executable === base.executable) throw error
    compare(form, base, mine, saved, refresh)
    return false
  }
}
