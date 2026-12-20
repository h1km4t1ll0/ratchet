// The offline turn has no upstream. Count attempts even on invalid requests.
// No payload, authorization header, model output or URL goes in the record.
import { listen } from './listener.mjs'
import { createServer } from 'node:http'

const server = createServer((req, res) => {
  console.log('BLOCKED', JSON.stringify({ post: req.method === 'POST' }))
  req.resume()
  res.writeHead(503, { 'Content-Type': 'application/json', Connection: 'close' })
  res.end('{"error":{"message":"Provider disabled for the offline repeat"}}')
})
listen(server)
