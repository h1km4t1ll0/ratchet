import { tr } from '../i18n.js'
import { required } from '../dom.js'
import { sampleText } from './preview.js'
import type { Wait } from './forms.js'

// Never place file contents in a form field, session storage or chat. A
// textarea would normalize CRLF, silently changing a length calculation.
const files = new WeakMap<HTMLFormElement, string>()

export function trialInput(form: HTMLFormElement) {
  return files.get(form) ?? required<HTMLTextAreaElement>('[name=input]', form).value
}

export function hasAttachment(form: HTMLFormElement) {
  return files.has(form)
}

function display(form: HTMLFormElement, attached: boolean) {
  required('.manual-input', form).hidden = attached
  required('[data-act=openToolFile]', form).hidden = attached
  required('.file-input', form).hidden = !attached
  // Clear a previous result even when a file and manual input look alike.
  form.dispatchEvent(new Event('input'))
}

export function discardFile(form: HTMLFormElement) {
  files.delete(form)
  required('.file-content', form).replaceChildren()
  required('.file-size', form).replaceChildren()
  display(form, false)
  required('[name=input]', form).focus()
}

export function chooseFile(button: HTMLButtonElement, wait: Wait, active: (f: HTMLFormElement) => boolean) {
  const form = button.form
  if (!form || files.has(form) || form.ariaBusy === 'true') return
  const picker = document.createElement('input')
  picker.type = 'file'
  picker.accept = '.txt,text/plain'
  picker.onchange = () => {
    const file = picker.files?.[0]
    if (!file || files.has(form) || !active(form)) return
    void wait(form, button, tr('Loading…'), async () => {
      let text
      const invalid = tr('Choose a UTF-8 text file up to 16 KiB without null bytes.')
      if (file.size > 16384) throw Error(invalid)
      try {
        const bytes = await file.arrayBuffer()
        if (bytes.byteLength !== file.size) throw Error(invalid)
        text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
      } catch {
        throw Error(invalid)
      }
      if (text.includes('\0')) throw Error(invalid)
      if (!active(form)) return
      files.set(form, text)
      required('.file-content', form).innerHTML = sampleText(text)
      required('.file-size', form).textContent = tr('UTF-8 bytes') + ' · ' + file.size
      display(form, true)
    }).then(() => {
      if (active(form) && files.has(form)) required('[data-act=discardToolFile]', form).focus()
    })
  }
  picker.click()
}
