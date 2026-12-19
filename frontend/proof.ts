import { toolCases } from './toolcases.js'
import { tr } from './i18n.js'
import { button, h } from './controls.js'
import { icon } from './art.js'

// Legacy drafts may include an SDK trace without a verified executable.
export function proofBadge(digest: unknown, mode?: 'verify' | 'preview'): string {
  if (typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest)) return ''
  const state = mode === 'verify' ? tr('Not executed') : mode === 'preview' ? tr('Test run') : ''
  return `<details class="proof">
    <summary class="build-ok">${icon('shield', 17)}<strong>${tr('Verified by Rattle')}</strong>${state ? `<span>${state}</span>` : ''}${icon('down', 14)}</summary>
    <div class="proof-info">
      <div class="proof-steps">${icon('check', 15)} theorem ${icon('right', 13)} ${icon('check', 15)} verdict</div>
      <p>${tr('Rattle checks program safety and declared contracts. Review the result separately.')}</p>
      <small>SHA-256 · ${tr('Executable')}</small>
      <code>${digest}</code>
    </div>
  </details>`
}

// Show what actually failed. A compiler error or timeout is not a counterexample.
export function proofError(message: string): string {
  const match = /^(?:Task not enabled\. )?rattle build: (theorem|verdict)\b/.exec(message)
  if (!match) return h(message)
  const goal = match[1] === 'theorem' && /error: `([A-Za-z_][A-Za-z_0-9]*)` has goals\b/.exec(message)
  const title = goal ? tr('Contract not proved') : tr('Verification failed')
  return `<div class="proof-failure">
    <strong>${icon('close', 16)}${title}</strong>
    <div>${goal ? `<code>${h(goal[1])}</code> · ` : ''}${match[1]} · ${tr('Not executed')}</div>
    <details><summary>${tr('Compiler details')}</summary><pre>${h(message)}</pre></details>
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

export function alternateExample(script: string): string | undefined {
  if (script === example) return broken
  if (script === broken) return example
}

export function exampleGuide(script: string): string {
  if (!alternateExample(script)) return ''
  const failing = script === broken
  const hint = failing
    ? tr('Both versions accept 0. This one also accepts 7, violating the contract.')
    : tr('The contract requires empty(n) to return true only for zero.')
  return `<div class="example-guide${failing ? ' changed' : ''}">
    <div>${hint}</div>
    ${button('toggleExample', failing ? 'refresh' : 'route', failing ? tr('Fix example') : tr('Try a bug'), '', 'quiet')}
  </div>`
}

export function codeEditor(tool?: { name: string; script: string }) {
  return `<form id="jobPlan" class="hex-panel code-check" data-job="${crypto.randomUUID()}">
    <div class="code-source">
      <label for="codeSource">${icon('terminal', 16)} ${h(tool?.name ?? 'main')}.rt</label>
      <textarea id="codeSource" name="script" rows="${tool ? 5 : 9}" spellcheck="false" autocapitalize="off" ${tool ? 'readonly' : 'required'}>\n${h(tool?.script ?? example)}</textarea>
      ${tool ? '' : `<div class="example-slot" aria-live="polite">${exampleGuide(example)}</div>`}
    </div>
    ${tool ? `<label>${tr('Try your own input')}<textarea name="input" rows="3" spellcheck="false"></textarea></label>` : ''}
    <div class="code-actions">
      ${button('verifyJob', 'shield', tr('Verify without running'), '', 'primary')}
      ${button('testJob', 'play', tr('Test run'))}
    </div>
    <div id="jobSummary" aria-live="polite"></div>
    <div class="hex-error" role="alert"></div>
    <div class="dry-run pre" hidden></div>
    ${tool ? toolCases() : button('scheduleCode', 'clock', tr('Schedule a task'), '', 'quiet')}
  </form>`
}
