import type { Message, Result } from '../types.js'
import { tr } from '../i18n.js'
import { readReasoning } from '../chat/reasoning.js'
import type { Api } from '../types.js'
interface ClientHooks {
  authenticated(): boolean
  onSessionEnd(): void
  onProgress(chat: unknown): void
  onRefusal(op: string, args: Record<string, unknown>, error: string): void
}

// Distinguish an explicit server refusal from an unreadable or lost reply.
export class Refusal extends Error {
  constructor(readonly reason: string) {
    super(tr(reason))
  }
}

export function client(hooks: ClientHooks): Api {
  return async function api<K extends string>(op: K, args: Record<string, unknown> = {}, question?: Message): Promise<Result<K>> {
    const res = await fetch('/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Ratchet': '1' },
      body: JSON.stringify({ op, ...args }),
    })
    const result = question && res.headers.get('content-type')?.includes('application/x-ndjson')
      ? await readReasoning(res, String(args.id), question, () => {
          hooks.onProgress(args.id)
        })
      : await res.json().catch(() => { throw Error(tr('Ratchet server unavailable')) })
    if (result?.error === 'AUTH' && hooks.authenticated()) {
      hooks.onSessionEnd()
      location.reload()
      throw Error(tr('Session expired'))
    }
    if (typeof result?.error === 'string' && result.error) {
      hooks.onRefusal(op, args, result.error)
      throw new Refusal(result.error)
    }
    // A proxy can return JSON even when the request never reached Ratchet.
    // Missing data and an explicit, successful null have different meanings.
    if (!res.ok || !result || result.error || !Object.hasOwn(result, 'data'))
      throw Error(tr('Ratchet server unavailable'))
    if (op === 'logout' || op === 'password') hooks.onSessionEnd()
    return result.data
  }
}
