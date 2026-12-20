// Optional deterministic component comparison. No model or production tenant.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { alternateExample } from '../web/hex/proof.js'

export async function comparePreflight(root, checkout) {
  const python = JSON.parse(execFileSync('python3', ['-I', 'tests/compare_preflight.py', checkout], { encoding: 'utf8' }))
  const initial = `#[total]
fn empty(n: usize) -> bool
    ensures { result ≡ eqb n 0 }
{ n == 0 }

fn run() {
    println!("{}", empty(0));
}`
  const edge = alternateExample(initial)
  assert.ok(edge && edge.includes('n == 7'))
  const programs = {
    initial,
    syntax: initial.replace('n == 0', 'n =='),
    inverted: initial.replace('n == 0', 'n != 0'),
    edge,
    repaired: alternateExample(edge),
  }
  assert.equal(programs.repaired, initial)
  const expected = {
    initial: [true, true, true], syntax: [], inverted: [false, false, false],
    edge: [true, true, false], repaired: [true, true, true],
  }
  let original
  for (const [label, script] of Object.entries(programs)) {
    assert.deepEqual(python[label], { preflight: label !== 'syntax', inputs: expected[label] }, label)
    const valid = label === 'initial' || label === 'repaired'
    if (valid) {
      const result = await root('verifyScript', { script })
      assert.match(result.proof, /^[a-f0-9]{64}$/)
      assert.equal(result.output, '')
      original ??= result.proof
      assert.equal(result.proof, original)
      assert.deepEqual(await root('previewScript', { script }), { proof: original, output: 'true' })
      const probe = script.replace('println!("{}", empty(0));', 'println!("{} {} {}", empty(0), empty(1), empty(7));')
      assert.equal(await root('testScript', { script: probe }), 'true false false')
    } else {
      const error = label === 'syntax'
        ? /rattle build: theorem[\s\S]*error:/
        : /rattle build: theorem[\s\S]*error: `empty` has goals/
      await assert.rejects(root('verifyScript', { script }), error)
      await assert.rejects(root('previewScript', { script }), error)
    }
    console.log('COMPARE', label, JSON.stringify({ rattleVerified: valid, python: python[label] }))
  }
  console.log('PASS  offline first run, syntax rejection, two false contracts and corrected program')
}
