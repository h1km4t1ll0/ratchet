import { locale } from './i18n.js'
import { icon as i } from './art.js'
export const h = (s) =>
  String(s ?? '').replace(
    /[<>&"']/g,
    (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' })[c],
  )
export const button = (act, icon, text = '', id = '', cls = 'secondary', title = text) =>
  `<button type="button" class="${cls}" data-act="${act}" data-id="${h(id)}" aria-label="${h(title)}" title="${h(title)}">${icon ? i(icon) : ''}${text ? `<span class="clip">${h(text)}</span>` : ''}</button>`
export const ib = (a, ic, t, id = '') => button(a, ic, '', id, 'icon', t)
export const date = (t) =>
  new Date(t).toLocaleString(locale, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
