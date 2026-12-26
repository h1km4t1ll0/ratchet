import { durationRule } from './duration.js'
import type { InstalledTool } from './toolcases.js'
import type { Review } from '../types.js'
import { proofDigest, toolCases } from './toolcases.js'
import { tr } from '../i18n.js'
import { button, h, liveLabel } from '../controls.js'
import { icon } from '../art.js'

// Legacy drafts may include an SDK trace without a verified executable.
export function proofBadge(digest: unknown, mode?: 'verify' | 'preview', check?: Review['outputCheck']): string {
  if (!proofDigest(digest)) return ''
  // Only saved plan evidence belongs here. A fresh standalone verdict
  // says nothing about a tool's behavior on additional inputs.
  const evidence = mode ? '' : check === 'input' ? liveLabel('Hex reproduced a different result on another input.')
    : check === 'report' ? liveLabel('Hex traced the report to the function result.') : ''
  const state = mode === 'verify' ? liveLabel('Not executed') : mode === 'preview' ? liveLabel('Test run') : ''
  return `<details class="proof">
    <summary class="build-ok">${icon('shield', 17)}${liveLabel('Verified by Rattle', 'strong')}${state}${icon('down', 14)}${evidence ? `<span class="output-check">${evidence}</span>` : ''}</summary>
    <div class="proof-info">
      <div class="proof-steps">${icon('check', 15)} theorem ${icon('right', 13)} ${icon('check', 15)} verdict</div>
      <p>${liveLabel('Rattle verified program safety and the declared contracts for this build.')}</p>
      <small>SHA-256 · ${liveLabel('Executable')}</small>
      <code>${digest}</code>
    </div>
  </details>`
}

// Show what actually failed. A compiler error or timeout is not a counterexample.
export function proofError(message: string): string {
  const match = /^(?:Task not enabled\. )?rattle build: (theorem|verdict)\b/.exec(message)
  if (!match) return h(message)
  const goal = match[1] === 'theorem' && /error: `([A-Za-z_][A-Za-z_0-9]*)` has goals\b/.exec(message)
  const title = goal ? liveLabel('Contract not proved') : liveLabel('Verification failed')
  return `<div class="proof-failure">
    <strong>${icon('close', 16)}${title}</strong>
    <div>${goal ? `<code>${h(goal[1])}</code> · ` : ''}${match[1]} · ${liveLabel('Not executed')}</div>
    <details><summary>${liveLabel('Compiler details')}</summary><pre>${h(message)}</pre></details>
  </div>`
}

// The two versions agree on the sample input. Only one satisfies the contract.
const example = `#[total]
fn empty(n: usize) -> bool
    ensures { result ≡ eqb n 0 }
{ n == 0 }

fn run() {
    println!("{}", empty(0));
}`
const broken = example.replace('n == 0', 'n == 0 || n == 7')

// Keep both candidate programs visible in source, and ask the same server
// check used by automatic repair. This view has no runner or approval path.
const weaker = broken.replace('result ≡ eqb n 0', 'result ≡ result')

export function repairExamples(script: string) {
  if (script !== broken) return
  return [example, weaker].map(candidate => ({ base: script, script: candidate }))
}

export function repairComparison(base: string, candidate: string, status: unknown) {
  if (status !== 'body' && status !== 'blocked') throw Error(tr('Ratchet server unavailable'))
  const before = base.split('\n')
  const after = candidate.split('\n')
  const changed = before.findIndex((line, i) => line !== after[i])
  if (changed < 0 || before.length !== after.length || before.some((line, i) => i !== changed && line !== after[i]))
    throw Error(tr('Ratchet server unavailable'))
  const blocked = status === 'blocked'
  return `<div class="repair-change ${blocked ? 'blocked' : 'eligible'}">
    <strong>${icon(blocked ? 'close' : 'right', 16)}${blocked ? tr('Blocked by Ratchet') : tr('Eligible for Rattle verification')}</strong>
    <code><del>− ${h(before[changed].trim())}</del><ins>+ ${h(after[changed].trim())}</ins></code>
  </div>`
}

export function alternateExample(script: string): string | undefined {
  if (script === example) return broken
  return script === broken ? example : undefined
}

export function exampleGuide(script: string): string {
  if (!alternateExample(script)) return ''
  const failing = script === broken
  const hint = failing
    ? tr('Both versions accept 0. This one also accepts 7, violating the contract.')
    : tr('The contract requires empty(n) to return true only for zero.')
  return `<div class="example-guide${failing ? ' changed' : ''}">
    <div>${hint}</div>
    ${failing ? `<button type="button" class="quiet" data-act="compareFixes" aria-expanded="false" aria-controls="repairChanges">${icon('route', 15)}${tr('Compare fixes')}</button>` : ''}
    ${button('toggleExample', failing ? 'refresh' : 'route', failing ? tr('Fix example') : tr('Try a bug'), '', 'quiet')}
    ${failing ? '<section id="repairChanges" class="repair-comparison" aria-live="polite" hidden></section>' : ''}
  </div>`
}

export function codeEditor(tool?: InstalledTool) {
  const source = `<div class="code-source">
      <label for="codeSource">${icon('terminal', 16)} ${h(tool?.name ?? 'main')}.rt</label>
      <textarea id="codeSource" name="script" rows="${tool ? 5 : 9}" spellcheck="false" autocapitalize="off" ${tool ? 'readonly' : 'required'}>\n${h(tool?.script ?? example)}</textarea>
      ${tool ? '' : `<div class="example-slot" aria-live="polite">${exampleGuide(example)}</div>`}
    </div>`
  const rule = tool?.calendar && durationRule(tool.name, tool.calendar)
  const output = '<div class="dry-run pre" hidden></div>'
  const verify = button('verifyJob', 'shield', tr('Verify without running'), '', tool ? '' : 'primary')
  const trial = button('testJob', 'play', tr('Test run'), '', tool ? 'primary' : '')
  return `<form id="jobPlan" class="hex-panel code-check" data-job="${crypto.randomUUID()}">
    ${tool ? `<label class="manual-input">
      <code class="tool-identifier">${h(tool.name)}</code>
      ${rule ? `<strong class="duration-rule">${h(rule)}</strong>` : ''}
      <textarea name="input" rows="${rule ? 1 : 3}" ${rule ? 'inputmode="numeric"' : ''} spellcheck="false"></textarea>
    </label>
    <div class="file-choices">
      ${button('openToolFile', 'folder', tr('Choose text file'), '', 'quiet')}
      ${tool.calendar ? button('openEventFile', 'clock', tr('Minutes from calendar (.ics)'), '', 'quiet') : ''}
    </div>
    <div class="file-input" hidden>
      <div class="row"><strong class="file-size grow"></strong>${button('discardToolFile', null, tr('Detach file'), '', 'quiet')}</div>
      <div class="file-content pre" tabindex="0"></div>
      <small class="event-range"></small><code class="event-operand"></code>
      <small class="file-send"></small>
    </div>` : source}
    <div class="code-actions">
      ${tool ? trial + verify : verify + trial}
    </div>
    ${tool ? output : ''}
    <div id="jobSummary" aria-live="polite"></div>
    <div class="hex-error" role="alert"></div>
    ${tool ? source + toolCases() : output + button('scheduleCode', 'clock', tr('Schedule a task'), '', 'quiet')}
  </form>`
}
