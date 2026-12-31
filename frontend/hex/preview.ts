import { countUnit } from './counts.js'
import { proofDigest } from './toolcases.js'
import { proofBadge } from './proof.js'
import type { Message, ToolPlan, Plan, PackingInputs } from '../types.js'
import { tr } from '../i18n.js'
import { icon as i } from '../art.js'
import { h, button } from '../controls.js'

// A textarea drops leading LF and normalizes CR. Replay the stored message
// instead. Only a complete current draft can supply an input and expectation.
function validToolReview(plan: ToolPlan): plan is ToolPlan & { sample: string } {
  return plan.kind === 'tool' && typeof plan.token === 'string' && !!plan.token &&
    typeof plan.title === 'string' && !!plan.title.trim() && proofDigest(plan.proof) && typeof plan.example === 'string' &&
    typeof plan.sample === 'string' && /\P{White_Space}/u.test(plan.sample) &&
    typeof plan.script === 'string' && !!plan.script.trim() && !plan.script.includes('\0') &&
    (!('recovery' in plan || 'recoveryEvidence' in plan) || !!checkedRecovery(plan))
}

function pendingPlan(messages: Message[], token: string): Plan | ToolPlan | undefined {
  const current = messages.findLast(m => m.role === 'plan' || m.decision)
  if (current?.role !== 'plan' || !token) return
  try {
    const plan = JSON.parse(current.content)
    return plan?.token === token ? plan : undefined
  } catch {
    return
  }
}

export function pendingExample(messages: Message[], token: string) {
  const plan = pendingPlan(messages, token)
  if (!plan || !('kind' in plan) || plan.kind !== 'tool' || !validToolReview(plan)) return
  return { input: plan.example, expected: plan.sample }
}

export function pendingCorrection(messages: Message[], token: string) {
  const plan = pendingPlan(messages, token)
  if (plan && 'kind' in plan && plan.kind === 'tool' && validToolReview(plan) && plan.recoveryEvidence)
    return plan.recoveryEvidence.proof
  return undefined
}

export function matchesPendingSource(messages: Message[], token: string, script: unknown) {
  return typeof script === 'string' && pendingPlan(messages, token)?.script === script
}

// Keep ordinary examples readable. Expose empty strings, edge spaces and
// control characters as JSON so the browser cannot silently replace them.
export function sampleText(text: string) {
  const hidden = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu
  if (text && text === text.trim() && !hidden.test(text)) return h(text)
  const literal = JSON.stringify(text).replace(hidden, ch =>
    ch.split('').map(unit => '\\u' + unit.charCodeAt(0).toString(16).padStart(4, '0')).join(''))
  return `<small>JSON</small> <code>${h(literal)}</code>`
}

// A count is separate from the Rattle verdict. Show only a recognized
// server unit alongside a complete, tested decimal result.
function checkedUnit(plan: ToolPlan) {
  if (plan.textRule !== undefined || plan.outputCheck !== 'input' || typeof plan.sample !== 'string' ||
      !/^(?:0|[1-9][0-9]*)$/.test(plan.sample)) return
  return countUnit(plan.measurement)
}

function textOperation(plan: ToolPlan) {
  if (plan.measurement !== undefined || plan.outputCheck !== 'input') return
  switch (plan.textRule) {
    case 'upper': return tr('Uppercase')
    case 'trim': return tr('Trim surrounding whitespace')
    case 'spaces': return tr('Trim and collapse whitespace')
    default: return
  }
}

// A legacy score can stand alone. Once the server supplies case results,
// never fall back to a score when the two records disagree.
function checkedRecovery(plan: ToolPlan) {
  const { recovery: row, recoveryEvidence: evidence } = plan
  if (!row || !proofDigest(row.prior) || row.prior === plan.proof || row.cases !== 6 || row.after !== row.cases ||
      !Number.isInteger(row.before) || row.before < 0 || row.before > row.cases - 2) return
  const utf8 = new TextEncoder()
  if (Object.keys(row).length !== 4 || !(checkedUnit(plan) || textOperation(plan)) ||
      !/^[a-zA-Z0-9_-]{1,64}$/.test(plan.token) || !/^[a-zA-Z0-9_-]{1,32}$/.test(plan.title) ||
      utf8.encode(plan.example).length > 1024 || utf8.encode(plan.sample).length > 4096 ||
      plan.local !== undefined || plan.packing !== undefined) return
  if ('recoveryEvidence' in plan) {
    if (!evidence || Object.keys(evidence).length !== 6 ||
        evidence.suite !== 'transform-v1' || evidence.prior !== row.prior || evidence.proof !== plan.proof ||
        evidence.operation !== (plan.measurement ?? plan.textRule) ||
        typeof evidence.before !== 'string' || !/^[01]{6}$/.test(evidence.before) ||
        evidence.before.replaceAll('0', '').length !== row.before || evidence.after !== '111111') return
  }
  return row
}

function recoveryScore(row: NonNullable<ToolPlan['recovery']>) {
  return `${tr('Before')} ${row.before}/${row.cases} → ${tr('Suggestion')} ${row.after}/${row.cases}`
}

function legacyRecovery(plan: ToolPlan) {
  const row = checkedRecovery(plan)
  if (!row) return ''
  return `<div class="recovery">
    <strong>${tr('Hex reproduced the error and tested a correction.')}</strong>
    <small>${tr('Test cases')} · ${recoveryScore(row)}</small>
    <small>${tr('Review the draft before saving.')}</small>
  </div>`
}

export function recoveryDetails(plan: ToolPlan, interactive = false): string {
  const evidence = plan?.recoveryEvidence
  if (!evidence || !plan.recovery || !validToolReview(plan)) return ''
  // The bit order is part of transform-v1 in src/custom/recovery.rt.
  const cases = [tr('Short text'), tr('Spaces and tabs'), tr('Mixed line endings'),
    tr('Multilingual text'), tr('Long text with spaces'), tr('Long text with emoji')]
  const cell = (match: string) => match === '1' ? `<td class="good">${tr('Passed')}</td>`
    : `<td class="miss">${tr('Did not match')}</td>`
  const rows = cases.map((label, n) =>
    `<tr><th scope="row">${label}</th>${cell(evidence.before[n])}${cell(evidence.after[n])}</tr>`).join('')
  return `<div class="recovery">
    <strong>${interactive ? tr('Hex reproduced the error and tested a correction.') : h(checkedUnit(plan) || textOperation(plan))}</strong>
    <small>${recoveryScore(plan.recovery)}</small>
    <details class="correction"><summary>${tr('Correction evidence')}</summary>
      <table aria-label="${tr('Correction evidence')}"><thead><tr>
        <th scope="col">${tr('Test cases')}</th><th scope="col">${tr('Before')}</th>
        <th scope="col">${tr('Suggestion')}</th></tr></thead><tbody>${rows}</tbody></table>
      <small>${tr('Each version ran twice per example. These results cover only the six examples shown.')}</small>
      <dl><dt>${tr('Before')} · SHA-256</dt><dd><code>${evidence.prior}</code></dd>
        <dt>${tr('Suggestion')} · SHA-256</dt><dd><code>${evidence.proof}</code></dd></dl>
    </details>
    ${interactive ? `<small>${tr('Hex checks the correction again when you enable it.')}</small>
      ${button('recheckTool', 'refresh', tr('Recheck correction'), plan.proof, 'quiet')}
      <span class="correction-result" role="status"></span>` : ''}
  </div>`
}

// A display check only. Never infer the rule from the tool name or
// suggest that Rattle proved what the user meant by the question.
export function packingBreakdown(data: PackingInputs | undefined, output: string, input?: string) {
  if (!data || !Number.isInteger(data.items) || data.items < 0 || data.items > 0xffffffff ||
      !Number.isInteger(data.capacity) || data.capacity < 1 || data.capacity > 0xffffffff ||
      !/^(?:0|[1-9][0-9]{0,9})$/.test(output) || Number(output) > 0xffffffff) return ''
  if (input !== undefined && (!/^[0-9]{1,10}$/.test(input) || Number(input) !== data.items)) return ''
  const count = BigInt(output)
  const size = BigInt(data.capacity)
  const total = count * size
  const items = BigInt(data.items)
  if (total < items || total - size >= items) return ''
  const lower = count === 0n ? '' : `<span>${tr('One fewer pack')}</span><code>${count - 1n} × ${size} = ${total - size}</code>`
  return `<details class="packing"><summary>${tr('Minimum packs')} · ${count}</summary>
    <div><span>${tr('Items to pack')}</span><code>${items}</code>${lower}
    <span>${tr('Total capacity')}</span><code>${count} × ${size} = ${total}</code></div></details>`
}

export function toolPlan(plan: ToolPlan, active: boolean) {
  const title = h(plan.title)
  const source = `<pre><code>${h(plan.script).replaceAll('\r', '&#13;')}</code></pre>`
  if (!active) return `<details><summary>${tr('Tool')} · ${title}</summary>${source}</details>`
  const valid = validToolReview(plan)
  const unit = valid && checkedUnit(plan)
  const operation = unit || (valid && textOperation(plan))
  // Pre-fill only an exact, editable copy. One extra LF protects a
  // leading blank line. The original remains available for a separate run.
  const initial = valid && !/[\r\0]/.test(plan.example) ? plan.example : ''
  return `<form id="toolPlan" class="hex-panel in-plan" data-token="${h(plan.token)}"${valid ? '' : ' data-rejected="true"'}>
    <div class="row"><span class="job-icon">${i('tool', 18)}</span><strong class="grow clip"><small>/use</small> ${title}</strong></div>
    ${valid ? `${proofBadge(plan.proof, undefined, plan.outputCheck === 'input' ? 'input' : undefined)}
      ${plan.local && plan.outputCheck === 'input' ? packingBreakdown(plan.packing, plan.sample, plan.example) : ''}
      <div class="build-preview tool-example">
        <div><small>${tr('Input')}</small><div class="pre">${sampleText(plan.example)}</div></div>
        <div><small>${tr('Actual output')}${operation ? ' · ' + h(operation) : ''}</small><div class="pre">→ ${sampleText(plan.sample)}</div></div>
        ${unit ? `<small class="count-check">${tr('Count checked on empty and multilingual text.')}</small>` : ''}
        <div class="example-actions">
          ${button('replayTool', 'refresh', tr('Run original example'), '', 'quiet')}
          <span role="status"></span>
        </div>
        ${plan.recoveryEvidence ? recoveryDetails(plan, true) : operation ? legacyRecovery(plan) : ''}
      </div>` : ''}
    <details class="tool-code"><summary>${tr('Code')} · Rattle</summary>${source}</details>
    ${valid ? `<details class="tool-test"><summary>${tr('Try your own input')}</summary>
      <textarea rows="3" aria-label="${tr('Try your own input')}" spellcheck="false">\n${h(initial)}</textarea>
      ${button('tryTool', 'play', tr('Test run'))}
      <div class="dry-run pre" role="status" hidden></div>
    </details>` : ''}
    ${valid && plan.local === true ? `<p>${tr('Hex checked the boundary and nearby inputs.')} ${tr('Enable to reuse this rule in chat without a model.')}</p>` : ''}
    <small>${tr('Text and calculations only. No file or network access.')}</small>
    <div class="hex-error" role="alert">${valid ? '' : tr('Incomplete preview. Generate a new tool.')}</div>
    <div class="hex-bottom">${button('cancelTool', null, tr('Cancel'), '', 'quiet')}<button class="primary"${valid ? '' : ' disabled'}>${tr('Enable')}</button></div>
  </form>`
}
