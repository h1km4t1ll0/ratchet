import { tr } from '../i18n.js'
import { required } from '../dom.js'
import { sampleText } from './preview.js'
import { eventDuration } from './event-duration.js'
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
  required('.file-choices', form).hidden = attached
  required('.file-input', form).hidden = !attached
  // Clear a previous result even when a file and manual input look alike.
  form.dispatchEvent(new Event('input'))
}

export function discardFile(form: HTMLFormElement) {
  files.delete(form)
  required('.file-content', form).replaceChildren()
  required('.file-size', form).replaceChildren()
  required('.event-range', form).replaceChildren()
  required('.file-send', form).replaceChildren()
  display(form, false)
  required('[name=input]', form).focus()
}

export function chooseFile(button: HTMLButtonElement, wait: Wait, active: (f: HTMLFormElement) => boolean, kind: 'text' | 'event') {
  const form = button.form
  if (!form || files.has(form) || form.ariaBusy === 'true') return
  const picker = document.createElement('input')
  picker.type = 'file'
  picker.accept = kind === 'event' ? '.ics,text/calendar' : '.txt,text/plain'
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
      let label = tr('UTF-8 bytes') + ' · ' + file.size
      let notice = tr('Only Test run sends this text to the Ratchet server.')
      if (kind === 'event') {
        const duration = eventDuration(text)
        if (!duration) throw Error(tr('Choose one non-recurring .ics event with UTC start and end times and a whole number of minutes.'))
        text = String(duration.minutes)
        label = tr('Interval in minutes')
        notice = tr('Only Test run sends the minutes. The calendar stays on this device.')
        required('.event-range', form).textContent = duration.start + ' → ' + duration.end
      }
      files.set(form, text)
      required('.file-content', form).innerHTML = sampleText(text)
      required('.file-size', form).textContent = label
      required('.file-send', form).textContent = notice
      display(form, true)
    }).then(() => {
      if (active(form) && files.has(form)) required('[data-act=discardToolFile]', form).focus()
    })
  }
  picker.click()
}
