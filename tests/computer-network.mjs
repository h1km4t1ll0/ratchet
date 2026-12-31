// Exercise the Chromium launch rules without starting a browser or touching DNS.
import assert from 'node:assert/strict'
import { browserNetwork } from '../runtime/computer/browser-network.mjs'

const origin = 'https://fixture.invalid'
const pin = '1.1.1.1'
const offline = browserNetwork('', '')
assert.equal(offline.allowed(origin), false)
assert.ok(offline.args.includes('--host-resolver-rules=MAP * ~NOTFOUND'))
for (const [site, address] of [
  ['', pin], [origin, ''], [origin, '1.1.1.1, MAP * 1.1.1.1'],
  ['http://fixture.invalid', pin], [origin + '/', pin], [origin + ':4343', pin],
  [origin + ';*', pin], ['https://a@fixture.invalid', pin], ['https://*.invalid', pin],
]) assert.throws(() => browserNetwork(site, address))

const site = browserNetwork(origin, pin)
assert.equal(site.allowed(origin + '/article?item=2'), true)
for (const target of ['http://fixture.invalid/', 'http://localhost', origin + '.other.invalid/',
  'https://u@fixture.invalid/', origin + ':444/', 'blob:' + origin + '/item',
  'file:///path', 'data:text/html,test', 'https://127.0.0.1/', '%%%']) {
  assert.equal(site.allowed(target), false)
}
assert.ok(site.args.includes('--host-resolver-rules=MAP fixture.invalid 1.1.1.1, MAP * ~NOTFOUND'))
assert.ok(site.args.includes('--proxy-bypass-list=<-loopback>;https://fixture.invalid:443'))
assert.ok(site.args.includes('--proxy-server=http://127.0.0.1:9'))
assert.ok(!site.args.includes('--no-proxy-server'))
console.log('PASS  Paired HTTPS origin is the only direct route, with no implicit loopback bypass')
