// Run locally with Node. --live also starts disposable Docker Chromium and
// exercises fixed references, public search and Drom with synthetic topics.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'

const send = (base, body, headers = {}) => fetch(base + '/search', {
  method: 'POST', headers: { 'Content-Type': 'application/json', ...headers },
  body: JSON.stringify(body), signal: AbortSignal.timeout(body?.mode ? 41000 : 21000),
})

async function offline() {
  const { service, topic, articles, stories } = await import('../runtime/computer/discovery.mjs')
  for (const value of ['террариумы', 'astrophotography', 'C++', '盆栽', 'skate 3', 'rock ’n’ roll'])
    assert.equal(topic({ query: value }), value)
  for (const value of [null, {}, 5, [], ' x', 'https://localhost', 'aaa&host=local', 'x@y', 'too\nlong',
    'in\u200Bvisible', 'only\u202E', 'a'.repeat(101), '123456789'])
    assert.equal(topic({ query: value }), null)

  assert.equal(topic({ query: 'машину до 2,5 млн ₽', mode: 'scout' }), 'машину до 2,5 млн ₽')
  assert.equal(topic({ query: 'solar eclipse', mode: 'instant' }), 'solar eclipse')
  assert.equal(topic({ query: 'solar eclipse', mode: 'instant', chat: 'other' }), null)
  const item = { title: 'Topic', id: 'Story_9-4', date: new Date(50000).toUTCString(),
    link: 'https://news.google.com/rss/articles/Story_9-4', publisher: 'Original' }
  const fresh = stories([item, { ...item, link: item.link + '?oc=5' }], 51)
  assert.equal(fresh.length, 2)
  assert.deepEqual(fresh[0], fresh[1])
  assert.equal(fresh[1].url, item.link)
  assert.equal(fresh[1].site, 'news.google.com')
  assert.equal(fresh[1].excerpt, 'Original')
  assert.deepEqual(stories([item], 49), [])
  for (const patch of [{ title: 'te\u202ext' }, { title: '' }, { link: item.link + '?extra=true' },
    { date: 'invalid' }, { id: 'Story_9-4#x' }, { id: 'Story_9-4\n' }, { link: item.link.replace('.com/', '.com.bad/') }])
    assert.deepEqual(stories([{ ...item, ...patch }], 51), [])

  const wiki = { title: 'Article', id: '15', extract: '😀'.repeat(500) }
  for (const patch of [{ title: 'Астрономия (значения)' }, { title: 'Mercury (disambiguation)' },
    { title: 'Mercury', disambiguation: true }])
    assert.deepEqual(articles('ru.wikipedia.org', [{ ...wiki, ...patch }]), [])
  assert.equal(articles('ru.wikipedia.org', [{ ...wiki, title: 'Кульминация (астрономия)' }]).length, 1)
  assert.deepEqual(stories([item], 50 + 7 * 86400), [])
  const second = Date.parse('2027-01-19T13:00:00Z') / 1000
  const dated = { ...item, date: new Date(second * 1000).toUTCString() }
  assert.equal(stories([dated], second, true).length, 1)
  assert.deepEqual(stories([dated], second - 1, true), [])
  assert.deepEqual(stories([dated], second + 7 * 86400, true), [])
  assert.deepEqual(stories([{ ...dated, title: 'Viewing advice for August 2026' }], second, true), [])
  assert.deepEqual(stories([{ ...dated, date: 'January 18, 2027' }], second, true), [])
  assert.equal(stories([{ ...dated, date: 'Sun, 17 Jan 2027 12:00:00 GMT' }], second, true).length, 1)
  const [article] = articles('en.wikipedia.org', [wiki])
  assert.equal(article.url, 'https://en.wikipedia.org/?curid=15')
  assert.equal([...article.excerpt].length, 320)
  for (const site of ['wiki.example', 'news.google.com', 'ru.wikipedia.org.evil', 'en.wikipedia.org:90'])
    assert.deepEqual(articles(site, [wiki]), [])
  for (const id of ['-2', '0005', '12e5', '5&other=1', '123\n'])
    assert.deepEqual(articles('ru.wikipedia.org', [{ ...wiki, id }]), [])

  let complete
  const started = []
  const server = service(async query => {
    started.push(query)
    if (query === 'unavailable') throw Error('private')
    if (query === 'slow') await new Promise(resolve => { complete = resolve })
    return [article]
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    const base = 'http://127.0.0.1:' + server.address().port
    const arg = { query: 'tulips' }
    assert.equal((await fetch(base + '/health')).status, 200)
    assert.equal((await fetch(base + '/search?query=tulips')).status, 404)
    for (const body of [null, [], { ...arg, id: 'owner' }, { ...arg, url: 'https://localhost' },
      { ...arg, mode: 'scout' }, { ...arg, mode: 'instant' }, { ...arg, mode: 'manual' },
      { ...arg, mode: 'scout', url: 'https://localhost' },
      { query: 'tulips'.repeat(500) }]) assert.equal((await send(base, body)).status, 400)
    for (const header of [{ Cookie: 'sample=123' }, { Origin: 'https://localhost' }, { Authorization: 'test' }])
      assert.equal((await send(base, arg, header)).status, 400)
    assert.deepEqual(started, [])
    const pending = send(base, { query: 'slow' })
    for (let i = 0; i < 50 && !complete; i++) await wait(10)
    assert.equal(typeof complete, 'function')
    assert.equal((await send(base, arg)).status, 503)
    complete()
    assert.equal((await pending).status, 200)
    const error = await send(base, { query: 'unavailable' })
    assert.equal(error.status, 503)
    assert.deepEqual(await error.json(), {})
    assert.deepEqual(await (await send(base, arg)).json(), { hits: [article] })
    assert.deepEqual(started, ['slow', 'unavailable', 'tulips'])
  } finally { complete?.(); server.close() }
  const calls = []
  const alerts = service(() => assert.fail('Unexpected reference request'), async (query, signal, instant) => {
    signal.throwIfAborted()
    calls.push({ query, instant })
    return { route: 'web', hits: [] }
  })
  await new Promise(resolve => alerts.listen(0, '127.0.0.1', resolve))
  try {
    const base = 'http://127.0.0.1:' + alerts.address().port
    for (const mode of ['instant', 'scout']) {
      const response = await send(base, { mode, query: 'solar eclipse' })
      assert.deepEqual(await response.json(), { route: 'web', hits: [] })
    }
    assert.deepEqual(calls, [{ query: 'solar eclipse', instant: true }, { query: 'solar eclipse', instant: false }])
  } finally { alerts.close() }
  console.log('PASS  Radar browser limits, link validation, failure and single-flight handling')
}

async function live() {
  const base = 'http://127.0.0.1:8093'
  for (let i = 0; i < 80; i++) {
    if ((await fetch(base + '/health').catch(() => undefined))?.ok) break
    await wait(250)
  }
  for (const [query, lang] of [['woodworking', 'en'], ['астрономия', 'ru']]) {
    const response = await send(base, { query })
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    const { hits } = await response.json()
    assert.ok(hits.length > 0 && hits.length <= 12)
    assert.equal(new Set(hits.map(item => item.url)).size, hits.length)
    for (const row of hits) {
      assert.deepEqual(Object.keys(row).sort(), ['created_at_i', 'excerpt', 'site', 'title', 'url'])
      assert.equal(new URL(row.url).hostname, row.site)
      assert.ok(row.title && [...row.title].length <= 280 && [...row.excerpt].length <= 320)
      assert.ok(row.url.length <= 1024)
      if (row.site === 'news.google.com') {
        assert.match(row.url, /^https:\/\/news\.google\.com\/rss\/articles\/[\w-]+$/)
        assert.ok(row.created_at_i > 0 && row.created_at_i <= Date.now() / 1000)
      } else {
        assert.equal(row.site, lang + '.wikipedia.org')
        assert.match(row.url, /^https:\/\/(en|ru)\.wikipedia\.org\/\?curid=[1-9]\d*$/)
        assert.equal(row.created_at_i, 0)
      }
    }
    assert.ok(hits.some(row => row.site === lang + '.wikipedia.org' && row.excerpt.length > 50))
    assert.ok(hits.some(row => row.site === 'news.google.com'))
    console.log('PASS  Docker Chromium', lang, 'Wikipedia and Google News', hits.length, 'results')
  }
  const listings = await send(base, { mode: 'scout', query: 'toyota camry в москве до 2,5 млн от 2018 года' })
  assert.equal(listings.status, 200)
  const { route, hits } = await listings.json()
  assert.equal(route, 'cars')
  assert.ok(hits.length && hits.length <= 3)
  for (const hit of hits) {
    assert.match(hit.url, /^https:\/\/auto\.drom\.ru\/moscow\/toyota\/camry\/[1-9]\d{4,14}\.html$/)
    assert.ok(hit.price > 0 && hit.price <= 2500000 && hit.year >= 2018)
  }
  console.log('PASS  Drom listing pages', hits.length)
  const pages = await send(base, { mode: 'scout', query: 'astronomy' })
  assert.equal(pages.status, 200)
  const results = await pages.json()
  assert.ok(['reference', 'web'].includes(results.route) && results.hits.length)
  for (const row of results.hits) assert.equal(new URL(row.url).hostname, row.site)
  console.log('PASS  Public search', results.route, results.hits.map(item => item.site).join(', '))
  const alert = await send(base, { mode: 'instant', query: 'artificial intelligence news' })
  assert.equal(alert.status, 200)
  const batch = await alert.json()
  assert.ok(['reference', 'web'].includes(batch.route))
  assert.ok(batch.hits.some(hit => /artificial intelligence/i.test(hit.title)))
  const now = Math.floor(Date.now() / 1000)
  for (const row of batch.hits) {
    assert.ok(Number.isSafeInteger(row.created_at_i) && row.created_at_i <= now && now - row.created_at_i < 7 * 86400)
    if (batch.route === 'reference') assert.equal(row.site, 'news.google.com')
  }
  console.log('PASS  Instant alerts', batch.route, batch.hits.length, 'dated results')
}

function docker(bundle) {
  assert.ok(readFileSync(bundle + '/installed').equals(readFileSync('runtime/computer/package-lock.json')))
  const node = '/opt/hex/node_modules/node-linux-x64/bin/node'
  const id = execFileSync('docker', [
    'run', '--rm', '-d', '--pull=never', '--init', '--platform', 'linux/amd64', '--user', '1000:1000',
    '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges', '--pids-limit=128', '--memory=900m',
    '--tmpfs', '/tmp:rw,exec,nosuid,nodev,size=550m', '-e', 'HOME=/tmp',
    '-e', 'AWS_EXECUTION_ENV=AWS_Lambda_nodejs22.x', '-e', 'LD_LIBRARY_PATH=/opt/hex/lib',
    '-v', bundle + '/lib:/opt/hex/lib:ro', '-v', bundle + '/node_modules:/opt/hex/node_modules:ro',
    ...['discovery', 'scout', 'scout-transport', 'drom'].flatMap(name =>
      ['-v', resolve('runtime/computer/' + name + '.mjs') + ':/opt/hex/' + name + '.mjs:ro']),
    '-v', resolve('tests/discovery.mjs') + ':/opt/hex/test.mjs:ro',
    '-w', '/opt/hex', 'ubuntu:24.04', node, 'discovery.mjs',
  ], { encoding: 'utf8' }).trim()
  assert.match(id, /^[a-f0-9]{64}$/)
  try {
    execFileSync('docker', ['exec', id, node, 'test.mjs', '--inside'], { timeout: 145000, stdio: 'inherit' })
    assert.equal(execFileSync('docker', ['logs', id]).length, 0)
  } finally { execFileSync('docker', ['stop', '--time', '3', id]) }
}

if (process.argv[2] === '--inside') await live()
else {
  await offline()
  if (process.argv[2] === '--live') docker(resolve(process.argv[3] || '.toolchain/computer'))
}
