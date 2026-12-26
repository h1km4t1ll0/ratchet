import type { Context } from '../types.js'
import { required, errorMessage } from '../dom.js'
import { locale, tr } from '../i18n.js'
import { refreshEditButton } from './schedule-edit.js'
import { proofError } from './proof.js'

// Shared lifecycle for asynchronous forms. Never put a result in a new
// dialog if the user closed the initiating form while a proof was running.
export function formState({ modal, notice }: Pick<Context, 'modal' | 'notice'>) {
  const active = (f: HTMLFormElement) => f.isConnected && (!f.closest('dialog') || modal.open)
  async function wait(f: HTMLFormElement, btn: HTMLButtonElement, text: string, fn: () => Promise<void>) {
    if (f.ariaBusy === 'true') return
    const target = required('.hex-error', f)
    const saved = btn.innerHTML
    const language = locale
    target.textContent = ''
    f.ariaBusy = 'true'
    btn.innerHTML = `<span class="spin"></span>${text}`
    const controls = [...f.querySelectorAll<HTMLButtonElement | HTMLInputElement | HTMLTextAreaElement>('button:enabled,input:enabled,textarea:enabled')]
    controls.forEach((b) => (b.disabled = true))
    try {
      await fn()
    } catch (err) {
      const message = errorMessage(err)
      if (active(f)) {
        if (f.dataset.flow && (message.includes('invalid JSON') || message.includes('missing field')))
          target.textContent = tr('Hex could not parse the task. Clarify what needs to be done.')
        else target.innerHTML = proofError(message)
        target.scrollIntoView({ block: 'nearest' })
      } else if (!f.classList.contains('code-check')) {
        // A dismissed inspector owns its diagnostics. Keep reporting failed
        // saves even when the user has left the form that submitted them.
        notice(message)
      }
    } finally {
      f.ariaBusy = 'false'
      btn.innerHTML = saved
      if (f.id === 'chatEdit' && language !== locale) refreshEditButton(btn)
      controls.forEach((b) => (b.disabled = false))
    }
  }
  return { active, wait }
}

export type FormState = ReturnType<typeof formState>
export type Wait = FormState['wait']
