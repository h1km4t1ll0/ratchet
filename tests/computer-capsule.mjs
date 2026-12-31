// Synthetic, throwaway directory trees. No browser process, profile or host key needed.
import assert from 'node:assert/strict'
import { createCipheriv, randomBytes } from 'node:crypto'
import { chmodSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync,
  statSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { deflateRawSync } from 'node:zlib'
import { sealProfile, openProfile } from '../runtime/computer/browser-capsule.mjs'

const key = randomBytes(32)
const scope = 'ab'.repeat(32)
const MiB = 1024 * 1024
const root = resolve('build')
mkdirSync(root, { recursive: true })
const fixture = mkdtempSync(join(root, 'test-capsule-'))
const fresh = () => mkdtempSync(join(fixture, 'profile-'))
const failure = { message: 'Browser profile unavailable.' }
const content = Buffer.from([255, 0, 1, 200, 3, 10, 4])

// Construct authenticated but malformed payloads to exercise the parser after GCM.
function entry(name, value = content) {
  const path = Buffer.from(name)
  const header = Buffer.alloc(6)
  header.writeUInt16BE(path.length)
  header.writeUInt32BE(value === null ? 0xffffffff : value.length, 2)
  return Buffer.concat([header, path, value ?? Buffer.alloc(0)])
}
function encrypt(compressed) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(Buffer.from(scope))
  const encrypted = cipher.update(compressed)
  const end = cipher.final()
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted, end])
}

function capsule(...parts) {
  return encrypt(deflateRawSync(Buffer.concat([Buffer.from('RCP1'), ...parts])))
}

function oversized() {
  // A valid record one byte over the inflated budget. Its wire size is tiny.
  const raw = Buffer.alloc(32 * MiB + 1)
  raw.write('RCP1')
  raw.writeUInt16BE(1, 4)
  raw.writeUInt32BE(raw.length - 11, 6)
  raw.write('x', 10)
  return encrypt(deflateRawSync(raw, { level: 1 }))
}

try {
  const source = fresh()
  const profile = join(source, 'Default')
  mkdirSync(profile)
  mkdirSync(join(profile, 'Empty folder'))
  writeFileSync(join(profile, 'opaque-ß'), content)
  writeFileSync(join(source, 'Local State'), 'PRIVATE_VALUE')
  writeFileSync(join(profile, 'empty'), '')
  for (const name of ['SingletonCookie', 'SingletonSocket', 'SingletonLock', 'RunningChromeVersion']) {
    symlinkSync('missing', join(source, name))
  }
  for (const name of ['Sessions', 'Session Storage', 'Cache', 'Code Cache', 'GPUCache']) {
    mkdirSync(join(profile, name))
    writeFileSync(join(profile, name, 'record'), 'PRIVATE_VALUE')
  }
  for (const name of ['LOCK', 'Last Session', 'Current Tabs']) writeFileSync(join(profile, name), 'x')

  const sealed = await sealProfile(source, key, scope)
  assert.ok(Buffer.isBuffer(sealed) && sealed.length > 28 && sealed.length <= 16 * MiB)
  assert.ok(!sealed.includes('PRIVATE_VALUE'))
  assert.notDeepEqual(sealed.subarray(0, 12), (await sealProfile(source, key, scope)).subarray(0, 12))
  const output = fresh()
  await openProfile(output, key, scope, sealed)
  assert.deepEqual(readdirSync(output).sort(), ['Default', 'Local State'])
  const restored = join(output, 'Default')
  assert.deepEqual(readdirSync(restored).sort(), ['Empty folder', 'empty', 'opaque-ß'])
  assert.deepEqual(readFileSync(join(restored, 'opaque-ß')), content)
  assert.equal(readFileSync(join(output, 'Local State'), 'utf8'), 'PRIVATE_VALUE')
  assert.equal(statSync(restored).mode & 0o777, 0o700)
  assert.equal(statSync(join(restored, 'empty')).mode & 0o777, 0o600)
  await assert.rejects(openProfile(output, key, scope, sealed), failure)

  const empty = fresh()
  for (const [k, id] of [[key, 'ab'.repeat(31)], [key, scope.toUpperCase()], [key, scope + '\n'],
    [key, null], [Buffer.alloc(31), scope], ['x'.repeat(32), scope]]) {
    await assert.rejects(sealProfile(source, k, id), failure)
    await assert.rejects(openProfile(empty, k, id, sealed), failure)
  }
  await assert.rejects(openProfile(empty, randomBytes(32), scope, sealed), failure)
  await assert.rejects(openProfile(empty, key, 'ba'.repeat(32), sealed), failure)
  for (const offset of [0, 12, 28, sealed.length - 1]) {
    const changed = Buffer.from(sealed)
    changed[offset] ^= 1
    await assert.rejects(openProfile(empty, key, scope, changed), failure)
  }

  const outside = join(fixture, 'outside')
  for (const path of ['../outside', '/root', 'dir/../../outside', '..', '.', '', 'a/b',
    'a//b', './x', 'a\\b', 'invalid\x00', 'Sessions', 'SingletonLock', 'x'.repeat(256), Buffer.of(255)]) {
    await assert.rejects(openProfile(empty, key, scope, capsule(entry('valid'), entry(path))), failure)
  }
  for (const bad of [null, sealed.toString('base64'), sealed.subarray(0, 28), sealed.subarray(1),
    Buffer.alloc(16 * MiB + 1), capsule(entry('duplicate'), entry('duplicate')),
    capsule(entry('file'), entry('file/child')), capsule(entry('dir', null), entry('dir')),
    capsule(entry('short').subarray(0, -1)), capsule(entry('x'), Buffer.of(0)),
    capsule(...Array.from({ length: 2049 }, (_, i) => entry(String(i))))]) {
    await assert.rejects(openProfile(empty, key, scope, bad), failure)
  }
  await assert.rejects(openProfile(empty, key, scope, oversized()), failure)
  const trailing = Buffer.concat([deflateRawSync(Buffer.from('RCP1')), Buffer.of(1)])
  await assert.rejects(openProfile(empty, key, scope, encrypt(trailing)), failure)
  assert.deepEqual(readdirSync(empty), [])
  assert.throws(() => statSync(outside), { code: 'ENOENT' })

  const alias = join(fixture, 'alias')
  symlinkSync(empty, alias)
  await assert.rejects(openProfile(alias, key, scope, sealed), failure)
  await assert.rejects(sealProfile(alias, key, scope), failure)
  mkdirSync(join(empty, 'child'), { mode: 0o700 })
  await assert.rejects(openProfile(join(alias, 'child'), key, scope, sealed), failure)
  await assert.rejects(sealProfile(join(alias, 'child'), key, scope), failure)
  rmSync(join(empty, 'child'), { recursive: true })
  chmodSync(empty, 0o755)
  await assert.rejects(openProfile(empty, key, scope, sealed), failure)
  symlinkSync('missing', join(profile, 'PRIVATE_NAME'))
  await assert.rejects(sealProfile(source, key, scope), failure)
  const links = fresh()
  linkSync(join(source, 'Local State'), join(links, 'hardlink'))
  await assert.rejects(sealProfile(links, key, scope), failure)
  const large = fresh()
  writeFileSync(join(large, 'large'), '')
  truncateSync(join(large, 'large'), 32 * MiB + 1)
  await assert.rejects(sealProfile(large, key, scope), failure)
  console.log('PASS  Dedicated browser profile is authenticated, bounded and restored privately without tabs')
} finally {
  rmSync(fixture, { recursive: true, force: true })
}
