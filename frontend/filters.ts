import { icon } from './art.js'
import { h } from './controls.js'
import { required } from './dom.js'
import { tr } from './i18n.js'

const signs = ['=', '<', '<=', '>', '>='] as const
type Sign = typeof signs[number]
interface Condition {
  column: string
  sign: Sign
  value: string
}

const limit = 16
const parts = (filter: string) => filter.trim() ? filter.split(filter.includes(',') ? ',' : ' AND ') : []

// The engine parses unsigned 64-bit integers. Comparing decimal strings
// avoids rounding a valid threshold when it exceeds Number.MAX_SAFE_INTEGER.
export function unsigned(text: string) {
  const digits = text.trim().replace(/^\+?0*(?=\d)/, '')
  return /^\d{1,20}$/.test(digits) && (digits.length < 20 || digits <= '18446744073709551615')
}

// Only convert explicit comparisons. A bare value requires the actual
// table to resolve its column. Keep such queries in the text editor.
export function editableConditions(filter: string): Condition[] | undefined {
  const result: Condition[] = []
  for (const part of parts(filter)) {
    const match = /^([^=<>]+?)(<=|>=|=|<|>)(.*)$/.exec(part.trim())
    if (!match || result.length === limit) return
    // A literal '=' takes precedence in the engine, even for unusual
    // headers containing '<' or '>'. Keep these forms in text mode.
    if (match[2] !== '=' && match[3].includes('=')) return
    const column = match[1].trim(), value = match[3].trim()
    const sign = signs.find(s => s === match[2])
    if (!sign || !column || column.includes(' AND ') || value.includes(' AND ')) return
    result.push({ column, sign, value })
  }
  return result
}

function descriptions(): Record<Sign, string> {
  return {
    '=': tr('Equals'), '<': tr('Less than'), '<=': tr('At most'),
    '>': tr('Greater than'), '>=': tr('At least'),
  }
}

// Read-only explanation of a recorded query. Keep the raw expression
// visible too. Never guess a column for an implicit or ambiguous filter.
export function comparisonList(filter: string) {
  const conditions = editableConditions(filter)
  if (!conditions?.length || /[\r\n]/.test(filter)
    || conditions.some(c => c.sign !== '=' && !unsigned(c.value))) return ''
  const labels = descriptions()
  return '<ul class="query-conditions">' + conditions.map(c =>
    `<li><bdi>${h(c.column)}</bdi> <span>${h(labels[c.sign])}</span> <bdi>${h(c.value || '""')}</bdi></li>`
  ).join('') + '</ul>'
}

export function filterFields() {
  return `<div class="filter-controls">
    <button type="button" class="filter-toggle secondary" aria-expanded="false" aria-controls="filterRows">
      ${icon('edit')} <span>${h(tr('Build filter'))}</span>
    </button>
    <span class="filter-error" aria-live="polite"></span>
    <div id="filterRows" hidden>
      <div class="conditions"></div>
      <button type="button" class="add-condition secondary">${icon('plus')}${h(tr('Add condition'))}</button>
    </div>
  </div>`
}

export function mountFilters(form: HTMLFormElement) {
  const text = required<HTMLInputElement>('[name=filter]', form)
  const label = text.closest('label')!
  const toggle = required<HTMLButtonElement>('.filter-toggle', form)
  const group = required('#filterRows', form)
  const rows = required('.conditions', group)
  const add = required<HTMLButtonElement>('.add-condition', group)
  const warning = required('.filter-error', form)
  const options = descriptions()
  const numeric = tr('Enter a whole number from 0 to 18446744073709551615.')
  const separators = tr('Check the column and separators.')

  function reviewText() {
    const conditions = editableConditions(text.value)
    const error = parts(text.value).length > limit ? tr('Use up to 16 conditions.')
      : conditions?.some(c => c.sign !== '=' && !unsigned(c.value)) ? numeric : ''
    toggle.hidden = !conditions
    warning.textContent = error
    text.setCustomValidity(error)
  }

  function sync(changed = true) {
    const clauses: string[] = []
    let problem = ''
    for (const row of rows.children) {
      const key = required<HTMLInputElement>('.filter-key', row)
      const sign = required<HTMLSelectElement>('select', row).value
      const term = required<HTMLInputElement>('.filter-value', row)
      const column = key.value.trim(), value = term.value.trim()
      const issue = /[,=<>]| AND /.test(column) || (key.value && !column) ? separators : ''
      const error = /,| AND /.test(value) ? separators : sign !== '=' && !unsigned(value) ? numeric : ''
      key.setCustomValidity(issue)
      term.setCustomValidity(error)
      term.inputMode = sign === '=' ? 'text' : 'numeric'
      problem ||= issue || (term.value ? error : '')
      clauses.push(column + sign + value)
    }
    warning.textContent = problem
    add.disabled = clauses.length >= limit
    // Preserve exact spacing and AND syntax when just inspecting a skill.
    if (changed) text.value = clauses.join(',')
  }

  function update() {
    sync()
    form.dispatchEvent(new Event('input'))
  }

  function raw() {
    group.hidden = true
    rows.replaceChildren()
    add.disabled = false
    label.hidden = false
    toggle.setAttribute('aria-expanded', 'false')
    required('span', toggle).textContent = tr('Build filter')
    reviewText()
    text.focus()
  }

  function append({ column, sign, value }: Condition) {
    const row = document.createElement('div')
    row.className = 'filter-row'
    row.innerHTML = `<label>${h(tr('Column'))}<input class="filter-key" required value="${h(column)}"></label>
      <label>${h(tr('Comparison'))}<select>${signs.map(s =>
        `<option value="${h(s)}"${sign === s ? ' selected' : ''}>${h(s)} ${h(options[s])}</option>`).join('')}</select></label>
      <label>${h(tr('Value'))}<input class="filter-value" value="${h(value)}"></label>
      <button type="button" class="icon" aria-label="${h(tr('Remove condition'))}">${icon('trash')}</button>`
    rows.append(row)
    required('button', row).onclick = () => {
      const focus = row.nextElementSibling || row.previousElementSibling
      row.remove()
      update()
      if (focus) required('.filter-key', focus).focus()
      else raw()
    }
  }

  text.addEventListener('input', reviewText)
  rows.addEventListener('input', () => sync())
  add.onclick = () => {
    if (rows.children.length >= limit) return
    append({ column: '', sign: '=', value: '' })
    update()
    required('.filter-row:last-child .filter-key', rows).focus()
  }
  toggle.onclick = () => {
    if (!group.hidden) {
      const invalid = group.querySelector<HTMLInputElement>('input:invalid')
      if (invalid) {
        invalid.reportValidity()
        return
      }
      return raw()
    }
    const conditions = editableConditions(text.value)
    if (!conditions) return
    text.setCustomValidity('')
    label.hidden = true
    group.hidden = false
    toggle.setAttribute('aria-expanded', 'true')
    required('span', toggle).textContent = tr('Edit as text')
    if (!conditions.length) return add.click()
    conditions.forEach(append)
    sync(false)
    required('.filter-key', rows).focus()
  }
  reviewText()
}
