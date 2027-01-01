import { comparisonList } from '../filters.js'
import type { Approval } from '../types.js'
import { linksMarkdown } from '../inside.js'
import { tr } from '../i18n.js'
import { icon } from '../art.js'
import { h, button, ib } from '../controls.js'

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

// Highlight one contiguous difference without splitting UTF-16 surrogate
// pairs. Only common context can be shortened. The exact strings remain
// available in JSON, including line endings, spaces and an empty replacement.
export function editPreview(before: string, after: string) {
  const a = Array.from(before)
  const b = Array.from(after)
  const length = Math.min(a.length, b.length)
  let start = 0, end = 0
  while (start < length && a[start] === b[start]) start++
  while (end < length - start && a[a.length - end - 1] === b[b.length - end - 1]) end++
  const context = 64
  const side = (chars: string[], label: string, style: string) => {
    const stop = chars.length - end
    const left = (start > context ? '…' : '') + chars.slice(Math.max(start - context, 0), start).join('')
    const right = chars.slice(stop, stop + context).join('') + (end > context ? '…' : '')
    const change = chars.slice(start, stop).join('')
    return `<div class="edit-side"><small>${h(label)}</small><pre class="${style}">${h(left)}<mark>${h(change)}</mark>${h(right)}</pre></div>`
  }
  return `<div class="edit-preview">${side(a, tr('Before'), 'removed')}${side(b, tr('Suggestion'), 'added')}
    <details><summary>JSON</summary><pre>${h(JSON.stringify({ old: before, input: after }, null, 2))}</pre></details>
  </div>`
}

// Use the exact same values for one-time consent and the saved action.
// There is no proof badge on model decisions or file operations.
export function settingPreview(action: Partial<Approval>) {
  const { tool, path, section, key, old, input } = action
  if (tool !== 'set_ini' || ![path, section, key, old, input].every(x => typeof x === 'string' && x.length)) return ''
  return `<div class="ini-review" dir="ltr">
    <dl><div><dt>${tr('Section')}</dt><dd>[${h(section)}]</dd></div>
        <div><dt>${tr('Setting')}</dt><dd>${h(key)}</dd></div></dl>
    <div class="ini-values">
      <div><small>${tr('Before')}</small><code>${h(old)}</code></div>
      ${icon('right', 16)}
      <div><small>${tr('New value')}</small><code>${h(input)}</code></div>
    </div>
  </div>`
}

const mcpTarget = /^([A-Za-z0-9_-]{1,64})\/([A-Za-z0-9_.-]{1,128})$/

function mcpPayload(input: unknown): input is string {
  return typeof input === 'string' && input.length <= 16384 && new TextEncoder().encode(input).length <= 16384
}

// Only the server can attach a query from a staged export. Keep the
// destination, full write payload and explicit decision visible as usual.
export function reviewable(action: Approval) {
  if (action.tool === 'mcp') {
    const { path, input } = action
    if ('selection' in action || typeof path !== 'string' || !mcpTarget.test(path) || !mcpPayload(input)) return false
    try {
      const args = JSON.parse(input)
      return args !== null && typeof args === 'object' && !Array.isArray(args)
    } catch {
      return false
    }
  }
  if (!('selection' in action)) return true
  const { selection, tool, path, input } = action
  if (tool !== 'write' || !selection || typeof selection !== 'object' || Object.keys(selection).length !== 4)
    return false
  const { table, column, rule, filter } = selection
  return [path, input, table, column].every(field => typeof field === 'string' && field.trim() !== '')
    && typeof rule === 'string' && typeof filter === 'string'
    && table !== path && rule !== path && table !== rule
    && filter === filter.trim() && column === column.trim()
}

function selectionPreview(action: Approval) {
  if (!reviewable(action))
    return `<p class="danger" role="alert">${tr('Incomplete query details. Deny this request and try again.')}</p>`
  if (!action.selection) return ''
  const { table, column, rule, filter } = action.selection
  const row = (label: string, value: string) =>
    `<dt>${h(label)}</dt><dd><bdi>${h(value)}</bdi></dd>`
  return `<section class="selection-preview">
    <dl>
      ${row(tr('Workspace file'), table)}
      ${rule ? row(tr('Rule file'), rule) : ''}
      ${row(tr('Column'), column)}
      ${row(tr('Filter'), filter || tr('All rows'))}
    </dl>
    ${comparisonList(filter)}
  </section>`
}

// Consume one JSON escape, escaped surrogate pair or literal code point.
// In particular, a doubled backslash never starts a Unicode escape.
// Only a closing quote followed by a colon ends an object key.
const jsonUnits = /\\u[dD][89aAbB][\da-fA-F]{2}\\u[dD][c-fC-F][\da-fA-F]{2}|\\u[\da-fA-F]{4}|\\["\\/bfnrt]|(")(?=[ \t\r\n]*:)|./gsu
const hiddenChar = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Zs}\p{Default_Ignorable_Code_Point}\u2800]/u

function mcpJson(input: string) {
  const parts: string[] = []
  let html = '', quoted = false, flagged = false
  for (const [source, beforeColon] of input.matchAll(jsonUnits)) {
    if (source === '"') {
      // Isolate normal right-to-left text from adjacent JSON punctuation.
      if (quoted) {
        const value = `"<bdi dir="ltr">${html}</bdi>"`
        parts.push(beforeColon ? `<span class="mcp-key">${value}</span>` : value)
      } else parts.push(html)
      html = ''
      quoted = !quoted
      continue
    }
    const escape = source.startsWith('\\') && source.length > 1
    const char: string = escape ? JSON.parse('"' + source + '"') : source
    const text = source === '\r' ? '&#13;' : h(source)
    if (char === ' ' || !hiddenChar.test(char) || (!quoted && !escape && /^[\r\n\t]$/.test(char))) {
      html += text
    } else if (escape) {
      flagged = true
      html += `<mark class="mcp-escape" dir="ltr">${text}</mark>`
    } else {
      flagged = true
      const code = 'U+' + char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')
      // Preserve the exact source in textContent without letting a literal
      // direction override or zero-width character participate in layout.
      html += `<span class="mcp-literal" data-code="${code}" role="img" aria-label="${code}"><span hidden>${text}</span></span>`
    }
  }
  parts.push(quoted ? `"<bdi dir="ltr">${html}</bdi>` : html)
  return { html: parts.join(''), flagged }
}

function mcpPreview(action: Approval) {
  const target = typeof action.path === 'string' && mcpTarget.exec(action.path)
  const input = mcpPayload(action.input) ? action.input : ''
  const { html, flagged } = mcpJson(input)
  const bytes = new TextEncoder().encode(input).length
  const label = tr('Data sent to the server')
  // The parser consumes one initial LF after <pre>. Supply it separately.
  return `<section class="mcp-review">
    <h3 class="approval-title">${icon('server', 19)}${h(tr('Call MCP tool'))}</h3>
    ${target ? `<dl class="mcp-target">
      <div><dt>${h(tr('MCP server'))}</dt><dd><code class="mcp-server" dir="ltr">${h(target[1])}</code></dd></div>
      <div><dt>${h(tr('Tool'))}</dt><dd><code class="mcp-name" dir="ltr">${h(target[2])}</code></dd></div>
    </dl>` : ''}
    ${input ? `<div class="mcp-payload"><strong>${h(label)}</strong><small dir="ltr">JSON · ${bytes} B</small></div>
      ${flagged ? `<p class="mcp-warning" role="note">${h(tr('Check hidden characters. U+ labels mark literal characters. Highlighted JSON escapes are shown as written.'))}</p>` : ''}
      <pre dir="ltr" role="region" tabindex="0" aria-label="${h(label)}">\n${html}</pre>` : ''}
    ${reviewable(action) ? '' : `<p class="danger" role="alert">${h(tr('Invalid MCP request. Deny this call.'))}</p>`}
    <p class="mcp-once">${h(tr('Permission is one-time. Request will be denied in two minutes.'))}</p>
  </section>`
}

export function preview(action: Approval) {
  const { tool, path, old, input } = action
  if (tool === 'mcp') return mcpPreview(action)
  const desc: Record<string, string> = {
    computer: tr('The selected model receives interface text.'),
    propose: tr('Pass module to provider and prepare edit without installation'),
    remember: tr('Add to memory'),
    organize: tr('Organize files'),
    mkdir: tr('Create folder'),
    move: tr('Move file'),
    edit: tr('Replace file fragment'),
    set_ini: tr('Change INI setting'),
    write: tr('Create file'),
    plugin: tr('Pass text to external tool'),
  }
  return (
    '<h3 class="approval-title"><span class="hex" data-pose="found" aria-hidden="true"></span>' +
    h(desc[tool] || tool) +
    '</h3>' +
    (path ? '<p><code>' + h(path) + '</code></p>' : '') +
    selectionPreview(action) +
    (settingPreview(action) || (tool === 'edit' && typeof old === 'string' && typeof input === 'string'
      ? editPreview(old, input)
      : (old ? '<pre class="removed">' + h(old) + '</pre>' : '') +
        (input ? '<pre class="added">' + h(input) + '</pre>' : ''))) +
    `<p>${tr('Permission is one-time. Request will be denied in two minutes.')}</p>`
  )
}
