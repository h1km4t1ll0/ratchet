// Exercise the real Ratchet handler with a deterministic llama.cpp stand-in.
import { createServer } from 'node:http'
import { once } from 'node:events'
import { testStreaming } from './muse/streaming.mjs'
import { testFileCounts } from './muse/file-counts.mjs'
import { testEdits } from './muse/edits.mjs'
import { testExports } from './muse/exports.mjs'
import { testProtocol } from './muse/protocol.mjs'
export { testReceiptUI } from './muse/receipt-ui.mjs'

export async function testMuse(root, drive) {
  const requests = []
  const replies = []
  const local = []
  const server = createServer(async (req, res) => {
    let body = ''
    req.setEncoding('utf8')
    for await (const chunk of req) body += chunk
    const request = JSON.parse(body)
    requests.push(request)
    if (!request.stream) {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      if (local.length) {
        const reply = local.shift()
        const message = typeof reply === 'function' ? reply() : reply
        res.end(JSON.stringify({ choices: [{ message, finish_reason: message.tool_calls ? 'tool_calls' : 'stop' }] }))
        return
      }
      const content = JSON.stringify({
        old: 'Signed-free character trigram counts',
        input: 'Unsigned trigram counts',
        test: 'Verify the ranking of pinned notes',
      })
      res.end(JSON.stringify({ choices: [{ message: { content }, finish_reason: 'stop' }] }))
      return
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    for (const event of replies.shift() || []) {
      res.write('data: ')
      res.write(JSON.stringify(event) + '\n\n')
    }
    res.end('data: [DONE]\n\n')
  })
  server.listen(Number(new URL(process.env.RATCHET_URL).port), '127.0.0.1')
  await once(server, 'listening')
  try {
    const chat = id => root('chat', { id, input: 'Read text.txt', stream: 'reasoning', effort: 'xhigh', access: 'read' })
    const trace = id => root('messages', { id })
    await testStreaming({ root, drive, replies, requests, chat, trace })
    const qwen = { provider: 'local', model: 'Qwen3.5-0.8B', token: '', tools: 'read,write', steps: '4' }
    const invoke = (name, args) => ({ tool_calls: [{ type: 'function', id: 'tool-1',
      function: { name, arguments: JSON.stringify(args) } }] })
    const change = (id, input, access = 'full') => root('chat', { id, input, access })
    const session = { root, drive, requests, local, chat, trace, qwen, invoke, change }
    await testEdits(session)
    await testExports(session)
    await testFileCounts(session)
    await testProtocol(session)
  } finally {
    server.close()
  }
}
