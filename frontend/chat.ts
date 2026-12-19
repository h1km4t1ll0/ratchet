import type { Approval } from './types.js'
import { linksMarkdown } from './inside.js'
import { tr } from './i18n.js'
import { h, button, ib } from './controls.js'

function inline(text: string) {
  return linksMarkdown(h(text).replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>'))
}

// Only emit our own fixed HTML tags. File content and model HTML stay inert.
export function markdown(text: string, canVerify = false) {
  const parts = text.split('```')
  return parts
    .map((part, n) => {
      if (n % 2) {
        const idx = part.indexOf('\n')
        const lang = idx < 0 ? '' : part.slice(0, idx)
        const code = idx < 0 ? part : part.slice(idx + 1)
        const verify = canVerify && n + 1 < parts.length && /^(rattle|rt)$/i.test(lang.trim()) && code.trim()
          ? button('writeScript', 'shield', tr('Verify Rattle code'), 'snippet', 'quiet check-snippet')
          : ''
        return (
          '<section class="snippet"><div class="row"><small class="grow">' +
          h(lang) +
          '</small>' + verify +
          ib('snippet', 'copy', tr('Copy text')) +
          '</div><pre>\n' +
          h(code) +
          '</pre></section>'
        )
      }
      return part
        .split('\n')
        .map((line) => {
          if (/^#{1,4} /.test(line))
            return '<strong class="subtitle">' + inline(line.replace(/^#+ /, '')) + '</strong>'
          if (/^[-*] /.test(line)) return '<span class="bullet">' + inline(line.slice(2)) + '</span>'
          return inline(line)
        })
        .join('\n')
    })
    .join('')
}

export function preview(action: Approval) {
  const { tool, path, old, input } = action
  const desc: Record<string, string> = {
    computer: tr('The selected model receives interface text.'),
    propose: tr('Pass module to provider and prepare edit without installation'),
    remember: tr('Add to memory'),
    organize: tr('Organize files'),
    mkdir: tr('Create folder'),
    move: tr('Move file'),
    edit: tr('Replace file fragment'),
    write: tr('Create file'),
    plugin: tr('Pass text to external tool'),
  }
  return (
    '<h3 class="approval-title"><span class="hex" data-pose="found" aria-hidden="true"></span>' +
    h(desc[tool] || tool) +
    '</h3>' +
    (path ? '<p><code>' + h(path) + '</code></p>' : '') +
    (old ? '<pre class="removed">' + h(old) + '</pre>' : '') +
    (input ? '<pre class="added">' + h(input) + '</pre>' : '') +
    `<p>${tr('Permission is one-time. Request will be denied in two minutes.')}</p>`
  )
}
