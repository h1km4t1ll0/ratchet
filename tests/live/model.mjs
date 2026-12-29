// Pass the agent's complete messages, tool schema and stream through to the
// local llama-server. Share sampling controls without adapting either answer.
import { listen } from './listener.mjs'
import { observeUsage } from './usage.mjs'
import { createServer, request } from 'node:http'

const model = 'Qwen3.5-0.8B'
const port = Number(process.env.BENCH_MODEL_PORT || 19875)
const base = 'http://127.0.0.1:' + port
let calls = 0
const server = createServer(async (req, res) => {
  let meter
  const fail = status => {
    meter?.finish()
    if (res.headersSent) return res.destroy()
    if (!res.headersSent) res.writeHead(status, { 'Content-Type': 'application/json' })
    res.end('{}')
  }
  try {
    let payload
    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
      let body = ''
      req.setEncoding('utf8')
      for await (const chunk of req) {
        body += chunk
        if (body.length > 2000000) return fail(413)
      }
      const input = JSON.parse(body)
      if (input.model !== model || !Array.isArray(input.messages)) return fail(400)
      // The matched driver starts a fresh relay per task. Count forwarded
      // calls, including errors and concurrent requests, before the next await.
      if (process.env.BENCH_MATCHED === '1' && calls >= 6) return fail(429)
      calls++
      delete input.max_completion_tokens
      payload = JSON.stringify({ ...input, max_tokens: 512, temperature: 0, seed: 42 })
      console.log('MODEL', JSON.stringify({ bytes: Buffer.byteLength(payload), tools: Array.isArray(input.tools) ? input.tools.length : 0 }))
      if (process.env.BENCH_USAGE === '1') meter = observeUsage(calls)
    } else if (req.method === 'GET' && req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ object: 'list', data: [{ id: model, object: 'model', context_length: 65536 }] }))
      return
    } else if (req.method !== 'GET' || req.url !== '/props') return fail(404)
    const upstream = request(base + req.url, {
      method: req.method, headers: { 'Content-Type': 'application/json' },
    }, reply => {
      meter?.observe(reply)
      reply.on('error', () => fail(502))
      res.writeHead(reply.statusCode, { 'Content-Type': reply.headers['content-type'] || 'application/json' })
      reply.pipe(res)
    })
    upstream.on('error', () => fail(502))
    res.on('close', () => {
      meter?.finish()
      upstream.destroy()
    })
    upstream.end(payload)
  } catch {
    fail(400)
  }
})
listen(server)
