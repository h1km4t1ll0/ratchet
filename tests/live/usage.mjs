// The benchmark observes the provider's report without changing either
// harness's request or the bytes it receives. No estimates from payload size.
const count = n => Number.isInteger(n) && n >= 0 && n <= 0xffffffff

function total(usage) {
  if (!usage || !count(usage.total_tokens)) return null
  const { prompt_tokens: input, completion_tokens: output, total_tokens: tokens } = usage
  if (input === undefined && output === undefined) return tokens
  return count(input) && count(output) && tokens === input + output ? tokens : null
}

function streamTotal(text) {
  let tokens = null
  let done = false
  for (const event of text.replaceAll(/\r\n?/g, '\n').split('\n\n')) {
    const data = event.split('\n').filter(line => line.startsWith('data:'))
    if (!data.length) continue
    if (done) return null
    const payload = data.map(line => line.slice(5).trimStart()).join('\n')
    if (payload.trim() === '[DONE]') {
      done = true
      continue
    }
    const chunk = JSON.parse(payload)
    if (!chunk || typeof chunk !== 'object' || Array.isArray(chunk) || chunk.error) return null
    if (tokens != null) return null
    if (chunk.usage != null) {
      tokens = total(chunk.usage)
      if (tokens == null) return null
    }
  }
  return done ? tokens : null
}

function reported(text, type) {
  if (type === 'text/event-stream') return streamTotal(text)
  if (type !== 'application/json') return null
  const json = JSON.parse(text)
  return json.error ? null : total(json.usage)
}

// One record per accepted POST, even on a lost connection or an unreadable
// response. Bound the observer independently of the unmodified HTTP stream.
export function observeUsage(call) {
  let finished = false
  function finish(tokens = null) {
    if (finished) return
    finished = true
    console.error('USAGE', JSON.stringify({ call, reported_tokens: tokens }))
  }

  function observe(reply) {
    if (reply.statusCode !== 200) return finish()
    const type = (reply.headers['content-type'] || '').split(';')[0].trim().toLowerCase()
    const decoder = new TextDecoder('utf-8', { fatal: true })
    let text = '', size = 0
    reply.on('data', chunk => {
      if (finished) return
      size += chunk.length
      if (size > 2 * 1024 * 1024) return finish()
      try {
        text += decoder.decode(chunk, { stream: true })
      } catch {
        finish()
      }
    })
    reply.once('end', () => {
      if (finished) return
      try {
        finish(reply.complete ? reported(text + decoder.decode(), type) : null)
      } catch {
        finish()
      }
    })
    reply.once('close', () => finish())
  }
  return { observe, finish }
}
