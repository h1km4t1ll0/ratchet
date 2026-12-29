import type { Workspace } from '../app/workspace.js'
import type { Mission } from '../types.js'
import { locale, tr } from '../i18n.js'
import { icon } from '../art.js'
import { h } from '../controls.js'
import { required } from '../dom.js'

function previewText(text: unknown, limit: number): text is string {
  return typeof text === 'string' && text.length <= limit && !!text.trim() &&
    !/[\0\p{Cs}]/u.test(text) && new TextEncoder().encode(text).length <= limit
}

// The host compares ordinary files at the same path with renames disabled.
// Count only complete hunks. Lines of code can themselves start with +++ or ---.
function unifiedDiff({ files, diff }: Mission) {
  if (!previewText(diff, 128 * 1024) || !diff.endsWith('\n')) return
  const lines = diff.slice(0, -1).split('\n')
  const changed = new Set<string>()
  const rows: string[] = []
  let i = 0, added = 0, removed = 0
  while (i < lines.length) {
    const header = i
    const file = files.find(path => lines[i] === 'diff --git a/' + path + ' b/' + path)
    if (!file || changed.has(file)) return
    changed.add(file)
    i++
    if (/^index [a-f0-9]{4,40}\.\.[a-f0-9]{4,40}(?: 100(?:644|755))?$/.test(lines[i])) i++
    if (lines[i++] !== '--- a/' + file || lines[i++] !== '+++ b/' + file) return
    // Keep the original text intact but display the repeated path only once.
    const prefix = lines.slice(header, i - 1).join('\n') + '\n+++ b/'
    rows.push(`<span class="diff-path"><span hidden>${h(prefix)}</span>${h(file)}\n</span>`)
    const before = added + removed
    while (i < lines.length && !lines[i].startsWith('diff --git ')) {
      const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: |$)/.exec(lines[i])
      if (!hunk) return
      let left = Number(hunk[1]), right = Number(hunk[3])
      let old = Number(hunk[2] ?? 1), next = Number(hunk[4] ?? 1)
      if (left + old > 0xffffffff || right + next > 0xffffffff || (old && !left) || (next && !right)) return
      rows.push(`<span class="diff-hunk">${h(lines[i++])}\n</span>`)
      while (i < lines.length && (old || next || lines[i].startsWith('\\'))) {
        const line = lines[i++]
        const mark = line[0]
        let kind = 'context'
        if (mark === '+') { next--; added++; kind = 'add' }
        else if (mark === '-') { old--; removed++; kind = 'remove' }
        else if (mark === ' ') { old--; next-- }
        else if (line === '\\ No newline at end of file') kind = 'note'
        else return
        if (old < 0 || next < 0) return
        const from = mark === ' ' || mark === '-' ? left++ : ''
        const to = mark === ' ' || mark === '+' ? right++ : ''
        rows.push(`<span class="diff-${kind}" data-from="${from}" data-to="${to}">${h(line).replaceAll('\r', '&#13;')}\n</span>`)
      }
      if (old || next) return
    }
    if (added + removed === before) return
  }
  const bytes = new Intl.NumberFormat(locale, { style: 'unit', unit: 'byte', unitDisplay: 'long' })
  const size = bytes.format(new TextEncoder().encode(diff).length)
  return `<details class="develop-diff">
    <summary><span>${icon('edit', 16)}${tr('View diff')}</span>
      <small>${tr('Changed files')} · ${changed.size}</small>
      <b class="good">+${added}</b><b class="danger">−${removed}</b></summary>
    <div class="develop-copy"><code>${h(size)}</code>
      <button type="button">${icon('download', 15)}${h(tr('Download patch'))}</button></div>
    <pre tabindex="0" aria-label="${h(tr('View diff'))}">${rows.join('')}</pre>
  </details>`
}

// Export the exact host text, including Git headers hidden for readability.
// Never reconstruct a patch from highlighted lines or follow a remote URL.
function patchDownload(result: HTMLElement, { revision, diff }: Mission, active: () => boolean) {
  const review = result.querySelector<HTMLDetailsElement>('.develop-diff')
  if (!review || !revision || !diff) return
  const button = required<HTMLButtonElement>('button', review)
  const content = required('pre', review)
  button.onclick = event => {
    if (!event.isTrusted || !active() || !review.open || !button.isConnected ||
        !review.contains(content) || !result.contains(review) || content.textContent !== diff) return
    const file = new Blob([diff], { type: 'text/x-patch;charset=utf-8' })
    const link = document.createElement('a')
    link.download = 'ratchet-' + revision.slice(0, 12) + '.patch'
    link.href = URL.createObjectURL(file)
    try { link.click() } finally { setTimeout(() => URL.revokeObjectURL(link.href), 1000) }
  }
}

// Format only Ratchet's draft structure. The proposed title and summary
// stay literal, even if they contain links, HTML or Markdown headings.
const hidden = (syntax: string) => `<span hidden>${h(syntax)}</span>`

function reportTable(lines: string[]) {
  const columns = lines[0].slice(2, -2).split(' | ')
  if (!['Role | Calls used | Limit', 'Role | Calls used | Limit | Metered calls | Reported tokens',
    'Phase | Metered calls | Reported tokens'].includes(columns.join(' | ')) ||
    lines[1] !== '| --- |' + ' ---: |'.repeat(columns.length - 1) || lines.length < 3 || lines.length > 7) return
  const rows = []
  for (const [i, line] of lines.entries()) {
    if (i === 1) {
      rows.push(hidden(line))
      continue
    }
    const cells = line.slice(2, -2).split(' | ')
    if (cells.length !== columns.length || cells.some(cell => !cell || cell.includes('|'))) return
    const row = cells.map((cell, j) => {
      const role = i === 0 ? 'columnheader' : j === 0 ? 'rowheader' : 'cell'
      return `<span role="${role}" data-label="${h(columns[j])}">${hidden(j ? ' | ' : '| ')}${h(cell)}</span>`
    })
    rows.push(`<div role="row">${row.join('')}${hidden(' |')}</div>`)
  }
  return `<div role="table" data-cols="${columns.length}">${rows.join('\n')}</div>`
}

function reportBody(source: string, m: Mission) {
  if (!source.startsWith("# Local draft for review\n\n## Hex's proposal\n\n    ") ||
      source.includes('\r') || !source.endsWith('\n')) return
  const lines = source.split('\n')
  if (lines.length > 160 || !lines[5]?.startsWith('    ') || !lines[4].trim() || !lines[5].trim()) return
  const identity = ['', '## Checked revision', '', '- Branch: ' + m.branch,
    '- Base: ' + m.base, '- Candidate: ' + m.revision]
  if (identity.some((line, i) => line !== lines[i + 6])) return
  const parts: string[] = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (!line) parts.push('')
    else if (i === 4) parts.push(`<h4 dir="auto">${hidden('    ')}${h(line.slice(4))}</h4>`)
    else if (i === 5) parts.push(`<div class="pr-description" dir="auto">${hidden('    ')}${h(line.slice(4))}</div>`)
    else if (line.startsWith('| ')) {
      const start = i
      while (lines[i + 1]?.startsWith('| ')) i++
      const table = reportTable(lines.slice(start, i + 1))
      if (!table) return
      parts.push(table)
    } else if (line.startsWith('#')) {
      const prefix = line.match(/^#{1,3} /)?.[0]
      if (!prefix) return
      const tag = i < 4 ? 'span' : 'h5'
      parts.push(`<${tag} class="pr-label">${hidden(prefix)}${h(line.slice(prefix.length))}</${tag}>`)
    } else {
      const list = line.startsWith('- ')
      const text = list ? line.slice(2) : line
      const code = h(text).replace(/\x60([^\x60]+)\x60/g, (_, value) =>
        `<code>${hidden('`')}${value}${hidden('`')}</code>`)
      parts.push(list ? `<div class="pr-field">${hidden('- ')}${code}</div>` : `<div class="pr-note">${code}</div>`)
    }
  }
  // The rendered text must round-trip exactly, including all delimiters.
  const body = document.createElement('div')
  body.className = 'pr-report'
  body.innerHTML = parts.join('\n')
  if (body.textContent !== source) return
  return { body, title: lines[4].slice(4) }
}

function draftView(preview: HTMLElement, value: HTMLElement, source: string, m: Mission, visible: () => boolean) {
  const report = reportBody(source, m)
  if (!report) return
  const { body, title } = report
  const summary = document.createElement('strong')
  summary.className = 'pr-title'
  summary.dir = 'auto'
  summary.textContent = title
  const result = preview.parentElement!
  const revision = required('dl', result)
  result.prepend(summary)
  result.append(revision)
  const raw = document.createElement('button')
  raw.type = 'button'
  raw.setAttribute('aria-label', tr('Code') + ' · PR.md')
  raw.innerHTML = icon('terminal', 15) + 'PR.md'
  required('.develop-copy code', preview).replaceWith(raw)
  function show(original: boolean) {
    raw.setAttribute('aria-pressed', String(original))
    value.replaceChildren(original ? source : body)
    value.scrollTop = 0
  }
  show(false)
  raw.onclick = event => {
    if (event.isTrusted && visible()) show(value.contains(body))
  }
  return () => show(true)
}

export function outcome(m: Mission, result: HTMLElement, active: () => boolean, notice: Workspace['notice']) {
  if (m.stage === 'stopped') {
    result.innerHTML = `<p>${tr('No verified draft was produced. Your checkout is unchanged.')}</p>`
    return
  }
  if (m.stage !== 'ready') return
  result.innerHTML = `<dl><dt>${tr('Private branch')}</dt><dd><code>${h(m.branch)}</code></dd>
    <dt>${tr('Draft revision')}</dt><dd><code>${h(m.revision)}</code></dd></dl>
    ${unifiedDiff(m) ?? `<p>${tr('Open the private draft on the host to review the full diff.')}</p>`}`
  patchDownload(result, m, active)
  const source = m.pr
  if (!previewText(source, 32 * 1024)) return
  result.insertAdjacentHTML('beforeend', `<details class="develop-pr">
    <summary><span>${icon('log', 16)}${tr('PR draft')}</span></summary>
    <div class="develop-copy"><code>PR.md</code>
      <button type="button">${icon('copy', 15)}${tr('Copy text')}</button></div>
    <div role="region" aria-label="${h(tr('PR draft'))}" tabindex="0"></div>
  </details>`)
  const preview = required<HTMLDetailsElement>('.develop-pr', result)
  const value = required('[role=region]', preview)
  const copy = required<HTMLButtonElement>('button', preview)
  value.textContent = source
  const visible = () => active() && preview.open && result.contains(preview) && preview.contains(copy) && preview.contains(value) &&
    value.textContent === source && (value.querySelector('textarea')?.value ?? source) === source
  const original = draftView(preview, value, source, m, visible)
  copy.onclick = async event => {
    if (!event.isTrusted || !visible() || copy.disabled) return
    copy.disabled = true
    try {
      await navigator.clipboard.writeText(source)
      if (visible()) notice(tr('Copied'))
    } catch {
      if (visible()) {
        original?.()
        // A DOM range can silently omit the last line break. Select the
        // actual text in a read-only control when clipboard access fails.
        const text = document.createElement('textarea')
        text.readOnly = true
        text.setAttribute('aria-label', tr('PR draft'))
        text.defaultValue = source
        value.replaceChildren(text)
        text.focus()
        text.select()
        notice(tr('Copy the selected result manually.'))
      }
    } finally {
      copy.disabled = false
    }
  }
}
