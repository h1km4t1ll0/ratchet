import type { Message, Result } from '../types.js'
import { tr } from '../i18n.js'
import { readReasoning } from '../chat/reasoning.js'
import type { Api } from '../types.js'
interface ClientHooks {
  authenticated(): boolean
  onProgress(chat: unknown): void
  onRefusal(op: string, args: Record<string, unknown>, error: string): void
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
      : await res.json().catch(() => ({ error: tr('Ratchet server unavailable') }))
    if (result.error === 'AUTH' && hooks.authenticated()) {
      location.reload()
      throw Error(tr('Session expired'))
    }
    if (result.error) {
      hooks.onRefusal(op, args, result.error)
      throw Error(tr(result.error))
    }
    return result.data
  }
}
