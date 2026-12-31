import { isIPv4 } from 'node:net'

// The foreground adapter validates every DNS answer and supplies one pin.
// Validate the shape again before interpolating values into Chromium rules.
export function browserNetwork(origin, pin) {
  if (!origin && !pin) {
    return { allowed: () => false, args: ['--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND'] }
  }
  const host = new URL(origin).hostname
  if (!isIPv4(pin) || !/^[a-z0-9.-]+$/.test(host) || origin !== 'https://' + host)
    throw Error('Invalid browser pairing')
  function allowed(url) {
    try {
      const u = new URL(url)
      return u.origin === origin && u.protocol === 'https:' && !u.username && !u.password
    } catch {
      return false
    }
  }
  // Chromium can follow a redirect without a second Playwright route callback.
  // Allow direct connections only to the pinned site. All other destinations,
  // including IP literals and loopback, hit a closed port inside the container.
  const args = [
    '--host-resolver-rules=MAP ' + host + ' ' + pin + ', MAP * ~NOTFOUND',
    '--proxy-server=http://127.0.0.1:9',
    '--proxy-bypass-list=<-loopback>;' + origin + ':443',
  ]
  return { allowed, args }
}
