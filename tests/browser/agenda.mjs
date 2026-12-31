import assert from 'node:assert/strict'
import { base, checkpoint, state } from './fixture.mjs'

const uuid = n => '8038d66d-b689-4c62-9cec-' + String(n).padStart(12, '0')
const expected = { tenant: 'default', username: 'admin' }
const owner = { ...expected, role: 'admin', authenticated: true, radarEnabled: true, inboxAvailable: true, agendaAvailable: true }
const task = {
  id: uuid(2), kind: 'prepare', status: 'ready', title: 'Private <img data-probe src=x>', detail: 'Findings in progress',
  created: Date.now(), due: Date.now() + 3000, sources: [
    { chat: 'origin', text: 'Original request' }, { chat: 'other', text: 'Second private <a data-probe>note</a>' },
  ],
}
const upcoming = { ...task, id: uuid(3), kind: 'calendar', title: 'Team lunch', status: 'queued', sources: [] }

export async function checkAgenda(page) {
  const size = page.viewportSize()
  const origin = page.url()
  const language = await page.evaluate(() => localStorage.getItem('ratchet.language'))
  const calls = []
  const digest = []
  const learned = {
    id: uuid(41), topic: 'Birding <img data-probe>', query: 'birding', learned: true,
    status: 'watching', chat: 'other', source: 'Birds on mountain trails', created: 3,
    firstChat: 'origin', firstSource: 'Birds on the coast', firstCreated: 2,
    checked: 0, web: false, title: '', url: '', reason: '', seen: false, rated: 1, lastVote: 1,
  }
  const profile = { enabled: true, revision: uuid(101), items: [learned], webAvailable: true,
    scout: false, instant: false, hour: 19, zone: 'UTC', nextRun: 0 }
  const match = { ...learned, id: uuid(51), item: learned.id, opened: false, ignored: false, seen: true,
    site: 'news.ycombinator.com', title: 'Field guide', url: 'https://news.ycombinator.com/item?id=812',
    reason: 'Two conversations about birds', excerpt: '', alternatives: [], bundle: true, vote: 1, replies: [],
    matchedQuery: 'birding news', publishedAt: Date.now() - 60000 }
  const reminder = { ...upcoming, id: uuid(8), kind: 'remind', title: 'Send the brief' }
  let data = { semantic: true, mail: false, zone: 'UTC', linked: 1, calendar: 1, revision: uuid(1), entries: [task, upcoming, reminder] }
  let provider = 'codex', fail = false, hold, release, radarHold, releaseRadar
  const handler = async route => {
    const req = route.request().postDataJSON()
    const reply = data => route.fulfill({ json: { data } })
    if (req.op === 'me') return reply(owner)
    if (req.op === 'state') return reply({ ...state, config: { ...state.config, provider } })
    if (req.op === 'inbox') return reply({ messages: data.memory ? [match] : [], revision: uuid(100), passive: false })
    if (req.op === 'radar') {
      if (radarHold) {
        const delay = radarHold
        radarHold = undefined
        await delay
      }
      if (req.action === 'scout') {
        digest.push(req)
        Object.assign(profile, { scout: true, instant: req.instant, revision: uuid(102), nextRun: Date.now() + 1800000 })
      }
      return reply(profile)
    }
    if (req.op !== 'agenda') return route.fallback()
    calls.push(req)
    const result = data
    if (hold) {
      const delayed = hold
      hold = undefined
      await delayed
    }
    if (fail) return route.fulfill({ status: 409, json: {} })
    return reply(result)
  }
  const link = page.locator('#rail .inbox-link')
  const box = page.locator('#inbox')
  const modal = page.locator('#modal[open]')
  const button = name => page.locator('[data-agenda="' + name + '"]')
  const close = async () => {
    await page.keyboard.press('Escape')
    await modal.waitFor({ state: 'hidden' })
  }
  const fits = async node => assert.ok(await node.evaluate(root => [root, ...root.querySelectorAll('.agenda-feed,.agenda-entry,.agenda-pane')]
    .every(el => el.scrollWidth <= el.clientWidth + 1)))
  await page.route(base + '/api', handler)
  try {
    await page.evaluate(() => localStorage.setItem('ratchet.language', 'en'))
    await page.setViewportSize({ width: 1280, height: 900 })
    await checkpoint(page)
    await page.goto(base + '/?fixture=agenda#/chats/agenda-origin')
    await page.reload()
    await link.locator('b').waitFor()
    assert.equal(await link.locator('b').textContent(), '1')
    assert.ok(!(await page.locator('body').innerText()).includes(task.title))
    assert.deepEqual(calls.at(-1), { op: 'agenda', action: 'read', expected })
    await link.click()
    await box.locator('.agenda-entry').first().waitFor()
    assert.ok((await box.innerText()).includes(task.title))
    assert.deepEqual(await box.locator('.agenda-meta b').allTextContents(), ['Preparation', 'Calendar', 'Reminder'])
    await box.locator('.agenda-entry summary').first().click()
    assert.ok((await box.innerText()).includes(task.sources[1].text))
    assert.equal(await box.locator('[data-probe]').count(), 0)
    assert.deepEqual(await box.locator('.agenda-entry a').evaluateAll(nodes => nodes.map(n => n.hash)),
      ['#/chats/origin', '#/chats/other'])
    await fits(box)
    const writes = () => calls.filter(c => c.action !== 'read')
    const zone = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC')
    await button('settings').click()
    assert.match(await modal.innerText(), /12 times a day.*20 short messages.*up to 2 tasks.*up to 3 extra Codex requests per task/)
    await modal.locator('[name=mail]').check()
    await close()
    assert.equal(writes().length, 0)
    await button('settings').click()
    await modal.locator('[name=mail]').check()
    data = { ...data, zone, mail: true, revision: uuid(4) }
    await button('save').click()
    await modal.waitFor({ state: 'hidden' })
    assert.deepEqual(writes().at(-1), { op: 'agenda', expected, action: 'settings', semantic: true, mail: true, zone, revision: uuid(1) })

    await page.setViewportSize({ width: 320, height: 640 })
    await fits(box)
    await button('calendar').click()
    const file = buffer => modal.locator('input[type=file]').setInputFiles({ name: 'events.ics', mimeType: 'text/calendar', buffer })
    await file(Buffer.from('not a calendar'))
    await modal.getByText('Could not read this calendar.').waitFor()
    await file(Buffer.alloc(1048577))
    await modal.getByText('Could not read this calendar.').waitFor()
    const date = '20390101T090000Z'
    const event = 'svg data-probe Lunch'
    await file(Buffer.from(['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', 'UID:demo',
      'DTSTART:' + date, 'SUMMARY:<svg data-probe>Lunch', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n')))
    await button('replace').waitFor()
    await fits(modal)
    assert.equal(await modal.locator('[data-probe]').count(), 0)
    assert.ok((await modal.textContent()).includes(event))
    assert.equal(writes().length, 1)
    data = { ...data, revision: uuid(5), entries: [task, { ...upcoming, title: event }] }
    await button('replace').click()
    await modal.waitFor({ state: 'hidden' })
    const events = writes().at(-1).events
    const start = Date.UTC(2039, 0, 1, 9)
    assert.match(events[0].id, /^[0-9a-f]{32}$/)
    assert.deepEqual(writes().at(-1), { op: 'agenda', action: 'calendar', expected, revision: uuid(4),
      events: [{ title: event, id: events[0].id, start, end: start }] })

    data = { ...data, revision: uuid(6), entries: [{ ...task, status: 'done' }, upcoming] }
    await button('done').first().click()
    await button('more').waitFor()
    assert.deepEqual(writes().at(-1), { op: 'agenda', action: 'done', id: task.id, expected, revision: uuid(5) })
    assert.equal(await link.locator('b').textContent(), '')
    await button('more').click()
    await box.locator('[data-state=done] summary').click()
    await box.locator('[data-state=done] [data-agenda=dismiss]').click()
    await button('cancel').click()
    assert.equal(writes().length, 3)
    await box.locator('[data-state=done] [data-agenda=dismiss]').click()
    data = { ...data, revision: uuid(7), entries: [upcoming] }
    await button('erase').click()
    await modal.waitFor({ state: 'hidden' })
    assert.deepEqual(writes().at(-1), { op: 'agenda', action: 'dismiss', id: task.id, expected, revision: uuid(6) })

    await button('calendar').click()
    await button('remove').click()
    fail = true
    await button('erase').click()
    await box.locator('.agenda-tools [role=alert]').waitFor()
    assert.deepEqual(writes().at(-1), { op: 'agenda', action: 'calendar', events: [], expected, revision: uuid(7) })
    fail = false
    data = { ...data, paired: false }
    await button('retry').click()
    await button('settings').click()
    await modal.getByText('./ratchet codex').waitFor()
    await close()
    assert.equal(writes().length, 5)
    provider = 'mock'
    data = { ...data, linked: 0, semantic: false, mail: false, entries: [] }
    await page.evaluate(() => localStorage.setItem('ratchet.language', 'ru'))
    // Another tab switches to English while this one loads the Russian
    // dictionary. Completing the older request must not revert the choice.
    await page.route(base + '/locales/ru.json', async route => {
      await page.evaluate(() => localStorage.setItem('ratchet.language', 'en'))
      await route.fallback()
    }, { times: 1 })
    await checkpoint(page)
    await page.reload()
    await button('settings').click()
    assert.equal(await page.locator('html').getAttribute('lang'), 'ru')
    assert.equal(await page.evaluate(() => localStorage.getItem('ratchet.language')), 'en')
    await fits(modal)
    assert.ok(await modal.locator('[name=semantic]').isDisabled())
    assert.ok(await modal.locator('[name=mail]').isDisabled())
    await close()

    // Old servers never gain implicit memory consent. A planner and
    // a web alert grant require separate, independently verified saves.
    assert.equal(await button('interests').count(), 0)
    data = { ...data, memory: false, paired: true, revision: uuid(20) }
    provider = 'codex'
    await checkpoint(page)
    await page.reload()
    await button('interests').click()
    await button('learn').click()
    const memory = modal.locator('[name=memory]')
    assert.ok(await memory.isDisabled())
    await modal.locator('[name=semantic]').check()
    assert.ok(!await memory.isChecked())
    await memory.check()
    await modal.locator('[name=semantic]').uncheck()
    await modal.locator('[name=semantic]').check()
    assert.ok(await memory.isChecked())
    await close()
    assert.equal(writes().length, 5)
    await button('settings').click()
    assert.ok(!await memory.isChecked())
    await modal.locator('[name=semantic]').check()
    await memory.check()
    await fits(modal)
    data = { ...data, semantic: true, memory: true, revision: uuid(21) }
    await button('save').click()
    await modal.waitFor({ state: 'hidden' })
    assert.deepEqual(writes().at(-1), { op: 'agenda', expected, action: 'settings', semantic: true,
      memory: true, mail: false, zone, revision: uuid(20) })
    assert.equal(digest.length, 0)
    const panel = box.locator('#agenda-interests')
    await panel.locator('[data-topic]').click()
    await modal.locator('.radar-source').first().waitFor()
    assert.equal(await modal.locator('.radar-source').count(), 2)
    assert.equal(await modal.locator('[data-probe]').count(), 0)
    await close()
    await panel.locator('[data-digest]').click()
    const instant = modal.locator('[name=radar-mode][value=instant]')
    await instant.waitFor()
    assert.ok(await instant.isChecked())
    assert.ok(await modal.locator('#radar-hour').isHidden())
    for (const word of ['30 minutes', '7 days', 'Drom', 'shorter', 'news', 'From Hex'])
      assert.ok((await modal.innerText()).includes(word), word)
    await fits(modal)
    await modal.locator('[data-radar=cancel]').click()
    await close()
    await panel.locator('[data-digest]').click()
    await instant.waitFor()
    assert.equal(digest.length, 0)
    await modal.locator('[data-radar=confirm]').click()
    await modal.locator('[data-radar=stopScout]').waitFor()
    await close()
    assert.deepEqual(digest, [{ op: 'radar', expected, action: 'scout', revision: uuid(101),
      enabled: true, instant: true, hour: 19, zone: 'UTC' }])
    await panel.locator('time').waitFor()
    assert.ok((await panel.innerText()).includes('As soon as found'))
    await fits(box)
    await box.locator('article summary').click()
    assert.ok((await box.locator('article details').innerText()).includes(match.matchedQuery))
    assert.equal(await box.locator('.radar-pick time').getAttribute('datetime'), new Date(match.publishedAt).toISOString())
    assert.deepEqual(await box.locator('article a.deep-link').evaluateAll(nodes => nodes.map(n => n.hash)),
      ['#/chats/origin', '#/chats/other'])
    assert.equal(await box.locator('[data-probe]').count(), 0)
    // Close an in-flight disclosure. No late evidence may reappear, even
    // in the hidden DOM, and clicking a topic must never grant a search.
    await button('interests').click()
    radarHold = new Promise(resolve => { releaseRadar = resolve })
    const reading = page.waitForRequest(r => r.url() === base + '/api' && r.postDataJSON().op === 'radar')
    const loaded = page.waitForResponse(r => r.url() === base + '/api' && r.request().postDataJSON().op === 'radar')
    await button('interests').click()
    await reading
    await button('interests').click()
    releaseRadar()
    await loaded
    assert.ok(await panel.isHidden())
    assert.equal(await panel.textContent(), '')
    assert.equal(digest.length, 1)
    await button('interests').click()
    await panel.locator('[data-topic]').waitFor()
    await button('settings').click()
    await modal.locator('[name=semantic]').uncheck()
    assert.ok(await memory.isDisabled())
    assert.ok(!await memory.isChecked())
    data = { ...data, semantic: false, memory: false, revision: uuid(22) }
    profile.items = []
    await button('save').click()
    await modal.waitFor({ state: 'hidden' })
    assert.equal(writes().at(-1).memory, false)
    await panel.locator('[data-topic]').waitFor({ state: 'detached' })
    console.log('PASS  learned topics link to two source chats and web searches require separate consent')

    // Keep each sidecar grant distinct, even across collections of the same provider.
    const source = { service: 'drive', count: 13, id: uuid(70), enabled: true, checked: Date.now(), hint: 'a1bb1212' }
    const other = { ...source, id: uuid(71), count: 0, hint: '01234abc', checked: null }
    data = { ...data, connections: [source, other], revision: uuid(23) }
    await page.setViewportSize({ width: 320, height: 720 })
    await checkpoint(page)
    await page.reload()
    await button('connections').click()
    assert.match(await modal.innerText(), /Google Drive[\s\S]*a1bb1212[\s\S]*Last checked/)
    assert.match(await modal.innerText(), /Waiting for the first check/)
    await fits(modal)
    const previous = writes().length
    await button('add-source').click()
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
        writes: [], async writeText(text) { this.writes.push(text) },
      } })
    })
    for (const service of ['calendar', 'drive', 'github', 'manual']) {
      await modal.locator('[data-service="' + service + '"]').click()
      const command = './ratchet personal sync ' + (service === 'manual' ? 'setup' : 'connect ' + service)
      assert.equal(await modal.locator('.agenda-help').textContent(), command)
      assert.ok(await modal.getByRole('button', { name: 'Copy command' }).isVisible())
      await button('copy-command').click()
      assert.equal(await page.evaluate(() => navigator.clipboard.writes.at(-1)), command)
      if (service === 'drive') assert.match(await modal.innerText(), /metadata across Drive/)
      if (service === 'calendar') assert.match(await modal.innerText(), /events on calendars you own/)
      assert.equal(await modal.locator('input').count(), 0)
      await fits(modal)
      await button('pick-source').click()
    }
    await modal.locator('[data-service=calendar]').click()
    await page.evaluate(() => { navigator.clipboard.writeText = async () => { throw Error('Denied') } })
    await button('copy-command').click()
    assert.equal(await page.evaluate(() => window.getSelection()?.toString()), './ratchet personal sync connect calendar')
    await page.evaluate(() => { delete navigator.clipboard })
    await button('check-source').click()
    await modal.getByText('No new connection yet.').waitFor()
    assert.equal(writes().length, previous)
    const calendarLink = { ...other, id: uuid(72), hint: '122334ab', service: 'calendar' }
    data = { ...data, connections: [source, other, calendarLink], revision: uuid(30) }
    await button('check-source').click()
    await modal.locator('[data-source="' + calendarLink.id + '"]').waitFor()
    assert.match(await modal.innerText(), /Google Calendar/)
    await button('name-source').first().click()
    const rename = modal.locator('input[name=source-label]')
    await rename.fill('  ')
    assert.ok(await button('save-name').isDisabled())
    const label = 'Design <img data-probe>'
    await rename.fill(label)
    data = { ...data, connections: [{ ...source, label }, other, calendarLink], revision: uuid(23) }
    await button('save-name').click()
    await modal.waitFor({ state: 'hidden' })
    assert.deepEqual(writes().at(-1), { op: 'agenda', action: 'name-source', id: source.id, label, expected, revision: uuid(30) })
    await button('connections').click()
    assert.ok((await modal.innerText()).includes(label))
    assert.equal(await modal.locator('[data-probe]').count(), 0)
    await fits(modal)
    const named = writes().length
    await button('locate-source').first().click()
    assert.equal(await modal.locator('.agenda-help').textContent(), './ratchet personal sync locate ' + source.hint)
    assert.ok(!(await modal.locator('.agenda-help').innerText()).includes(label))
    await fits(modal)
    await button('sources').click()
    assert.equal(writes().length, named)
    await button('disconnect').first().click()
    await button('cancel').click()
    assert.equal(writes().length, named)
    await button('connections').click()
    await button('disconnect').first().click()
    data = { ...data, connections: [{ ...source, enabled: false }, other], revision: uuid(24) }
    await button('confirm-source').click()
    await modal.waitFor({ state: 'hidden' })
    assert.deepEqual(writes().at(-1), { op: 'agenda', action: 'disconnect', id: source.id, expected, revision: uuid(23) })
    await button('connections').click()
    assert.match(await modal.innerText(), /Stopped/)
    assert.equal(await button('disconnect').count(), 1)
    await button('erase-source').first().click()
    await fits(modal)
    data = { ...data, connections: [other], revision: uuid(25) }
    await button('confirm-source').click()
    await modal.waitFor({ state: 'hidden' })
    assert.deepEqual(writes().at(-1), { op: 'agenda', action: 'erase-source', id: source.id, expected, revision: uuid(24) })
    await button('connections').click()
    assert.ok(!(await modal.innerText()).includes(source.hint))
    await button('add-source').click()
    await modal.locator('[data-service=drive]').click()
    hold = new Promise(resolve => { release = resolve })
    const checking = page.waitForRequest(r => r.url() === base + '/api' && r.postDataJSON().op === 'agenda')
    await button('check-source').click()
    await checking
    await close()
    await button('settings').click()
    release()
    await modal.locator('[name=semantic]').waitFor()
    assert.equal(await modal.locator('[data-source]').count(), 0)
    await close()
    const beforeSetup = writes().length
    data = { ...data, connections: [], revision: uuid(31) }
    await checkpoint(page)
    await page.reload()
    await button('connections').click()
    assert.equal(await modal.locator('[data-service]').count(), 4)
    await fits(modal)
    await modal.locator('[data-service=github]').click()
    const connected = Array.from({ length: 6 }, (_, index) => ({
      ...source, service: 'drive', id: uuid(80 + index), label: 'x'.repeat(48),
    }))
    const now = Date.now()
    connected[0].health = { status: 'ok', seen: now, next: now + 900000 }
    connected[1].health = { status: 'blocked', seen: now, next: 0 }
    connected[2].health = { status: 'retry', seen: now, next: now + 300000 }
    connected[3].health = { status: 'ok', seen: now - 900000, next: now - 600000 }
    connected[4].enabled = false
    data = { ...data, connections: connected.slice(0, 1), revision: uuid(32) }
    await button('check-source').click()
    await modal.getByText('No new connection yet.').waitFor()
    await button('pick-source').click()
    await button('sources').click()
    assert.equal(await modal.locator('[data-source]').count(), 1)
    data = { ...data, connections: connected, revision: uuid(33) }
    await button('check-source').click()
    await modal.getByText('All six source slots are in use.').waitFor()
    assert.equal(await button('add-source').count(), 0)
    assert.equal(await button('name-source').count(), 6)
    assert.deepEqual(await modal.locator('.sync-report').evaluateAll(rows => rows.map(row => row.dataset.state)),
      ['ok', 'blocked', 'retry', 'late', 'stopped', 'waiting'])
    assert.equal(await button('connections').innerText(), 'Account sync · 2')
    assert.match(await modal.locator('[data-state=blocked]').innerText(), /authorize it again/)
    assert.match(await modal.locator('[data-state=late]').innerText(), /Check the sync process/)
    assert.equal(await modal.locator('[data-state=stopped] small').count(), 0)
    await fits(modal)
    for (const [index, hints] of [[0, 1], [1, 0], [4, 0]]) {
      await button('locate-source').nth(index).click()
      assert.equal(await modal.getByText(/preview sync at login/).count(), hints)
      assert.equal(await modal.locator('.agenda-help').innerText(), './ratchet personal sync locate ' + connected[index].hint)
      await fits(modal)
      await button('sources').click()
    }
    data = { ...data, connections: [connected[0]], revision: uuid(34) }
    await button('check-source').click()
    await modal.locator('[data-state=blocked]').waitFor({ state: 'detached' })
    assert.equal(await button('connections').innerText(), 'Account sync')
    await close()
    assert.equal(writes().length, beforeSetup)
    console.log('PASS  private sync grants show freshness, require confirmation and isolate removal')

    await checkpoint(page)
    // A delayed private read may not repopulate another page.
    hold = new Promise(resolve => { release = resolve })
    const response = page.waitForResponse(r => r.url() === base + '/api' && r.request().postDataJSON().op === 'agenda')
    const request = page.waitForRequest(r => r.url() === base + '/api' && r.postDataJSON().op === 'agenda')
    data = { ...data, entries: [task] }
    await page.reload()
    await request
    await page.evaluate(() => { location.hash = '#/chats/agenda-origin' })
    await box.waitFor({ state: 'detached' })
    release()
    await response
    assert.ok(!(await page.locator('body').innerText()).includes(task.title))
  } finally {
    release?.()
    releaseRadar?.()
    await page.unroute(base + '/api', handler)
    await page.setViewportSize(size)
    await page.evaluate(lang => lang === null ? localStorage.removeItem('ratchet.language') : localStorage.setItem('ratchet.language', lang), language)
    await checkpoint(page)
    await page.goto(origin)
    await page.reload()
  }
}
