import assert from 'node:assert/strict'
import { base, checkpoint, requests } from './fixture.mjs'

// Only Radar responses are scripted. Rendering a finding must never post it
// to a shared chat, submit the current draft or expose the private excerpt.
export async function checkRadar(page) {
  const viewport = page.viewportSize()
  const language = await page.evaluate(() => localStorage.getItem('ratchet.language'))
  const uuid = n => '226919a7-6cf4-40d6-8cad-' + String(n).padStart(12, '0')
  const profile = (n, enabled = true, items = []) => ({ revision: uuid(n), enabled, items })
  const now = Date.now()
  const watching = { id: uuid(44), topic: 'Distributed databases', query: 'database', source: 'I am interested in distributed databases.',
    chat: 'radar-source', created: now, status: 'watching', title: '', url: '', reason: '', seen: true, checked: 0 }
  const found = { ...watching, id: uuid(45), topic: 'Rattle', source: 'Please help me follow Rattle <img data-probe src=x>',
    firstSource: 'What is Rattle?', firstChat: 'first-chat', firstCreated: now - 10000,
    status: 'found', query: 'Rattle', title: 'Rattle contracts and proofs <img data-probe src=x>', url: 'https://news.ycombinator.com/item?id=123',
    reason: 'Headline matches Rattle.', seen: false, checked: now + 6000 }
  const noticed = { ...watching, id: uuid(46), topic: 'Fish', query: 'fish', source: 'How does Fish work?', status: 'noticed' }
  const calls = []
  let answer = profile(1, false), delayed, release, returning = false
  const handler = async route => {
    const request = route.request().postDataJSON()
    if (returning && request.op === 'me') return route.fulfill({
      json: { data: { authenticated: true, username: 'admin', tenant: 'default', role: 'admin', radarEnabled: true } },
    })
    if (request.op !== 'radar') return route.fallback()
    assert.deepEqual(request.expected, { tenant: 'default', username: 'admin' })
    calls.push(request)
    const data = answer
    const wait = delayed
    delayed = undefined
    if (wait) await wait
    if (!data) return route.fulfill({ status: 503, json: {} })
    return route.fulfill({ json: { data } })
  }
  const trigger = page.locator('#top [data-act=radar]')
  const modal = page.locator('#modal[open]')
  const panel = modal.locator('#radar')
  const button = action => panel.locator('[data-radar=' + action + ']')
  const close = async () => {
    await page.keyboard.press('Escape')
    await modal.waitFor({ state: 'hidden' })
  }
  const fits = async () => {
    const fits = await modal.evaluate(async node => {
      await Promise.all(node.getAnimations().filter(a => a.playState === 'running').map(a => a.finished))
      const box = node.getBoundingClientRect()
      return box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight &&
        [node, ...node.querySelectorAll('#radar,.radar-map,.radar-source,.radar-result')].every(el => el.scrollWidth <= el.clientWidth + 1)
    })
    assert.ok(fits, 'The map should fit without horizontal page scroll')
  }
  await page.route(base + '/api', handler)
  try {
    await page.evaluate(() => localStorage.setItem('ratchet.language', 'en'))
    await page.goto(base + '/#/chats/radar-original')
    await checkpoint(page)
    await page.reload()
    await trigger.waitFor()
    const draft = page.locator('#compose textarea')
    await draft.fill('Private draft')
    const start = requests.length
    assert.deepEqual(calls, [], 'disabled accounts do not poll')
    await trigger.click()
    await button('enable').waitFor()
    await button('enable').evaluate(el => el.click())
    assert.deepEqual(calls.map(r => r.action), ['read'])
    answer = profile(2, true, [noticed])
    await button('enable').click()
    await button('reset').waitFor()
    assert.equal(calls[1].revision, uuid(1))
    assert.ok((await panel.innerText()).includes('One mention'))
    assert.equal(await panel.locator('.radar-watch, .radar-result, [data-radar=seen]').count(), 0)
    assert.equal(await button('web').count(), 0)
    await close()
    assert.equal(await page.locator('.radar-notice').count(), 0)
    answer = profile(3, true, [watching, found])
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await page.locator('#top [data-act=radar][data-unseen=true]').waitFor()
    const notice = page.locator('.radar-notice')
    await notice.waitFor()
    assert.ok((await notice.innerText()).includes(found.title))
    assert.ok((await notice.innerText()).includes(found.topic))
    assert.ok(!(await notice.innerText()).includes(found.source))
    assert.equal(await notice.locator('a, [data-probe]').count(), 0)
    for (const text of [found.source, found.title]) assert.ok(!(await page.locator('#feed').innerText()).includes(text))
    await notice.click()
    await panel.locator('.radar-map').waitFor()
    assert.ok((await panel.innerText()).includes(found.source))
    assert.equal(await panel.locator('[data-probe]').count(), 0)
    assert.equal(await panel.locator('a.radar-result').getAttribute('href'), found.url)
    assert.ok((await panel.innerText()).includes(found.firstSource))
    assert.deepEqual(await panel.locator('a.radar-source').evaluateAll(nodes => nodes.map(a => a.hash)),
      ['#/chats/' + found.firstChat, '#/chats/' + found.chat])
    assert.equal(await draft.inputValue(), 'Private draft')
    await fits()
    await page.setViewportSize({ width: 320, height: 640 })
    await fits()
    await panel.locator('[data-item="' + watching.id + '"]').click()
    assert.ok((await panel.innerText()).includes(watching.query))
    assert.equal(await panel.locator('a.radar-result').count(), 0)
    await panel.locator('[data-item="' + found.id + '"]').click()
    answer = profile(4, true, [watching, { ...found, seen: true }])
    await button('seen').click()
    await button('seen').waitFor({ state: 'hidden' })
    assert.equal(calls.at(-1).item, found.id)
    assert.equal(calls.at(-1).revision, uuid(3))
    await button('dismiss').click()
    await button('cancel').click()
    assert.equal(calls.at(-1).action, 'seen')
    await button('dismiss').click()
    answer = profile(5, true, [watching])
    await button('confirm').click()
    await panel.locator('[data-item="' + found.id + '"]').waitFor({ state: 'hidden' })
    assert.equal(calls.at(-1).item, found.id)
    assert.equal(calls.at(-1).revision, uuid(4))
    answer = profile(6, true, [{ ...found, url: 'https://news.ycombinator.com.evil.example/item?id=123' }])
    await button('refresh').click()
    await panel.locator('[data-item="' + found.id + '"]').waitFor()
    assert.equal(await panel.locator('a.radar-result').count(), 0)
    await close()
    answer = profile(7, true, [watching])
    await trigger.click()
    await panel.locator('.radar-map').waitFor()
    delayed = new Promise(resolve => { release = resolve })
    const pending = page.waitForRequest(r => r.url() === base + '/api' && r.postDataJSON().op === 'radar')
    await button('refresh').click()
    await pending
    await close()
    await trigger.click()
    await button('reset').click()
    answer = profile(8, false)
    await button('confirm').click()
    await button('enable').waitFor()
    const old = page.waitForResponse(r => r.url() === base + '/api' && r.request().postDataJSON().op === 'radar')
    release()
    await old
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    assert.ok(await button('enable').isVisible())
    assert.deepEqual(calls.filter(r => r.action !== 'read').map(r => r.action), ['enable', 'seen', 'dismiss', 'reset'])
    assert.deepEqual(requests.slice(start).filter(op => !['state', 'taskStatus', 'approval'].includes(op)), [])
    await close()
    assert.equal(await draft.inputValue(), 'Private draft')
    assert.equal(await notice.count(), 0)
    assert.equal(await trigger.getAttribute('data-unseen'), 'false')
    const disabled = calls.length
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    assert.equal(calls.length, disabled)
    returning = true
    answer = profile(9, true, [found])
    await checkpoint(page)
    await page.reload()
    await notice.waitFor()
    const beforeHide = calls.length
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { value: true, configurable: true })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    assert.equal(await notice.count(), 0)
    assert.equal(calls.length, beforeHide)
    const resumed = page.waitForResponse(r => r.url() === base + '/api' && r.request().postDataJSON().op === 'radar')
    await page.evaluate(() => {
      delete document.hidden
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await resumed
    await trigger.click()
    await panel.locator('a.radar-source').first().click()
    await page.waitForURL(base + '/#/chats/' + found.firstChat)
    await modal.waitFor({ state: 'hidden' })
    assert.equal(await notice.count(), 0)
    returning = false
    await checkpoint(page)
    await page.reload()
    await trigger.waitFor()
    // A personal rating names the exact article it would hide. The web
    // permission covers only the displayed query on this particular topic.
    const discovery = { ...watching, topic: 'Concerts', query: 'jazz festivals', source: 'I follow jazz festivals.',
      web: false, site: '', excerpt: '', rated: 0, lastVote: 0 }
    const ready = (revision, item) => ({ ...profile(revision, true, [item, noticed]), webAvailable: true })
    answer = profile(11, true, [discovery])
    await trigger.click()
    await panel.locator('.radar-watch').waitFor()
    assert.equal(await button('web').count(), 0, 'Missing browser capability must not grant access')
    assert.ok((await panel.innerText()).includes('./ratchet discovery'))
    answer = ready(12, discovery)
    await button('refresh').click()
    await button('web').click()
    assert.equal(await panel.locator('.radar-query').textContent(), discovery.query)
    const details = await panel.innerText()
    assert.ok(details.includes('news.google.com') && details.includes('en.wikipedia.org'))
    assert.ok(!details.includes(discovery.source))
    await fits()
    await button('cancel').click()
    assert.equal(calls.at(-1).action, 'read')
    await button('web').click()
    answer = ready(13, { ...discovery, web: true })
    await button('confirm').click()
    await button('web').waitFor()
    const expected = { op: 'radar', item: discovery.id, expected: { tenant: 'default', username: 'admin' } }
    assert.deepEqual(calls.at(-1), { ...expected, action: 'web', enabled: true, revision: uuid(12) })
    const result = { ...discovery, web: true, status: 'found', seen: false, site: 'news.google.com',
      title: 'Outdoor jazz festivals', url: 'https://news.google.com/rss/articles/xYz_-42',
      excerpt: 'A new event <img data-probe src=x>', reason: 'Two words matched' }
    answer = ready(14, result)
    await button('refresh').click()
    await button('useful').waitFor()
    assert.equal(await panel.locator('.radar-result').getAttribute('href'), result.url)
    assert.equal(await panel.locator('[data-probe]').count(), 0)
    assert.ok((await panel.innerText()).includes(result.excerpt))
    await fits()
    const rated = { ...discovery, web: true, rated: 1, lastVote: 1 }
    answer = ready(15, rated)
    await button('useful').click()
    await button('useful').waitFor({ state: 'hidden' })
    assert.deepEqual(calls.at(-1), { ...expected, action: 'vote', useful: true, url: result.url, revision: uuid(14) })
    assert.ok((await panel.locator('.radar-rated').innerText()).includes('Useful'))
    assert.equal(await panel.locator('.radar-result').count(), 0)
    const wiki = { ...result, site: 'ru.wikipedia.org', url: 'https://ru.wikipedia.org/?curid=103' }
    answer = ready(16, wiki)
    await button('refresh').click()
    await button('less').waitFor()
    assert.equal(await panel.locator('.radar-result').getAttribute('href'), wiki.url)
    answer = ready(17, { ...rated, lastVote: -1, rated: 2 })
    await button('less').click()
    await button('less').waitFor({ state: 'hidden' })
    assert.deepEqual(calls.at(-1), { ...expected, action: 'vote', useful: false, url: wiki.url, revision: uuid(16) })
    assert.ok((await panel.locator('.radar-rated').innerText()).includes('Not for me'))
    answer = ready(18, { ...result, web: false })
    await button('web').click()
    await button('less').waitFor()
    assert.deepEqual(calls.at(-1), { ...expected, action: 'web', enabled: false, revision: uuid(17) })
    for (const bad of [{ url: result.url + '?tracking=1' }, { url: 'https://news.google.com/rss/articles/../bad' },
      { url: wiki.url }, { ...wiki, url: wiki.url + '#unsafe' }, { ...wiki, url: 'https://ru.wikipedia.org.evil.example/?curid=103' }]) {
      answer = ready(19, { ...result, ...bad, topic: bad.url })
      await button('refresh').click()
      await panel.getByRole('heading', { name: bad.url, exact: true }).waitFor()
      assert.equal(await panel.locator('.radar-result, [data-radar=useful], [data-radar=less]').count(), 0)
    }
    await close()
    assert.deepEqual(calls.slice(disabled).filter(r => r.action !== 'read').map(r => r.action), ['web', 'vote', 'vote', 'web'])
    // A stale acknowledgement cannot confirm a vote, even if it reports a
    // new revision. Refresh is a read, never a replay of the original vote.
    answer = ready(20, result)
    await trigger.click()
    await button('useful').waitFor()
    answer = ready(21, { ...result, rated: 1, lastVote: 1 })
    await button('useful').click()
    await panel.locator('[role=alert]').waitFor()
    assert.equal(await panel.locator('.radar-rated').count(), 0)
    await button('refresh').click()
    await button('useful').waitFor()
    assert.deepEqual(calls.slice(-2).map(r => r.action), ['vote', 'read'])
    await close()
    await checkpoint(page)
    await page.reload()
    await trigger.waitFor()
    console.log('PASS  Radar shows private evidence and safe links, preserves chat drafts and rejects stale results')
  } finally {
    release?.()
    await page.unroute(base + '/api', handler)
    await page.setViewportSize(viewport)
    await page.evaluate(lang => lang === null ? localStorage.removeItem('ratchet.language') : localStorage.setItem('ratchet.language', lang), language)
  }
}
