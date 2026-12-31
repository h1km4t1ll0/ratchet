// A profile always belongs to this process. No caller-supplied paths or host
// browser mounts. In production the temporary directory is on Docker tmpfs.
import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openProfile, sealProfile } from './browser-capsule.mjs'

const limit = 16 * 1024 * 1024
const invalid = 'Could not open or save this dedicated browser profile.'

function decode(text, max) {
  if (typeof text !== 'string' || text.length > 4 * Math.ceil(max / 3)) throw Error(invalid)
  const value = Buffer.from(text, 'base64')
  if (value.length > max || value.toString('base64') !== text) throw Error(invalid)
  return value
}

export async function startProfile(engine, options, origin, bootstrap) {
  let directory, key, context
  let closed = false
  async function cleanup() {
    key?.fill(0)
    if (directory) await rm(directory, { recursive: true, force: true })
  }
  try {
    if (!/^https:\/\/(?:[a-z0-9-]+\.)+[a-z]{2,63}$/.test(origin) || new URL(origin).origin !== origin ||
        !bootstrap || bootstrap.profile !== 'start' || Object.keys(bootstrap).length !== 4 ||
        typeof bootstrap.scope !== 'string' || !/^[a-f0-9]{64}$/.test(bootstrap.scope)) throw Error(invalid)
    key = decode(bootstrap.key, 32)
    if (key.length !== 32) throw Error(invalid)
    const sealed = decode(bootstrap.sealed, limit)
    const scope = createHash('sha256').update('ratchet-profile-v1\0' + origin + '\0' + bootstrap.scope).digest('hex')
    directory = await mkdtemp(join(tmpdir(), 'ratchet-profile-'))
    if (sealed.length) await openProfile(directory, key, scope, sealed)
    context = await engine.launchPersistentContext(directory, {
      ...options, serviceWorkers: 'block', permissions: [], acceptDownloads: false,
    })
    context.on('close', () => { closed = true })
    // Discard the default blank tab. The guarded page is created by the caller.
    if (context.pages().some(page => page.url() !== 'about:blank')) throw Error(invalid)
    return {
      context,
      async close(save = false) {
        try {
          if (closed) throw Error(invalid)
          closed = true
          await context.close()
          if (save) return (await sealProfile(directory, key, scope)).toString('base64')
        } catch {
          throw Error(invalid)
        } finally {
          await cleanup()
        }
      },
    }
  } catch {
    await context?.close().catch(() => {})
    await cleanup()
    throw Error(invalid)
  }
}
