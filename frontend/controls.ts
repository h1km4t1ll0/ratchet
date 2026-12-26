import { locale, tr } from './i18n.js'
import { icon as i } from './art.js'
export const h = (s: unknown) =>
  String(s ?? '').replace(
    /[<>&"']/g,
    (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' })[c]!,
  )
export const button = (act: string, icon: string | null, text = '', id: string | number = '', cls = 'secondary', title = text) =>
  `<button type="button" class="${cls}" data-act="${act}" data-id="${h(id)}" aria-label="${h(title)}" title="${h(title)}">${icon ? i(icon) : ''}${text ? `<span class="clip">${h(text)}</span>` : ''}</button>`
export const ib = (a: string, ic: string, t: string, id: string | number = '') => button(a, ic, '', id, 'icon', t)

// Only mark literal interface text. A retained form may also contain source,
// user input and runner output that happen to match a translation key.
export const liveLabel = (key: string, tag: 'strong' | 'span' = 'span') =>
  `<${tag} data-label="${h(key)}">${h(tr(key))}</${tag}>`

export function date(t: number) {
  const value = new Date(t)
  if (!Number.isFinite(t) || !Number.isFinite(value.getTime())) return ''
  return value.toLocaleString(locale, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
}

export const field = (title: string, key: string, value = '', type = 'text', extra = '') =>
  `<label>${title}${type === 'area' ? `<textarea rows="4" name="${key}" ${extra}>${h(value)}</textarea>` : `<input type="${type}" name="${key}" value="${h(value)}" ${extra}>`}</label>`
export const submit = (text: string) => `<button class="primary">${text}</button>`
export const item = (icon: string, title: string, desc: string | null, actions = '') =>
  `<div class="item"><div class="symbol">${i(icon)}</div><div class="grow"><h3>${h(title)}</h3>${desc ? `<p>${h(desc)}</p>` : ''}</div>${actions}</div>`
