import { required } from '../dom.js'
import { tr } from '../i18n.js'
import { memoryHistory } from '../ui.js'
import { field, submit } from '../controls.js'
import type { Workspace, Commands } from './workspace.js'

export function memoryActions(app: Workspace) {
  const { api, dialog, modal, notice, render } = app

  const actions: Commands = {
    noteDraft(k) {
      const note = app.messages[+k].content.replace(/\s+/gu, ' ').trim()
      dialog(tr('Add to memory'), `<form id="saveNote">
        ${field(tr('Knowledge base'), 'input', note, 'area', 'required')}
        <small>${tr('Members of a tenant share history, files, and memory.')}</small>
        <div class="row"><output class="grow"></output>${submit(tr('Save'))}</div></form>`)
      const input = required<HTMLTextAreaElement>('#saveNote textarea')
      const countBytes = () => {
        const bytes = new TextEncoder().encode(input.value.replace(/\s+/gu, ' ').trim()).length
        required('#saveNote output').textContent = bytes + ' / 4096 B'
        required<HTMLButtonElement>('#saveNote .primary').disabled = !bytes || bytes > 4096
      }
      input.oninput = countBytes
      countBytes()
      return input.focus()
    },
    async memoryHistory(_, btn) {
      const rows = await api('memoryHistory')
      if (btn?.isConnected) dialog(tr('Version history'), memoryHistory(rows))
      return
    },
    async clearMemoryHistory() {
      if (!confirm(tr('Delete all previous versions?'))) return
      await api('clearMemoryHistory')
      return modal.close()
    },
    async restoreMemory(k) {
      const editor = required<HTMLTextAreaElement>('#memory textarea')
      if (editor.value !== editor.defaultValue) return notice(tr('Save your changes first.'))
      await api('restoreMemory', { id: k, base: app.state.memoryRevision })
      await render()
      return notice(tr('Saved'))
    },
  }
  return { actions }
}
