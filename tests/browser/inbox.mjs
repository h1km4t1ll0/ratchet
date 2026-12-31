import assert from 'node:assert/strict'
import { base, checkpoint, state } from './fixture.mjs'

const uuid = n => 'ed2f9d99-b327-42b9-ad42-' + String(n).padStart(12, '0')
const expected = { tenant: 'default', username: 'admin' }
const listing = (year, price, id) => ({
  site: 'auto.drom.ru', url: 'https://auto.drom.ru/novosibirsk/toyota/camry/' + id + '.html',
  title: 'Toyota Camry, ' + year + ' · ' + price + ' ₽', excerpt: 'Новосибирск · 75 000 км',
})
const car = {
  id: uuid(1), item: uuid(2), topic: 'Toyota Camry', chat: 'older-chat', source: 'Private <img data-probe src=x>',
  query: 'camry до 2,5 млн ₽', reason: 'City and budget match.', created: Date.now(), seen: false, opened: false,
  ignored: false, context: ['Rattle', '<img data-probe src=x>'], vote: 0, bundle: true, replies: [],
  ...listing(2021, '2 350 000', 10339127),
  alternatives: [listing(2019, '2 150 000', 10339128)],
}
export async function checkInbox(page) {
  const size = page.viewportSize()
  const location = page.url()
  const current = await page.evaluate(() => localStorage.getItem('ratchet.language'))
  const calls = []
  let account = { ...expected, role: 'admin', authenticated: true, inboxAvailable: true }
  let profile = { messages: [car], revision: uuid(3), passive: false }
  let revision = 4, failure = false
  const handler = async route => {
    const req = route.request().postDataJSON()
    const reply = data => route.fulfill({ json: { data } })
    if (req.op === 'me') return reply(account)
    if (req.op === 'state') return reply({ ...state, config: { ...state.config, provider: 'codex' } })
    if (req.op === 'radar') return reply({ enabled: false, revision: uuid(7), items: [] })
    if (req.op !== 'inbox') {
      if (['chat', 'messages', 'send'].includes(req.op)) calls.push(req)
      return route.fallback()
    }
    calls.push(req)
    assert.deepEqual(req.expected, expected)
    if (failure) return route.fulfill({ status: 409, json: {} })
    const row = profile.messages.find(m => m.id === req.id)
    if (req.action === 'expose') row.seen = true
    if (req.action === 'open') { row.seen = true; row.opened = true }
    if (req.action === 'passive') {
      assert.equal(req.revision, profile.revision)
      profile.passive = req.enabled
      profile.revision = uuid(revision++)
    }
    if (req.action === 'vote') {
      row.vote = req.vote
      profile.revision = uuid(revision++)
    }
    if (req.action === 'reply') {
      assert.equal(req.revision, profile.revision)
      row.replies.push({ input: req.input, answer: 'Private answer <script data-probe>x</script>', created: Date.now() })
      profile.revision = uuid(revision++)
    }
    return reply(profile)
  }
  const link = page.locator('#rail .inbox-link')
  const box = page.locator('#inbox')
  const field = box.locator('textarea')
  const action = name => box.locator('[data-inbox="' + name + '"]')
  const fits = async () => assert.deepEqual(await box.evaluate(node =>
    [node, ...node.querySelectorAll('article,.inbox-box,.inbox-thread,.radar-result,.inbox-bar')].filter(el => el.scrollWidth > el.clientWidth + 1).map(el => [el.className, el.scrollWidth, el.clientWidth])), [])
  const open = async hash => {
    await checkpoint(page)
    await page.goto(base + '/?fixture=inbox' + hash)
    await page.reload()
  }
  await page.route(base + '/api', handler)
  try {
    await page.evaluate(() => localStorage.setItem('ratchet.language', 'en'))
    await page.setViewportSize({ width: 1200, height: 900 })
    await open('#/chats/inbox-fixture')
    await link.locator('b').waitFor()
    assert.equal(await link.locator('b').textContent(), '1')
    assert.ok(!(await link.innerText()).includes(car.topic))
    await page.locator('#compose textarea').fill('Workspace draft')
    calls.length = 0
    await link.click()
    await page.waitForURL(/#\/inbox$/)
    await box.locator('.inbox-results').waitFor()
    assert.ok((await box.innerText()).includes('2 350 000 ₽'))
    assert.equal(await box.locator('.radar-result').count(), 2)
    assert.equal(await page.locator('#compose, #feed').count(), 0)
    await fits()
    // A real, uninterrupted 4s of focus on the suggestion is required.
    // Time behind the Radar modal cannot contribute to that interval.
    await page.waitForTimeout(1600)
    await box.locator('[data-act=radar]').click()
    await page.locator('#modal #radar').waitFor()
    await page.waitForTimeout(2700)
    assert.ok(calls.every(r => r.action === 'read'))
    await page.keyboard.press('Escape')
    await page.locator('#modal[open]').waitFor({ state: 'hidden' })
    const exposed = page.waitForRequest(r => r.url() === base + '/api' && r.postDataJSON().action === 'expose')
    await exposed
    await link.locator('b').waitFor({ state: 'hidden' })
    assert.deepEqual(calls.at(-1), { op: 'inbox', action: 'expose', id: car.id, expected })
    assert.equal(profile.passive, false)
    await box.locator('summary').click()
    assert.ok((await box.innerText()).includes(car.source))
    assert.equal(await box.locator('a.deep-link').getAttribute('href'), '#/chats/' + car.chat)
    assert.equal(await box.locator('[data-probe]').count(), 0)
    // Keep this test offline. The real, trusted click still reaches the
    // inbox handler, which reports only the delivery ID.
    await box.locator('.radar-result').last().evaluate(a => a.addEventListener('click', e => e.preventDefault()))
    await box.locator('.radar-result').last().click()
    await box.locator('[data-opened=true]').waitFor()
    assert.deepEqual(calls.at(-1), { op: 'inbox', action: 'open', expected, id: car.id })
    await action('preferences').click()
    await action('passive').click()
    await box.locator('[aria-checked=true]').waitFor()
    assert.deepEqual(calls.at(-1), { op: 'inbox', action: 'passive', expected, revision: uuid(3), enabled: true })
    await action('preferences').click()
    await action('up').click()
    await box.locator('[aria-pressed=true]').waitFor()
    assert.deepEqual(calls.at(-1), { op: 'inbox', action: 'vote', id: car.id, vote: 1, expected })
    await action('reply').click()
    assert.equal(await box.locator('[data-codex]').isChecked(), false)
    await field.fill('Why this one?')
    await field.press('Enter')
    await box.locator('.inbox-answer').waitFor()
    assert.equal(await box.locator('[data-probe]').count(), 0)
    const first = calls.at(-1)
    assert.match(first.nonce, /^[0-9a-f-]{36}$/)
    assert.deepEqual(first, { op: 'inbox', action: 'reply', id: car.id, expected, revision: uuid(5), input: 'Why this one?', nonce: first.nonce })
    await page.setViewportSize({ width: 320, height: 640 })
    await action('reply').click()
    await box.locator('[data-codex]').check()
    await fits()
    await field.fill('What do you know about me?')
    await action('send').click()
    await box.locator('.inbox-answer').nth(1).waitFor()
    assert.equal(calls.at(-1).codex, true)
    assert.notEqual(calls.at(-1).nonce, first.nonce)
    await action('reply').click()
    assert.equal(await box.locator('[data-codex]').isChecked(), false)
    assert.ok(calls.every(r => r.op === 'inbox'))
    await field.fill('Do not retry')
    failure = true
    await action('send').click()
    await box.locator('[role=alert]').waitFor()
    failure = false
    await action('retry').click()
    await box.locator('.inbox-results').waitFor()
    assert.deepEqual(calls.slice(-2).map(r => r.action), ['reply', 'read'])
    await page.locator('#top [data-act=backChat]').click()
    await page.locator('#compose textarea').waitFor()
    assert.equal(await page.locator('#compose textarea').inputValue(), 'Workspace draft')
    assert.ok(!(await page.locator('#feed').innerText()).includes('Private answer'))
    await page.evaluate(() => localStorage.setItem('ratchet.language', 'ru'))
    await open('#/inbox')
    await box.locator('.inbox-answer').nth(1).waitFor()
    await fits()
    account = { ...account, role: 'viewer' }
    calls.length = 0
    await open('#/inbox')
    await page.locator('#rail .recent').waitFor({ state: 'attached' })
    assert.equal(await page.locator('#inbox,.inbox-link').count(), 0)
    assert.equal(calls.filter(r => r.op === 'inbox').length, 0)
    console.log('PASS  Hex inbox isolates private replies, exposure, learning and one-off Codex selection')
  } finally {
    await page.unroute(base + '/api', handler)
    await page.setViewportSize(size)
    await page.evaluate(lang => lang === null ? localStorage.removeItem('ratchet.language') : localStorage.setItem('ratchet.language', lang), current)
    await checkpoint(page)
    await page.goto(location)
    await page.reload()
  }
}
