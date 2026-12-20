import type { Commands, Workspace } from '../app/workspace.js'
import { field, h, submit } from '../controls.js'
import { required } from '../dom.js'
import { countCommand, countPath, countRecord, countUnit, units } from '../hex/counts.js'
import { tr } from '../i18n.js'

// Edit a local read command. Opening or reusing a result neither reads a
// file nor sends a message. The service rechecks permissions on submission.
export function countEditor(
  app: Workspace, allowed: (key: string) => boolean, close: () => void, saveSkill: (text: string) => void,
) {
  const canSave = () => app.user.role === 'admin' && allowed('skill')
  function open(previous?: { path: string; unit: string }) {
    close()
    if (app.pending || app.page !== 'chat') return
    if (!allowed('read')) return app.notice(tr('Enable file reading to use this query.'))
    const chat = app.chatId
    const input = required<HTMLTextAreaElement>('#compose textarea')
    if (input.value) return app.notice(tr('Send a message or clear the field first'))
    const files = (app.state.files || []).filter(countPath)
    const path = previous?.path ?? (files.length === 1 ? files[0] : '')
    const selected = previous?.unit ?? 'lines'
    app.dialog(tr('Count in a file'), `
      <form id="countQuery">
        ${field(tr('Workspace file'), 'path', path, 'text', 'list="countFiles" required dir="ltr" spellcheck="false" placeholder="notes.txt"')}
        <datalist id="countFiles">${files.map(file => `<option value="${h(file)}"></option>`).join('')}</datalist>
        <label>${tr('What to count')}<select name="unit">${units.map(unit =>
          `<option value="${unit}"${unit === selected ? ' selected' : ''}>${h(countUnit(unit))}</option>`).join('')}</select></label>
        <output dir="ltr" aria-live="polite"></output>
        <p>${tr('Runs locally on UTF-8 files up to 64 KiB. File contents stay out of chat.')}</p>
        <div class="skill-actions">
          ${canSave() ? `<button type="button" class="secondary" name="save">${tr('Save skill')}</button>` : ''}
          ${submit(tr('Use in chat'))}
        </div>
      </form>`)
    const form = required<HTMLFormElement>('#countQuery')
    const file = required<HTMLInputElement>('[name=path]', form)
    const unit = required<HTMLSelectElement>('select', form)
    const preview = required<HTMLOutputElement>('output', form)
    const update = () => {
      const command = countCommand(unit.value, file.value)
      file.setCustomValidity(!file.value || command ? '' : tr('Check the workspace path. Use letters, numbers, spaces, dots, hyphens or underscores.'))
      preview.value = command ?? '/count ' + unit.value + ' …'
      return command
    }
    form.oninput = form.onchange = update
    update()
    const currentCommand = () => {
      if (!app.modal.open || !form.isConnected || !input.isConnected || app.pending ||
        app.page !== 'chat' || app.chatId !== chat || !allowed('read') || input.value) return
      const command = update()
      if (!form.reportValidity()) return
      return command
    }
    const save = form.querySelector<HTMLButtonElement>('[name=save]')
    if (save) save.onclick = () => {
      const command = currentCommand()
      if (command && canSave()) saveSkill(command)
    }
    form.onsubmit = event => {
      event.preventDefault()
      event.stopPropagation()
      const command = currentCommand()
      if (!command) return
      input.value = command
      input.dispatchEvent(new Event('input', { bubbles: true }))
      app.modal.close()
      input.focus()
    }
  }
  const actions: Commands = {
    countFile: () => open(),
    reuseCount(key) {
      const record = countRecord(app.messages, Number(key))
      if (record) open(record)
    },
  }
  return { actions, open }
}
