import { tr } from './i18n.js'
import { button, h } from './controls.js'
import { icon } from './art.js'

// Legacy drafts may include an SDK trace without a verified executable.
export function proofBadge(digest: unknown): string {
  if (typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest)) return ''
  return `<details class="proof">
    <summary class="build-ok">${icon('shield', 17)}<strong>${tr('Verified by Rattle')}</strong>${icon('down', 14)}</summary>
    <div class="proof-info">
      <div class="proof-steps">${icon('check', 15)} theorem ${icon('right', 13)} ${icon('check', 15)} verdict</div>
      <p>${tr('Rattle checks program safety and declared contracts. Review the result separately.')}</p>
      <small>SHA-256 · ${tr('Executable')}</small>
      <code>${digest}</code>
    </div>
  </details>`
}

// This example states a checkable postcondition without requiring workspace access.
const example = `#[total]
fn empty(n: usize) -> bool
    ensures { result ≡ eqb n 0 }
{ n == 0 }

fn run() {
    println!("{}", empty(0));
}`

export function codeEditor() {
  return `<form id="jobPlan" class="hex-panel code-check" data-job="${crypto.randomUUID()}">
    <p>${tr('Rattle checks program safety and declared contracts. Review the result separately.')}</p>
    <div class="code-source">
      <label for="codeSource">${icon('terminal', 16)} main.rt</label>
      <textarea id="codeSource" name="script" rows="9" spellcheck="false" autocapitalize="off" required>${h(example)}</textarea>
    </div>
    <div class="code-actions">
      ${button('verifyJob', 'shield', tr('Verify without running'), '', 'primary')}
      ${button('testJob', 'play', tr('Test run'))}
    </div>
    <div id="jobSummary" aria-live="polite"></div>
    <div class="hex-error" role="alert"></div>
    <div class="dry-run pre" hidden></div>
    ${button('scheduleCode', 'clock', tr('Schedule a task'), '', 'quiet')}
  </form>`
}
