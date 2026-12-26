import type { Message } from '../types.js'
import { icon } from '../art.js'
import { tr, locale } from '../i18n.js'

// Only this tab receives the provider's optional field. Match the timestamp of
// the stored question even when tool messages arrive between it and the answer.
interface Turn {
  time: number
  element?: WeakRef<HTMLElement>
  format?: Intl.NumberFormat
  duration: number
  since?: number | null
  live: boolean
  writing: boolean
  open: boolean
  toggled?: boolean
  readingAt?: number
  truncated?: boolean
  text: string
}
const turns = new Map<string, Turn>()
const key = (session: string, time: number) => session + ':' + time

export function reasoningSlot(session: string, time: number) {
  const turn = turns.get(key(session, time))
  return turn ? `<section class="thought" data-thought="${turn.time}"></section>` : ''
}

function update(turn: Turn) {
  const root = turn.element?.deref()
  if (!root?.isConnected) return
  const feed = root.closest('#feed')!
  const pin = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 72
  const body = root.querySelector<HTMLElement>('.thought-body')!
  const follow = !body.hidden && body.scrollHeight - body.scrollTop - body.clientHeight < 24
  root.classList.toggle('is-thinking', turn.live)
  root.classList.toggle('writing', turn.writing)
  const title = turn.live ? (turn.writing ? tr('Preparing the answer') : tr('Thinking')) : tr('Reasoning')
  const label = root.querySelector<HTMLElement>('.thought-label')!
  if (label.textContent !== title) label.textContent = title
  root.querySelector<HTMLElement>('.thought-toggle')!.ariaExpanded = String(turn.open)
  root.querySelector<HTMLElement>('.hex')!.dataset.pose = turn.live && !turn.writing ? 'dive' : 'found'
  const clock = root.querySelector<HTMLElement>('time')!
  const elapsed = turn.duration + (turn.since == null ? 0 : performance.now() - turn.since)
  // An all-at-once response carries no observable reasoning duration.
  clock.hidden = elapsed < 100
  const formatted = turn.format!.format(elapsed / 1000)
  if (clock.textContent !== formatted) clock.textContent = formatted
  const opening = turn.open && body.hidden
  if (!turn.open && !body.hidden) turn.readingAt = turn.toggled ? body.scrollTop : 0
  body.hidden = !turn.open
  // Plain text only. Never interpret provider output as markup or controls.
  const text = body.firstChild as Text
  if (text.length < turn.text.length) text.appendData(turn.text.slice(text.length))
  if (opening) body.scrollTop = turn.readingAt ?? 0
  else if (follow && turn.open && turn.live) body.scrollTop = body.scrollHeight
  if (pin && turn.live && !root.matches(':focus-within')) feed.scrollTop = feed.scrollHeight
}

export function mountReasoning(feed: HTMLElement, session: string) {
  for (const root of feed.querySelectorAll<HTMLElement>('.thought')) {
    const turn = turns.get(key(session, Number(root.dataset.thought)))
    if (!turn || turn.element?.deref() === root) continue
    turn.element = new WeakRef(root)
    turn.format = new Intl.NumberFormat(locale, {
      style: 'unit',
      unit: 'second',
      unitDisplay: 'short',
      maximumFractionDigits: 1,
    })
    root.innerHTML = `<button type="button" class="thought-toggle" aria-controls="reason-${turn.time}">
      <span class="hex" aria-hidden="true"></span>
      <span class="thought-label" role="status"></span>
      <span class="thought-pulse" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>
      <time></time>${icon('down', 16)}</button>
      <div class="thought-body" id="reason-${turn.time}" tabindex="0" role="region" aria-label="${tr('Reasoning')}" dir="auto"></div>`
    root.querySelector<HTMLElement>('.thought-body')!.append(document.createTextNode(''))
    root.querySelector<HTMLElement>('button')!.onclick = () => {
      turn.toggled = true
      turn.open = !turn.open
      update(turn)
    }
    update(turn)
  }
}

function pause(turn: Turn) {
  if (turn.since != null) turn.duration += performance.now() - turn.since
  turn.since = null
  turn.writing = true
}

// Newline-delimited JSON on the existing authenticated chat response.
// A UTF-8 character or an event may span several network packets.
export async function readReasoning(res: Response, session: string, question: Message, redraw: () => void) {
  if (!res.body) throw Error(tr('Ratchet server unavailable'))
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = '',
    turn: Turn | undefined,
    timer: number | undefined,
    result: { data?: unknown; error?: string } | undefined
  try {
    while (true) {
      const { done, value } = await reader.read()
      buffer += decoder.decode(value, { stream: !done })
      const lines = buffer.split('\n')
      buffer = lines.pop()!
      for (const line of lines) {
        if (!line.trim()) continue
        const part = JSON.parse(line)
        if ('data' in part || 'error' in part) result = part
        else if (part.reasoningDone && turn) {
          pause(turn)
          update(turn)
        } else if (typeof part.reasoning === 'string' && part.reasoning && Number.isSafeInteger(part.turn)) {
          if (!turn) {
            if (!part.reasoning.trim()) continue
            question.time = part.turn
            turn = { time: part.turn, text: '', live: true, writing: false, open: true, duration: 0 }
            turns.set(key(session, part.turn), turn)
            if (turns.size > 32) turns.delete(turns.keys().next().value!)
            timer = setInterval(() => update(turn!), 250)
            redraw()
          }
          if (turn.writing) turn.text += '\n\n'
          turn.writing = false
          turn.since ??= performance.now()
          if (!turn.truncated) {
            turn.text += part.reasoning
            if (turn.text.length > 131072) {
              turn.text = turn.text.slice(0, 131072) + '…'
              turn.truncated = true
            }
          }
          update(turn)
        }
      }
      if (done) break
    }
    if (!result || buffer.trim()) throw Error(tr('Ratchet server unavailable'))
    return result
  } finally {
    clearInterval(timer)
    reader.releaseLock()
    if (turn) {
      pause(turn)
      turn.live = turn.writing = false
      // Collapse the automatic preview, never a trace the reader reopened.
      if (!turn.toggled && !turn.element?.deref()?.querySelector('.thought-body:focus')) turn.open = false
      update(turn)
    }
  }
}
