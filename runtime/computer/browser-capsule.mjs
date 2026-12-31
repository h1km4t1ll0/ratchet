// The caller owns a fresh private tmpfs directory and the key. Run exclusively
// before launching Chromium or after closing it. No browser data is interpreted.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, opendirSync,
  readSync, realpathSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { deflateRawSync, inflateRawSync } from 'node:zlib'

const maxSealed = 16 * 1024 * 1024
const maxRaw = 32 * 1024 * 1024
const maxEntries = 2048
const directoryMarker = 0xffffffff
const version = Buffer.from('RCP1')
const unavailable = 'Browser profile unavailable.'
const transient = new Set([
  'SingletonLock', 'SingletonCookie', 'SingletonSocket', 'RunningChromeVersion',
  'DevToolsActivePort', 'LOCK', 'lockfile', 'Cache', 'Code Cache', 'GPUCache',
  'ShaderCache', 'GrShaderCache', 'DawnCache', 'DawnWebGPUCache', 'DawnGraphiteCache',
  'GraphiteDawnCache', 'CacheStorage', 'Media Cache', 'Crashpad', 'Crash Reports',
  'Sessions', 'Session Storage', 'Current Session', 'Current Tabs', 'Last Session', 'Last Tabs',
])

function check(condition) {
  if (!condition) throw new Error(unavailable)
}

function validate(directory, key, scope) {
  check(Buffer.isBuffer(key) && key.length === 32)
  check(typeof scope === 'string' && /^[a-f0-9]{64}$/.test(scope))
  check(resolve(directory) === directory && directory !== '/' && realpathSync(directory) === directory)
  const root = lstatSync(directory)
  check(root.isDirectory() && root.uid === process.getuid() && (root.mode & 0o077) === 0)
}

function pathFrom(bytes) {
  check(bytes.length > 0 && bytes.length <= 1024)
  const name = bytes.toString()
  check(Buffer.from(name).equals(bytes) && !/[\\\x00-\x1f\x7f]/.test(name))
  const parts = name.split('/')
  check(parts.length <= 32)
  for (const part of parts) {
    check(part && part !== '.' && part !== '..' && Buffer.byteLength(part) <= 255 && !transient.has(part))
  }
  return name
}

function visit(directory, consume) {
  const handle = opendirSync(directory, { encoding: 'buffer' })
  try {
    let entry
    while ((entry = handle.readSync())) consume(entry.name)
  } finally {
    handle.closeSync()
  }
}

function readRegular(path, info) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const file = fstatSync(fd)
    check(file.isFile() && file.nlink === 1 && file.dev === info.dev && file.ino === info.ino)
    check(file.size === info.size && file.ctimeMs === info.ctimeMs)
    const bytes = Buffer.alloc(file.size)
    let offset = 0
    while (offset < bytes.length) {
      const n = readSync(fd, bytes, offset, bytes.length - offset)
      check(n > 0)
      offset += n
    }
    check(fstatSync(fd).ctimeMs === file.ctimeMs)
    return bytes
  } finally {
    closeSync(fd)
  }
}

// A fixed version, then length-prefixed UTF-8 paths and opaque bytes. Parents
// precede children. The format has no links, permissions or ownership fields.
function archive(directory) {
  const pieces = [version]
  let length = version.length
  let count = 0
  function walk(parent) {
    visit(join(directory, parent), leaf => {
      check(++count <= maxEntries)
      if (transient.has(leaf.toString())) return
      const bytes = parent ? Buffer.concat([Buffer.from(parent + '/'), leaf]) : leaf
      const name = pathFrom(bytes)
      const path = join(directory, name)
      const info = lstatSync(path)
      check(info.isDirectory() || (info.isFile() && info.nlink === 1))
      const size = info.isDirectory() ? directoryMarker : info.size
      length += 6 + bytes.length + (info.isDirectory() ? 0 : size)
      check(length <= maxRaw)
      const header = Buffer.alloc(6)
      header.writeUInt16BE(bytes.length)
      header.writeUInt32BE(size, 2)
      pieces.push(header, bytes)
      if (info.isDirectory()) walk(name)
      else pieces.push(readRegular(path, info))
    })
  }
  walk('')
  return Buffer.concat(pieces, length)
}

function parse(raw) {
  check(raw.subarray(0, version.length).equals(version))
  const entries = new Map()
  let offset = version.length
  while (offset < raw.length) {
    check(entries.size < maxEntries && offset + 6 <= raw.length)
    const length = raw.readUInt16BE(offset)
    const size = raw.readUInt32BE(offset + 2)
    offset += 6
    const name = pathFrom(raw.subarray(offset, offset + length))
    const parent = dirname(name)
    check(!entries.has(name) && (parent === '.' || entries.get(parent) === null))
    offset += length
    const end = offset + (size === directoryMarker ? 0 : size)
    check(end <= raw.length)
    entries.set(name, size === directoryMarker ? null : raw.subarray(offset, end))
    offset = end
  }
  return entries
}

function restore(directory, entries) {
  visit(directory, () => check(false))
  const created = []
  try {
    for (const [name, data] of entries) {
      const path = join(directory, name)
      if (data === null) {
        mkdirSync(path, { mode: 0o700 })
        created.push(() => rmdirSync(path))
      } else {
        const fd = openSync(path, 'wx', 0o600)
        created.push(() => unlinkSync(path))
        try {
          writeFileSync(fd, data)
        } finally {
          closeSync(fd)
        }
      }
    }
  } catch (error) {
    for (const undo of created.reverse()) undo()
    throw error
  }
}

export async function sealProfile(directory, key, scope) {
  try {
    validate(directory, key, scope)
    const compressed = deflateRawSync(archive(directory), { maxOutputLength: maxSealed - 28 })
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', key, iv)
    cipher.setAAD(Buffer.from(scope))
    const body = cipher.update(compressed)
    const final = cipher.final()
    return Buffer.concat([iv, cipher.getAuthTag(), body, final])
  } catch {
    throw new Error(unavailable)
  }
}

export async function openProfile(directory, key, scope, sealed) {
  try {
    validate(directory, key, scope)
    check(Buffer.isBuffer(sealed) && sealed.length > 28 && sealed.length <= maxSealed)
    const decipher = createDecipheriv('aes-256-gcm', key, sealed.subarray(0, 12))
    decipher.setAAD(Buffer.from(scope))
    decipher.setAuthTag(sealed.subarray(12, 28))
    const compressed = Buffer.concat([decipher.update(sealed.subarray(28)), decipher.final()])
    const { buffer, engine } = inflateRawSync(compressed, { maxOutputLength: maxRaw, info: true })
    check(engine.bytesWritten === compressed.length)
    restore(directory, parse(buffer))
  } catch {
    throw new Error(unavailable)
  }
}
