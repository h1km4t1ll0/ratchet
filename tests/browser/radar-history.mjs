import assert from 'node:assert/strict'
import { base } from './fixture.mjs'

// A shared chat excerpt is only evidence. Nothing can be saved or sent to
// a browser until the owner explicitly picks an event from their preview.
export async function checkRadarHistory(page) {
  const expected = { tenant: 'default', username: 'admin' }
  const revision = n => '9426335e-3837-4ee3-864e-' + String(n).padStart(12, '0')
  const profile = (n, items = []) => ({
    revision: revision(n), enabled: true, historyAvailable: true, webAvailable: true, items,
    scout: true, zone: 'UTC', hour: 19, nextRun: 0,
  })
  const car = { event: '9007199254740993', chat: 'used-car', topic: 'Toyota Camry', query: 'camry до 2,5 млн ₽',
    source: 'Хочу Камри до 2,5 млн ₽ <img data-probe src=x>' }
  const second = { event: '7', chat: 'topic-b', topic: 'Jazz', query: 'jazz concert', source: 'A new show' }
  const selected = {
    ...car, id: revision(120), status: 'watching', created: 1, title: '', url: '', reason: '', seen: true, checked: 0,
    scout: true, web: true,
  }
  const origin = { op: 'radarHistory', expected, revision: revision(1), cursor: '' }
  const calls = []
  let account = profile(1), saved, pages = [], wait, release
  const handler = async route => {
    const req = route.request().postDataJSON()
    if (!['radar', 'radarHistory', 'radarFollow'].includes(req.op)) return route.fallback()
    assert.deepEqual(req.expected, expected)
    calls.push(req)
    const data = req.op === 'radar' ? account : req.op === 'radarHistory' ? pages.shift() : saved
    if (wait && req.op === 'radarHistory') {
      const delayed = wait
      wait = undefined
      await delayed
    }
    return route.fulfill(data ? { json: { data } } : { status: 409, json: {} })
  }
  const trigger = page.locator('#top [data-act=radar]')
  const panel = page.locator('#modal[open] #radar')
  const action = name => panel.locator('[data-radar=' + name + ']')
  const close = async () => {
    await page.keyboard.press('Escape')
    await panel.waitFor({ state: 'hidden' })
  }
  const fits = async () => assert.ok(await panel.evaluate(node =>
    [node, ...node.querySelectorAll('.radar-history,article,blockquote')].every(el => el.scrollWidth <= el.clientWidth + 1)))
  await page.route(base + '/api', handler)
  try {
    await trigger.click()
    await action('history').waitFor()
    await action('history').evaluate(el => el.click())
    assert.deepEqual(calls.map(r => r.op), ['radar'])
    pages = [{ items: [], cursor: '9007199254740994' }, { items: [car], cursor: '8' }]
    await action('history').click()
    await action('follow').waitFor()
    assert.deepEqual(calls.slice(1), [origin, { ...origin, cursor: '9007199254740994' }])
    const text = await panel.innerText()
    for (const word of [car.topic, car.query, car.source, 'workspace', 'browser']) assert.ok(text.includes(word), word)
    assert.equal(await panel.locator('[data-probe]').count(), 0)
    assert.equal(await panel.locator('a.radar-source').getAttribute('href'), '#/chats/' + car.chat)
    await fits()
    await action('follow').evaluate(el => el.click())
    await action('historyBack').click()
    await action('history').waitFor()
    assert.equal(await panel.locator('article').count(), 0)
    assert.ok(!calls.some(r => r.op === 'radarFollow'))
    // Five empty windows in one explicit review is the upper bound. Only
    // "Show older" may ask for the next window, with the original revision.
    const empty = ['100', '90', '80', '70', '60'].map(cursor => ({ cursor, items: [] }))
    pages = [...empty, { items: [{ ...car, event: '59' }], cursor: '58' }, { items: [second], cursor: '' }]
    const start = calls.length
    await action('history').click()
    await action('older').waitFor()
    assert.deepEqual(calls.slice(start).map(c => c.cursor), ['', '100', '90', '80', '70'])
    await action('older').click()
    await action('follow').waitFor()
    assert.deepEqual(calls.at(-1), { ...origin, cursor: '60' })
    await action('older').click()
    await action('follow').nth(1).waitFor()
    assert.deepEqual(calls.at(-1), { ...origin, cursor: '58' })
    assert.equal(await action('older').count(), 0)
    await fits()
    saved = profile(2, [selected])
    await action('follow').first().click()
    await panel.locator('.radar-followed').waitFor()
    assert.deepEqual(calls.at(-1), { op: 'radarFollow', expected, revision: revision(1), event: '59' })
    assert.equal(await action('follow').count(), 1)
    // An acknowledgement without the expected topic cannot be presented
    // as successful. The failed write is never replayed by Refresh.
    saved = profile(3, [selected])
    account = profile(2, [selected])
    await action('follow').click()
    await panel.locator('[role=alert]').waitFor()
    assert.deepEqual(calls.at(-1), { op: 'radarFollow', expected, revision: revision(2), event: second.event })
    await action('refresh').click()
    await action('history').waitFor()
    assert.equal(calls.at(-1).op, 'radar')
    assert.ok((await panel.innerText()).includes(car.topic))
    // The preview and all of its pending requests belong to one open
    // dialog. Leaving and returning must discard previous excerpts.
    pages = [{ items: [second], cursor: '6' }, { items: [], cursor: '' }]
    wait = new Promise(resolve => { release = resolve })
    const pending = page.waitForRequest(r => r.url() === base + '/api' && r.postDataJSON().op === 'radarHistory')
    await action('history').click()
    await pending
    await action('historyBack').click()
    await action('history').click()
    await panel.locator('.radar-history .radar-empty').waitFor()
    const old = page.waitForResponse(r => r.url() === base + '/api' && r.request().postDataJSON().op === 'radarHistory')
    release()
    await old
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    assert.equal(await action('follow').count(), 0)
    assert.ok(!(await panel.innerText()).includes(second.source))
    await action('historyBack').click()
    // Invalid chat IDs, malformed event IDs, cursor cycles and stale pages
    // fail closed. No broken links or partial cards remain.
    for (const invalid of [
      [{ items: [{ ...second, chat: 'other#account' }], cursor: '' }],
      [{ items: [{ ...second, event: '07' }], cursor: '' }],
      [{ items: [], cursor: '7' }, { items: [second], cursor: '7' }],
      [null],
    ]) {
      pages = invalid
      await action('history').click()
      await panel.locator('[role=alert]').waitFor()
      assert.equal(await panel.locator('article').count(), 0)
      await action('refresh').click()
    }
    await action('history').waitFor()
    account = { ...profile(4), scout: false }
    await action('refresh').click()
    await action('stopScout').waitFor({ state: 'hidden' })
    pages = [{ items: [car], cursor: '' }]
    await action('history').click()
    await action('follow').waitFor()
    assert.equal(await panel.locator('.radar-sharing').count(), 0)
    saved = { ...profile(5, [{ ...selected, scout: false, web: false }]), scout: false }
    await action('follow').click()
    await panel.locator('.radar-followed').waitFor()
    assert.deepEqual(calls.at(-1), { op: 'radarFollow', expected, revision: revision(4), event: car.event })
    await action('historyBack').click()
    await panel.locator('.radar-interest').waitFor()
    assert.ok((await panel.innerText()).includes(car.query))
    assert.equal(await panel.locator('.radar-history').count(), 0)
    assert.equal(calls.filter(r => r.op === 'radarFollow').length, 3)
    await close()
  } finally {
    release?.()
    await page.unroute(base + '/api', handler)
  }
}
