import { openReport } from '../hex/local-reports.js'
import { proofDigest } from '../hex/toolcases.js'
import type { Wait } from '../hex/forms.js'
import { required } from '../dom.js'
import { filterFields, mountFilters } from '../filters.js'
import { tr } from '../i18n.js'
import { countEditor } from './count.js'
import { countSkill } from '../hex/counts.js'
import { skillDraft } from './composer.js'
import { h, button, field, submit } from '../controls.js'
import { csvSkill, csvAction, exportRecord } from './exports.js'
import type { CsvQuery } from './exports.js'
import type { Workspace, Commands } from '../app/workspace.js'
import { find as $ } from '../dom.js'

export function skillEditor(app: Workspace, wait: Wait, commandAllowed: (key: string) => boolean, closeMenu: () => void) {
  const { api, dialog, modal, notice, render } = app
  // Bind the original instruction to this editor, separate from editable form
  // controls. Two tabs cannot silently save over each other's changes.
  const skillSources = new WeakMap<HTMLFormElement, { id: string; base: string; reports: string }>()

  function skillSize(text: string) {
    const size = new TextEncoder().encode(text).length
    const meter = required('#skillBytes')
    meter.textContent = size + ' / 8192 B'
    meter.classList.toggle('danger', size > 8192)
  }

  function openCsv(k: string, previous?: CsvQuery) {
    if (app.pending || !['sum_csv', 'select_csv'].includes(k)) return
    if (!commandAllowed('read')) return notice(tr('Enable file reading to use this query.'))
    const t = required<HTMLTextAreaElement>('#compose textarea')
    closeMenu()
    if (t.value.trim()) return notice(tr('Send a message or clear the field first'))
    const files = (app.state.files || []).filter(name => !/\s/.test(name) && !name.endsWith('/'))
    const csv = files.filter(name => /\.csv$/i.test(name))
    dialog('CSV · ' + (k === 'sum_csv' ? tr('Sum a column') : tr('Filter rows')), `
      <form id="csvQuery">
        ${field(tr('Workspace file'), 'path', previous?.path ?? (csv.length === 1 ? csv[0] : ''), 'text', 'list="csvFiles" required pattern="\\S+" placeholder="data.csv"')}
        <datalist id="csvFiles">${files.map(name => `<option value="${h(name)}"></option>`).join('')}</datalist>
        ${field(tr('Column'), 'column', previous?.column, 'text', 'required pattern="\\S+" placeholder="' + (k === 'sum_csv' ? 'price' : 'id') + '"')}
        ${field(tr('Filter (optional)'), 'filter', previous?.filter, 'text', 'placeholder="category=books,price&lt;=20"')}
        ${filterFields()}
        <output class="pre" aria-live="polite"></output>
        <div class="skill-actions">
          ${app.user.role === 'admin' && commandAllowed('skill') ? button('saveCsvSkill', 'skill', tr('Save skill')) : ''}
          ${submit(tr('Use in chat'))}
        </div>
      </form>`)
    const f = required<HTMLFormElement>('#csvQuery')
    mountFilters(f)
    const preview = required<HTMLOutputElement>('output', f)
    const update = () => {
      const data = new FormData(f)
      preview.value = ['/' + k, data.get('path') || '…', data.get('column') || '…', String(data.get('filter') || '').trim()].join(' ').trim()
    }
    update()
    f.oninput = update
    f.onsubmit = event => {
      event.preventDefault()
      event.stopPropagation()
      if (app.pending || !t.isConnected || !commandAllowed('read') || t.value.trim()) return
      update()
      if (new TextEncoder().encode(preview.value).length > 16384) return notice(tr('Enter a message up to 16 KB'))
      t.value = preview.value
      t.dispatchEvent(new Event('input', { bubbles: true }))
      modal.close()
      t.focus()
    }
  }

  function skillForm(name = '', text = '', removing = false, reports = '') {
    // Keep the reviewed job identities out of editable controls and markup.
    const impact = reports ? `<p class="danger" id="skillImpact" role="note">
      ${tr('Reports that will stop if you change or delete this skill')} · ${reports.split(',').length}
    </p>` : ''
    const description = reports ? ' aria-describedby="skillImpact"' : ''
    function bind(form: HTMLFormElement) {
      skillSources.set(form, { id: name, base: name ? text : '', reports })
      // A closed native dialog keeps its children, including the deleted
      // instruction. An older close event can arrive after Save a copy.
      modal.addEventListener('close', function cleanup() {
        if (modal.open && form.isConnected) return
        modal.removeEventListener('close', cleanup)
        skillSources.delete(form)
        form.remove()
      })
    }
    if (removing) {
      dialog(tr('Delete selected entry?'), `<form id="deleteSkill"${description}>
        ${impact}
        <h3>${h(name)}</h3><pre class="removed">${h(text)}</pre>
        <div class="hex-error" role="alert"></div>
        <div class="skill-actions">${button('close', 'close', tr('Cancel'))}${submit(tr('Delete'))}</div>
      </form>`)
      bind(required('#deleteSkill', modal))
      return
    }
    dialog(
      name ? tr('Edit skill') : tr('New skill'),
      `<form id="saveSkill"${description}>
        ${impact}
        ${field(tr('Name in Latin characters'), 'id', name, 'text', name ? 'readonly' : 'required pattern="[a-zA-Z0-9_\\-]{1,64}"')}
        ${field(tr('Instruction'), 'input', '', 'area', 'required aria-describedby="skillBytes"')}
        <div id="skillBytes"></div>
        <div class="hex-error" role="alert"></div>
        <div class="skill-actions">${name ? button('copySkill', 'copy', tr('Save a copy')) : ''}${submit(tr('Save skill'))}</div>
      </form>`,
    )
    const form = required<HTMLFormElement>('#saveSkill', modal)
    const editor = required<HTMLTextAreaElement>('textarea', form)
    editor.value = text
    editor.oninput = () => skillSize(editor.value)
    skillSize(editor.value)
    bind(form)
    if (!name) required<HTMLInputElement>('[name=id]', form).focus()
  }

  async function open(key: string, remove: boolean) {
    const [text, reports] = await Promise.all([
      key ? api('skill', { id: key }) : '',
      key && app.user.role === 'admin' ? api('skillReports', { id: key }) : '',
    ])
    if (app.page !== 'skill' || modal.open) return
    if (typeof reports !== 'string' || (reports && !/^local-[0-9a-f]{32}(,local-[0-9a-f]{32}){0,63}$/.test(reports))) {
      return notice(tr('Ratchet server unavailable'))
    }
    skillForm(key, text, remove, reports)
    if (!key || remove || !commandAllowed('skill') || app.user.role !== 'admin' || !app.state.custom?.length) return
    const form = required<HTMLFormElement>('#saveSkill', modal)
    const editor = required<HTMLTextAreaElement>('textarea', form)
    const saved = await api('inspectReportSkill', { id: key }).catch(() => null)
    if (!saved || saved.instruction !== text || typeof saved.file !== 'boolean' || !proofDigest(saved.proof) ||
        !/^[0-9a-f]{32}$/.test(saved.version) || !app.state.custom?.includes(saved.tool) ||
        !form.isConnected || !modal.open || editor.value !== text) return
    const slot = required('#skillBytes', form)
    slot.insertAdjacentHTML('afterend', button('scheduleSkill', 'clock', tr('Schedule report')))
    const schedule = required<HTMLButtonElement>('[data-act=scheduleSkill]', form)
    editor.addEventListener('input', () => schedule.remove(), { once: true })
    schedule.onclick = e => {
      e.stopPropagation()
      if (form.ariaBusy === 'true' || editor.value !== text || !commandAllowed('skill')) return
      openReport({ api, modal, notice, dialog, render, state: () => app.state },
        { id: saved.tool, proof: saved.proof, input: key, sourceKind: 'skill', skillVersion: saved.version }, saved)
    }
  }

  async function submitSkill(f: HTMLFormElement, op: 'deleteSkill' | 'saveSkill', data: Record<string, string>) {
    const original = skillSources.get(f)
    if (!original) return
    if (original.id) data.id = original.id
    data.base = original.base
    data.reports = original.reports
    if (op === 'saveSkill') {
      const name = required<HTMLInputElement>('[name=id]', f)
      if (!name.readOnly && app.state.skills.includes(name.value)) {
        name.focus()
        return notice(tr('Name is already taken'))
      }
      if (!data.input.trim()) return notice(tr('Enter a nonempty instruction up to 8 KB.'))
      if (new TextEncoder().encode(data.input).length > 8192) return notice(tr('Instruction exceeds 8 KB'))
    }
    return wait(f, required<HTMLButtonElement>('.primary', f), tr('Saving'), async () => {
      await api(op, data)
      if (!modal.open || !f.isConnected) return
      // render() closes the dialog before the state request completes.
      // Publish the confirmed name to the chat menu during that gap.
      const name = data.id
      if (app.page === 'chat' && op === 'saveSkill' && name && !app.state.skills.includes(name)) app.state.skills.push(name)
      await render()
      notice(tr('Saved'))
    })
  }

  const counts = countEditor(app, commandAllowed, closeMenu, text => skillForm('', text))
  const actions: Commands = {
    ...counts.actions,
    csvQuery: key => openCsv(key),
    editCsv(key) {
      if (app.user.role !== 'admin') return
      const previous = csvAction(app.messages[Number(key)])
      if (previous) openCsv(previous.tool, previous)
    },
    receiptSkill(k) {
      if (app.user.role !== 'admin' || app.pending || app.page !== 'chat' || !commandAllowed('read') || !commandAllowed('skill')) return
      const record = exportRecord(app.messages, Number(k), app.user.tenant)
      if (record?.command) return skillForm('', record.command)
      return
    },
    saveCsvSkill(_, btn) {
      if (!btn?.form?.matches('#csvQuery')) return
      if (app.user.role !== 'admin' || app.pending || !commandAllowed('skill') || !commandAllowed('read')) return
      if (!btn.form.reportValidity()) return
      const text = required<HTMLOutputElement>('output', btn.form).value
      if (!csvSkill(text)) return
      if (new TextEncoder().encode(text).length > 8192) return notice(tr('Instruction exceeds 8 KB'))
      return skillForm('', text)
    },
    async applySkill(k) {
      if (!commandAllowed('skill') || !app.state.skills.includes(k) || app.pending) return
      if (app.page !== 'chat') await render('chat')
      const t = $<HTMLTextAreaElement>('#compose textarea')
      if (!t || !commandAllowed('skill') || !app.state.skills.includes(k)) return
      const original = t.value
      const chat = app.chatId
      const instruction = await api('skill', { id: k })
      if (app.page !== 'chat' || app.chatId !== chat || !t.isConnected || t.value !== original || app.pending ||
        modal.open || !commandAllowed('skill') || !app.state.skills.includes(k)) return
      const count = countSkill(instruction)
      if (count) return counts.open(count)
      const query = csvSkill(instruction)
      if (query) return openCsv(query.tool, query)
      // Only a complete local question in an empty composer may omit the
      // skill label. The user must still submit the draft. Never unwrap a command.
      const direct = original === '' && app.user.role === 'admin' && !instruction.trimStart().startsWith('/') &&
        (await api('localTask', { input: instruction }).catch(() => false)) === true
      if (app.page !== 'chat' || app.chatId !== chat || !t.isConnected || t.value !== original || app.pending ||
        modal.open || !commandAllowed('skill') || !app.state.skills.includes(k)) return
      const next = direct ? instruction : skillDraft(k, instruction, original)
      if (new TextEncoder().encode(next).length > 16384) return notice(tr('Enter a message up to 16 KB'))
      t.value = next
      t.dispatchEvent(new Event('input', { bubbles: true }))
      t.focus()
      return
    },
    skillFromMessage(k) {
      const m = app.messages[Number(k)]
      if (app.user.role === 'admin' && m?.role === 'user' && !app.pending) skillForm('', m.content)
      return
    },
    copySkill(_, btn) {
      if (btn?.form?.matches('#saveSkill'))
        skillForm('', required<HTMLTextAreaElement>('textarea', btn.form).value)
    },
    skillForm: key => open(key, false),
    deleteSkill: key => open(key, true),
  }
  return { actions, submit: submitSkill, create: (text: string) => skillForm('', text) }
}
