import type { Workspace } from '../app/workspace.js'
import type { Mission } from '../types.js'
import { locale, tr } from '../i18n.js'
import { icon } from '../art.js'
import { h } from '../controls.js'
import { required } from '../dom.js'
import { selectQuantity } from '../hex/event-result.js'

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
  const visible = () => active() && preview.open && copy.isConnected && value.isConnected && value.textContent === source
  copy.onclick = async event => {
    if (!event.isTrusted || !visible() || copy.disabled) return
    copy.disabled = true
    try {
      await navigator.clipboard.writeText(source)
      if (visible()) notice(tr('Copied'))
    } catch {
      if (visible()) selectQuantity(value, notice)
    } finally {
      copy.disabled = false
    }
  }
}
