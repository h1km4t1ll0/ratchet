// bind(2) makes the socket path visible before listen(2) can accept a
// connection. Signal readiness only from the actual listening callback.
// The process ID separates the online and offline phases sharing a directory.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

export function listen(server) {
  const root = process.env.BENCH_SOCKET
  server.listen(join(root, 'llm.sock'), () => {
    writeFileSync(join(root, `llm.${process.pid}.ready`), '', { flag: 'wx', mode: 0o600 })
  })
}
