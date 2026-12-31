// Offline Scout policy tests. Every search, document and fallback is a fixture.
import assert from 'node:assert/strict'
import { publicIP, publicPage } from '../runtime/computer/scout-transport.mjs'
import { destination, plan, preview, publishedAt, research } from '../runtime/computer/scout.mjs'

const query = 'solar eclipse'
const search = 'https://www.bing.com/search?q=solar+eclipse'
const page = 'https://science.example.org/observing/eclipses'
const track = target => 'https://www.bing.com/ck/a?u=a1' + Buffer.from(target).toString('base64url')
const signal = new AbortController().signal
const now = 1800000000
const year = 365 * 86400
const stamp = seconds => new Date(seconds * 1000).toISOString()
const article = {
  headline: '  Solar  eclipse\nphotography  ', title: 'Photography',
  description: 'Learn how to plan an observing session for a solar eclipse.',
  published: '',
}

function origins() {
  for (const ip of ['1.1.1.1', '8.8.8.8', '172.32.0.1']) assert.equal(publicIP(ip), true, ip)
  for (const ip of [
    '', 'example.org', '::1', '::ffff:127.0.0.1', '0.0.0.0', '10.0.0.1', '100.64.0.1', '100.127.255.255',
    '127.0.0.1', '169.254.169.254', '172.16.0.1', '172.31.255.255', '192.0.0.1', '192.0.2.1', '192.168.1.1',
    '198.18.0.1', '198.19.255.255', '198.51.100.1', '203.0.113.1', '224.0.0.1', '255.255.255.255',
  ]) assert.equal(publicIP(ip), false, ip)

  assert.equal(publicPage(page).href, page)
  for (const url of [
    null, 'http://example.org/', 'file:///etc/hosts', 'https://localhost/', 'https://one.local/',
    'https://[::1]/', 'https://127.0.0.1/', 'https://printer.lan/', 'https://cloud.internal/',
    'https://example.org:8080/a', 'https://user@example.org/story', 'https://example.org/trail\n',
    'https://example.org/../a', 'https://example.org/a\\b', 'https://example.org/%0a',
    'https://example.org/a%2Fb', 'https://example.org/a%5cb', 'https://example.org/%61dmin/',
    'https://example.org/a%25b', 'https://example.org/a%E2%80%AEb', 'https://example.org/a%3Fb',
    'https://example.org/%zz', 'https://example.org/a%00b',
    page + '?sid=opaque', page + '#contact', page + 'x'.repeat(1024),
    ...['admin', 'logout', 'login.php', 'unsubscribe', 'delete', 'checkout', 'cart', 'wp-admin']
      .map(path => 'https://example.org/blog/' + path + '/'),
    ...['www.bing.com', 'auto.drom.ru', 'news.google.com', 'ru.wikipedia.org', 'en.wikipedia.org',
      'cloudflare-dns.com'].map(host => 'https://' + host + '/'),
  ]) assert.equal(publicPage(url), null, String(url))

  const ad = page + '?utm_source=sample&UTM_MEDIUM=ref&gclid=123&fbclid=456#intro'
  for (const url of [page, ad, track(page), track(ad)]) assert.equal(destination(url).href, page)
  for (const url of [
    'not a URL', '/relative', 'javascript:void(0)', 'https://www.bing.com/ck/a?u=bogus',
    'https://www.bing.com/ck/a?u=a1' + 'a'.repeat(1550), track(track(page)), track('http://example.org/'),
    page + '?auth=secret&utm_campaign=ref', track(page + '?token=opaque'), track('https://localhost/'),
    track('https://127.0.0.1/'), track('https://admin.example.org/login/'),
  ]) assert.equal(destination(url), null)
}

function relevance() {
  const view = patch => preview(query, page, { ...article, ...patch }, now)
  assert.deepEqual(view({ published: stamp(now - year) }), {
    url: page, site: 'science.example.org', title: 'Solar eclipse photography',
    excerpt: article.description, created_at_i: now - year,
  })
  assert.equal(view({}).created_at_i, 0)
  assert.equal(view({ headline: 'Gallery', title: 'Solar eclipse 2027' }).title, 'Solar eclipse 2027')
  assert.equal(view({ description: '', lead: article.description }).excerpt, article.description)
  assert.equal([...view({ description: '🌞'.repeat(350) }).excerpt].length, 320)
  assert.equal(preview(query, 'https://localhost/', article, now), null)
  for (const patch of [
    { published: stamp(now + 1) }, { published: stamp(now - year - 1) }, { description: 'too short' },
    { published: 'unavailable' }, { published: '1962-01-01' }, { sponsored: true }, { directory: true },
    { headline: 'Sponsored: Solar eclipse kit' }, { headline: 'Реклама: Solar eclipse' },
    { description: 'Accept all cookies to improve your browsing experience.' },
    { description: article.description + '\u202e' }, { headline: 'Solar eclipses' },
    { headline: 'Solar', title: 'Eclipse' }, { headline: 'Solar eclipse robot check' },
    { title: 'Access denied' }, { headline: 'Solar eclipse \u200b' },
  ]) assert.equal(view(patch), null, JSON.stringify(patch))
  assert.ok(preview('луна', page, { ...article, headline: 'Полная Луна' }, now))
  const paragraph = 'Position your camera to frame the path of a solar eclipse.'
  assert.equal(view({ description: 'Look through all the latest stories from our team.',
    paragraphs: ['Subscribe to our newsletter for more articles.', paragraph] }).excerpt, paragraph)
  for (const path of ['/', '/en/', '/tag/solar-eclipse', '/search/solar-eclipse/', '/index.html'])
    assert.equal(preview(query, 'https://science.example.org' + path, article, now), null, path)
}

async function alerts() {
  const second = Date.parse('2027-01-16T12:00:00Z') / 1000
  const week = 7 * 86400
  const fresh = { ...article, published: stamp(second - 60) }
  const view = patch => preview(query, page, { ...fresh, ...patch }, second, true)
  for (const published of ['', 'yesterday', '2027-01-14T01:00:00', '2027-01-13', '2027-01-00T00:00:00Z',
    stamp(second + 1), stamp(second - week), stamp(second - week - 1)])
    assert.equal(view({ published }), null, published)
  assert.equal(view({ published: stamp(second) }).created_at_i, second)
  assert.equal(view({ published: stamp(second - week + 1) }).created_at_i, second - week + 1)
  assert.equal(view({ published: '2027-01-16T17:00:00+05:00' }).created_at_i, second)
  assert.equal(view({ published: '2027-01-16T17:00:01+05:00' }), null)
  assert.equal(view({ published: '', otherTime: stamp(second) }), null)
  assert.equal(publishedAt('2027-02-31T12:00:00Z'), 0)
  assert.equal(publishedAt('31 Feb 2027 12:00:00 GMT'), 0)
  for (const cue of ['August 2026 solar eclipse path', 'Solar eclipse on 15 January 2027',
    'Solar eclipse • Jan. 15, 2027', 'Solar eclipse 2027-01-15', 'Solar eclipse 15.01.2027',
    'Solar eclipse • 12 августа 2026 года', 'Solar eclipse — август 2026', 'Solar eclipse 15 января 2027']) {
    assert.equal(view({ headline: cue }), null, cue)
    assert.equal(view({ title: cue }), null, cue)
    assert.equal(view({ description: fresh.description + ' ' + cue }), null, cue)
    assert.equal(view({ paragraphs: [cue + ' is the event to plan your trip around.'] }), null, cue)
  }
  for (const headline of ['Solar eclipse • Jan 16, 2027', 'Solar eclipse on 17 January 2027',
    'Solar eclipse 16 января 2027', 'Solar eclipse 2027-02-12', 'Solar eclipse • May 2028'])
    assert.equal(view({ headline }).title, headline)
  // An evergreen page is still useful for a scheduled digest. An instant
  // alert should instead consult the news feed for something timely.
  const read = async url => url === search ? [{ href: page, text: query }] : article
  const news = { title: 'Recent solar eclipse news', site: 'news.google.com',
    created_at_i: Math.floor(Date.now() / 1000) - 60 }
  const fallback = () => [news, { ...news, created_at_i: 0 }, { ...news, site: 'en.wikipedia.org' },
    { ...news, created_at_i: news.created_at_i - week }, { ...news, title: 'Solar eclipse in May 2004' }]
  assert.equal((await plan(query, read, signal, fallback)).route, 'web')
  assert.deepEqual(await plan(query, read, signal, fallback, true), { route: 'reference', hits: [news] })
  const dated = url => url === search ? read(url) : { ...article, published: stamp(news.created_at_i) }
  const current = await plan(query, dated, signal, () => assert.fail('Unexpected fallback'), true)
  assert.equal(current.route, 'web')
  assert.equal(current.hits[0].created_at_i, news.created_at_i)
  for (const [phrase, headline] of [['solar eclipse news', 'Solar eclipse guide'], ['затмение новости', 'Солнечное затмение']]) {
    let sent
    const visit = url => {
      if (url === page) return { ...dated(url), headline }
      sent = new URL(url).searchParams.get('q')
      return [{ href: page, text: headline }]
    }
    const retry = await plan(phrase, visit, signal, () => [], true)
    assert.equal(sent, phrase)
    assert.equal(retry.hits[0]?.title, headline)
    assert.deepEqual(await research(phrase, visit, signal), [])
  }
}

async function sources() {
  const targets = ['one', 'two', 'three', 'four', 'five'].map(name => 'https://' + name + '.example.org/article')
  const rows = [
    { href: page, text: 'Lunar eclipse' }, { href: 'https://localhost/', text: query },
    { href: track(targets[0]), text: query }, { href: targets[0] + '/another', text: query },
    ...targets.slice(1).map(href => ({ href, text: query })),
  ]
  let active = 0, peak = 0
  const calls = []
  const read = async (url, extract, timeout) => {
    calls.push(url)
    assert.equal(typeof extract, 'function')
    timeout.throwIfAborted()
    if (url === search) return rows
    peak = Math.max(peak, ++active)
    await Promise.resolve()
    active--
    return { ...article, headline: article.headline + ' ' + new URL(url).hostname }
  }
  const hits = await research(query, read, signal)
  assert.deepEqual(hits.map(item => item.url), targets.slice(0, 3))
  assert.deepEqual(calls, [search, ...targets.slice(0, calls.length - 1)])
  assert.ok(calls.length <= 5 && peak <= 2)

  const partial = async (url, ...args) => {
    if (url === targets[0]) throw Error('Unavailable')
    if (url === targets[1]) return { ...article, headline: 'Unrelated' }
    return read(url, ...args)
  }
  const result = await plan(query, partial, signal, () => assert.fail('Unexpected fallback'))
  assert.equal(result.route, 'web')
  assert.deepEqual(result.hits.map(item => item.url), targets.slice(2, 4))

  const pending = new AbortController()
  await assert.rejects(research(query, async url => {
    if (url === search) return [{ href: targets[0], text: query }]
    pending.abort()
    return article
  }, pending.signal), { name: 'AbortError' })
}

async function selection() {
  const candidates = [
    'https://photo.org/', 'https://science.org/tag/solar-eclipse',
    'https://www.photo.org/info', 'https://shop.org/shop/solar-eclipse-kit',
    'https://copy.org/solar-eclipse-guide', 'https://science.org/solar-eclipse-guide',
    'https://photo.org/how-to-photograph-a-solar-eclipse',
  ]
  const recent = Math.floor(Date.now() / 1000) - 60
  const calls = []
  const rows = candidates.map(href => ({ href, text: query }))
  rows.unshift({ href: 'https://ad.org/solar-eclipse', text: 'Sponsored: Solar eclipse viewing offers' })
  const articles = [
    null, null, null, { ...article, headline: 'Solar eclipse travel kit' },
    { ...article, headline: 'Solar eclipse: guide!', published: stamp(recent - 5400) },
    { ...article, headline: 'Solar eclipse guide', published: stamp(recent - 8000) },
    { ...article, headline: 'Photography: Solar eclipse', published: stamp(recent) },
  ]
  const hits = await research(query, async url => {
    if (url === search) return rows
    calls.push(url)
    return articles[candidates.indexOf(url)]
  }, signal)
  assert.deepEqual(calls, candidates.slice(3))
  assert.deepEqual(hits.map(item => item.url), [candidates[6], candidates[4], candidates[3]])
  const distinct = await research(query, async url => {
    if (url === search) return rows
    const index = candidates.indexOf(url)
    return { ...articles[index], headline: 'Solar eclipse session ' + index }
  }, signal)
  assert.deepEqual(distinct.map(item => item.url), [candidates[6], candidates[4], candidates[5]])
  const same = await research(query, async url => url === search ? rows : article, signal)
  assert.equal(same.length, 1)
  const fallback = [{ title: 'Recent astronomy news' }]
  const unusable = async url => url === search ? rows : { ...article, directory: true }
  assert.deepEqual(await plan(query, unusable, signal, () => fallback), { route: 'reference', hits: fallback })
}

async function routes() {
  const hits = [{ title: 'Encyclopedia entry' }]
  let fallbacks = 0
  const reference = () => { fallbacks++; return hits }
  for (const read of [async () => [], async () => { throw Error('Unavailable search') }])
    assert.deepEqual(await plan(query, read, signal, reference), { route: 'reference', hits })
  assert.equal(fallbacks, 2)

  const empty = { route: 'cars', hits: [] }
  const unexpected = () => assert.fail('Unexpected request')
  assert.deepEqual(await plan('Camry в Москве с АКПП', unexpected, signal, reference), empty)
  assert.deepEqual(await plan('машину в Москве', async url => {
    assert.equal(url, 'https://auto.drom.ru/moscow/')
    return { rows: [], more: false }
  }, signal, reference), empty)

  const controller = new AbortController()
  const cancel = async () => {
    controller.abort()
    controller.signal.throwIfAborted()
  }
  await assert.rejects(plan(query, cancel, controller.signal, reference), { name: 'AbortError' })
  await assert.rejects(plan(query, unexpected, controller.signal, reference), { name: 'AbortError' })
  assert.equal(fallbacks, 2)
}

origins()
relevance()
await alerts()
await sources()
await selection()
await routes()
console.log('PASS  Scout public destinations, topic matching, request limits, cancellation and source routing')
