import { locale } from './i18n.js'
import { icon as i } from './art.js'
export const h = (s: unknown) =>
  String(s ?? '').replace(
    /[<>&"']/g,
    (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' })[c]!,
  )
export const button = (act: string, icon: string | null, text = '', id: string | number = '', cls = 'secondary', title = text) =>
  `<button type="button" class="${cls}" data-act="${act}" data-id="${h(id)}" aria-label="${h(title)}" title="${h(title)}">${icon ? i(icon) : ''}${text ? `<span class="clip">${h(text)}</span>` : ''}</button>`
export const ib = (a: string, ic: string, t: string, id: string | number = '') => button(a, ic, '', id, 'icon', t)
export const date = (t: number) =>
  new Date(t).toLocaleString(locale, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
