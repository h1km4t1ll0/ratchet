import type { Notice } from './types.js'
import { icon } from './art.js'

const languages: Record<string, [string, string]> = {
  en: ['🇬🇧', 'English'],
  ru: ['🇷🇺', 'Русский'],
  zh: ['🇨🇳', '简体中文'],
  es: ['🇪🇸', 'Español'],
  fr: ['🇫🇷', 'Français'],
  de: ['🇩🇪', 'Deutsch'],
  pl: ['🇵🇱', 'Polski'],
  hi: ['🇮🇳', 'हिन्दी'],
  ja: ['🇯🇵', '日本語'],
  it: ['🇮🇹', 'Italiano'],
  pt: ['🇵🇹', 'Português'],
  nl: ['🇳🇱', 'Nederlands'],
  uk: ['🇺🇦', 'Українська'],
  cs: ['🇨🇿', 'Čeština'],
  sv: ['🇸🇪', 'Svenska'],
  tr: ['🇹🇷', 'Türkçe'],
}
const storageKey = 'ratchet.language'
export let locale = 'en'
let dictionary: Record<string, string> = {}
const refresh: (() => void)[] = []

// Only literal interface labels and known server errors are translated.
export const tr = (key: string) => (Object.hasOwn(dictionary, key) ? dictionary[key] : key)

// Keep references held by the composer when updating shared lists of labels.
export function localized<T extends object>(build: () => T) {
  const values = build()
  refresh.push(() => Object.assign(values, build()))
  return values
}

async function change(code: string) {
  if (!Object.hasOwn(languages, code) || code === locale) return
  let next: typeof dictionary = {}
  if (code !== 'en') {
    const res = await fetch('/locales/' + code + '.json')
    if (!res.ok) throw Error()
    next = await res.json()
    // Labels are plain text. Some appear inside double-quoted HTML attributes.
    if (!next['Language'] || Object.values(next).some((v) => typeof v !== 'string' || /[<>"]/.test(v)))
      throw Error()
  }
  dictionary = next
  document.documentElement.lang = locale = code
  document.getElementById('veil')!.ariaLabel = tr('Close menu')
  refresh.forEach((update) => update())
}

// Only an explicit selection may change the shared preference. Startup
// can finish after a newer selection in another tab.
function remember(code: string) {
  try {
    localStorage.setItem(storageKey, code)
  } catch {
    /* Private browsing. */
  }
}

export function languageButton() {
  const [flag, name] = languages[locale]
  return `<button class="language" type="button" popovertarget="languages" title="${tr('Language')} · ${name}" aria-label="${tr('Select language')} · ${name}"><span aria-hidden="true">${flag}</span><b>${locale.toUpperCase()}</b>${icon('down', 13)}</button>`
}

export async function setupLanguages(redraw: () => void, notice: Notice) {
  const menu = document.getElementById('languages')!
  const trigger = () => document.querySelector<HTMLElement>('.language')
  let saved
  try {
    saved = localStorage.getItem(storageKey)
  } catch {
    /* Use English. */
  }
  if (saved) await change(saved).catch(() => notice(tr('Failed to load language')))
  function position() {
    const rect = trigger()?.getBoundingClientRect()
    if (!rect) return
    menu.style.right = Math.max(10, Math.min(innerWidth - rect.right, innerWidth - 350)) + 'px'
    const above = rect.bottom > innerHeight / 2
    menu.style.top = above ? 'auto' : rect.bottom + 7 + 'px'
    menu.style.bottom = above ? innerHeight - rect.top + 7 + 'px' : 'auto'
    menu.style.maxHeight = Math.max(100, (above ? rect.top : innerHeight - rect.bottom) - 20) + 'px'
  }
  menu.addEventListener('beforetoggle', (e) => {
    if ((e as ToggleEvent).newState !== 'open') return
    menu.ariaLabel = tr('Language')
    menu.innerHTML = Object.entries(languages)
      .map(
        ([code, [flag, name]]) =>
          `<button type="button" lang="${code}" data-language="${code}" aria-pressed="${code === locale}" ${code === locale ? 'autofocus' : ''}><span aria-hidden="true">${flag}</span>${name}${code === locale ? icon('check', 15) : ''}</button>`,
      )
      .join('')
    position()
  })
  window.addEventListener('resize', () => {
    if (menu.matches(':popover-open')) position()
  })
  menu.addEventListener('keydown', (e) => {
    const buttons = [...menu.querySelectorAll('button')]
    const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 2, ArrowUp: -2 }[e.key]
    if (!step) return
    e.preventDefault()
    buttons[(buttons.indexOf(e.target as HTMLButtonElement) + step + buttons.length) % buttons.length].focus()
  })
  menu.addEventListener('click', async (e) => {
    if (!(e.target instanceof Element)) return
    const code = e.target.closest('button')?.dataset.language
    if (!code || menu.ariaBusy === 'true') return
    if (code !== locale) {
      menu.ariaBusy = 'true'
      try {
        await change(code)
      } catch {
        notice(tr('Failed to load language'))
        return
      } finally {
        menu.ariaBusy = 'false'
      }
      remember(code)
      redraw()
    } else remember(code)
    if (menu.matches(':popover-open')) menu.hidePopover()
    trigger()?.focus({ preventScroll: true })
  })
}
