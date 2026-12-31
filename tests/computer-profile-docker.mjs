// Standalone offline acceptance. Use a prepared linux/amd64 computer bundle
// and a locally cached ubuntu:24.04 image. Never mount a writable host path.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { freshFixture } from './computer-profile.mjs'

assert.ok(process.argv.length === 3, 'Usage: node tests/computer-profile-docker.mjs PATH_TO_PREPARED_COMPUTER_BUNDLE')
const bundle = resolve(process.argv[2])
assert.ok(readFileSync(bundle + '/installed').equals(readFileSync('runtime/computer/package-lock.json')),
  'The prepared computer bundle does not match the lockfile')
assert.ok(existsSync(bundle + '/node_modules/node-linux-x64/bin/node'), 'Missing bundled Linux Node binary')

function bind(source, target) {
  return ['--mount', 'type=bind,src=' + source + ',dst=/opt/hex/' + target + ',readonly']
}

const sources = [
  'tests/computer-profile-container.mjs', 'tests/computer-profile.mjs',
  'runtime/computer/browser-profile.mjs', 'runtime/computer/browser-capsule.mjs',
]
const mounts = [
  ...bind(bundle + '/node_modules', 'node_modules'),
  ...sources.flatMap(path => bind(resolve(path), path)),
]
if (existsSync(bundle + '/lib')) mounts.push(...bind(bundle + '/lib', 'lib'))

function round(action, bootstrap) {
  const name = 'ratchet-profile-' + randomUUID()
  const child = spawnSync('docker', [
    'run', '--name', name, '--pull=never', '--log-driver=none', '--ulimit=core=0', '--rm', '-i', '--init',
    '--platform', 'linux/amd64', '--user', '1000:1000', '--network', 'none',
    '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges',
    '--pids-limit', '128', '--memory', '1250m', '--tmpfs', '/tmp:rw,exec,nosuid,size=700m',
    '-e', 'HOME=/tmp', '-e', 'AWS_EXECUTION_ENV=AWS_Lambda_nodejs22.x',
    '-e', 'LD_LIBRARY_PATH=/opt/hex/lib', ...mounts, '-w', '/opt/hex',
    'ubuntu:24.04', '/opt/hex/node_modules/node-linux-x64/bin/node', 'tests/computer-profile-container.mjs', action,
  ], {
    input: JSON.stringify(bootstrap), encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'],
    timeout: 90000, killSignal: 'SIGKILL', maxBuffer: 4 * Math.ceil(16 * 1024 * 1024 / 3) + 32,
  })
  if (child.error || child.signal) {
    spawnSync('docker', ['rm', '-f', name], { timeout: 8000, stdio: 'ignore' })
    throw Error('Could not complete the isolated browser round: ' + action)
  }
  // Never include captured bytes, the key or a parser exception in test output.
  if (child.status !== 0) throw Error('Isolated browser round failed: ' + action + ' (exit ' + child.status + ')')
  try {
    const { sealed } = JSON.parse(child.stdout)
    assert.ok(child.stdout === JSON.stringify({ sealed }))
    if (action === 'sign-in' || action === 'sign-out') {
      const bytes = Buffer.from(sealed, 'base64')
      assert.ok(bytes.length > 28 && bytes.length <= 16 * 1024 * 1024 && bytes.toString('base64') === sealed)
    } else assert.ok(sealed === '')
    return sealed
  } catch {
    throw Error('Invalid isolated browser reply: ' + action)
  }
}

const profile = freshFixture()
profile.sealed = round('sign-in', profile)
round('denials', profile)
profile.sealed = round('sign-out', profile)
round('signed-out', profile)

// Discard a signed-in capsule, then reuse the same identity without it.
// The host vault's actual offline deletion is covered by test_browser_vault.py.
profile.sealed = round('sign-in', profile)
round('signed-in', profile)
profile.sealed = ''
round('signed-out', profile)
console.log('PASS  Isolated containers preserve sign-in and logout, deny mismatches and start clean without the profile')
