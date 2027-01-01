import assert from 'node:assert/strict'
import { base, checkpoint, state } from './fixture.mjs'

const uuid = n => '7000abcd-b689-4c62-9cec-' + String(n).padStart(12, '0')
const expected = { tenant: 'default', username: 'admin' }
const owner = { ...expected, role: 'admin', authenticated: true, radarEnabled: true, inboxAvailable: true, agendaAvailable: true }

export async function checkBrain(page) {
  const size = page.viewportSize()
  const origin = page.url()
  const language = await page.evaluate(() => localStorage.getItem('ratchet.language'))
  const now = Date.now()
  const ranking = { semantic: 3, pairwise: -2, context: 1, explore: 0, pairs: 4, votes: 5 }
  const topic = {
    id: uuid(41), topic: 'Street photography', query: 'street photography', learned: true,
    status: 'watching', chat: 'other', source: 'I photograph architecture in the street.', created: now - 5400000,
    firstChat: 'origin', firstSource: 'Getting into photography <img data-probe>', firstCreated: now - 7200000,
    checked: now, web: false, title: '', url: '', reason: '', seen: false, rated: 1, lastVote: 1,
    activity: [
      { at: now, route: 'web', candidates: 6, hidden: 2, matches: 0, query: 'street photography' },
      { at: now - 1800000, route: 'web', candidates: 4, matches: 1, query: 'street photography',
        ranking, matchedQuery: 'street photography news', title: 'Night walks <img data-probe>', site: 'example.org', reason: 'One new match' },
    ],
  }
  const paused = { ...topic, id: uuid(42), topic: 'Urban wildlife', query: 'urban wildlife', activity: [],
    source: 'Watching foxes.', firstSource: 'Urban walks', firstChat: 'park', intentPaused: true,
    intentReason: 'purchased', intentChat: 'later', intentAt: now - 9000,
    intentSource: 'I already bought  Urban wildlife <img data-probe>.', web: true, scout: false, nextRun: 0 }
  const noticed = { ...topic, id: uuid(43), status: 'noticed', learned: false, topic: 'Birds', query: 'birds',
    activity: [], source: 'Birdwatching', firstSource: undefined, firstChat: undefined, firstCreated: undefined }
  const profile = { enabled: true, rankRatings: true, revision: uuid(101), items: [topic, paused, noticed],
    webAvailable: true, scout: false, instant: false, hour: 19, zone: 'UTC', nextRun: 0 }
  const task = { id: uuid(7), kind: 'prepare', status: 'queued', title: 'Prepare a kit', detail: '', due: now,
    priority: 'high', goal: 'Keep it light', created: now, sources: [{ chat: 'origin', text: 'Walking with a camera' }],
    steps: [{ title: 'List equipment', result: 'A camera and a strap' }, { title: 'Check the weight' }] }
  const agenda = { semantic: true, mail: false, memory: true, zone: 'UTC', linked: 0, calendar: 0,
    revision: uuid(99), entries: [task] }
  let hold, release, delay, requested
  const actions = [], writes = [], toggles = []
  const deliveries = []
  let session = owner, reads = 0, invalidReceipt, radarItems
  const word = 'Объектив42', shortWord = '夜景', longWord = '𐐀'.repeat(32)
  const privateTerms = [word, shortWord, longWord, 'किताब', 'Café', paused.intentSource]
  const staysPrivate = async () => {
    const storage = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage, decodeURI(location.href)]))
    for (const term of privateTerms) assert(!storage.includes(term))
  }
  const handler = async route => {
    const req = route.request().postDataJSON()
    const reply = data => route.fulfill({ json: { data } })
    if (req.op !== 'radar' || req.action !== 'preference') {
      for (const term of privateTerms) assert(!JSON.stringify(req).includes(term))
    }
    if (req.op === 'me') return reply(await session)
    if (req.op === 'state') return reply({ ...state, config: { ...state.config, provider: 'codex' } })
    if (req.op === 'inbox') return reply({ messages: deliveries, revision: uuid(100), passive: false })
    if (req.op === 'radar') {
      if (req.action === 'brain') {
        reads++
        assert.deepEqual(req, { op: 'radar', action: 'brain', expected })
        if (hold) { requested(); await hold }
        return reply(profile)
      }
      // Only a Brain read carries activity. A write returns an ordinary Radar snapshot.
      const snapshot = () => ({ ...profile, items: profile.items.map(({ activity, ...row }) => row) })
      if (req.action === 'read') {
        assert.deepEqual(req, { op: 'radar', action: 'read', expected })
        const result = snapshot()
        if (radarItems) result.items = radarItems.map(({ activity, ...row }) => row)
        return reply(result)
      }
      if (req.action === 'rankRatings') {
        toggles.push(req)
        assert.deepEqual(req, { op: 'radar', action: 'rankRatings', expected,
          enabled: !profile.rankRatings, revision: profile.revision })
        if (invalidReceipt) {
          const result = snapshot()
          result.rankRatings = req.enabled
          if (!invalidReceipt.stale) result.revision = uuid(250)
          Object.assign(result.items[1], invalidReceipt.changes)
          return reply(result)
        }
        profile.revision = uuid(301 + toggles.length)
        profile.rankRatings = req.enabled
        profile.webAvailable = !profile.webAvailable // A health probe may change independently.
        return reply(snapshot())
      }
      assert.equal(req.action, 'preference')
      writes.push(req)
      const row = profile.items.find(i => i.id === req.item)
      if (invalidReceipt) {
        const response = snapshot()
        if (!invalidReceipt.stale) response.revision = uuid(250)
        const item = response.items.find(i => i.id === req.item)
        item.preference = req.preference
        Object.assign(item, invalidReceipt.changes)
        return reply(response)
      }
      if (req.preference) row.preference = req.preference
      else delete row.preference
      profile.revision = uuid(101 + writes.length)
      return reply(snapshot())
    }
    if (req.op !== 'agenda') return route.fallback()
    if (req.action !== 'read') {
      assert.equal(req.id, task.id)
      assert.deepEqual(req.expected, expected)
      assert.equal(req.revision, agenda.revision)
      actions.push(req.action)
      task.status = req.action === 'pause' ? 'paused' : 'queued'
      agenda.revision = uuid(99 + actions.length)
    }
    return reply(agenda)
  }
  const brain = page.locator('#brain')
  const checkSummaries = async () => {
    const rows = await brain.locator('.brain-log summary').evaluateAll(summaries => summaries.map(summary => {
      const signal = summary.querySelector('.brain-signal').getBoundingClientRect()
      const label = summary.querySelector(':scope > div').getBoundingClientRect()
      const arrows = summary.querySelectorAll(':scope > svg')
      const arrow = arrows[0].getBoundingClientRect()
      return {
        layout: getComputedStyle(summary).display,
        marker: getComputedStyle(summary, '::after').content,
        arrows: arrows.length,
        fits: signal.right <= label.left && label.width > 0 && label.right <= arrow.left &&
          arrow.width > 0 && arrow.right <= summary.getBoundingClientRect().right,
      }
    }))
    assert.equal(rows.length, 2)
    for (const row of rows) assert.deepEqual(row, { layout: 'flex', marker: 'none', arrows: 1, fits: true })
  }
  const go = () => page.locator('#rail [data-id=brain]').click()
  const fits = () => brain.evaluate(el => [el, ...el.querySelectorAll('.brain-map,.brain-log,.brain-focus,.brain-rule,.brain-options,.brain-pause')]
    .every(e => e.scrollWidth <= e.clientWidth + 1))
  const review = brain.getByRole('button', { name: 'Review pause' })
  const checkPause = async () => {
    assert.equal(await review.getAttribute('data-topic'), paused.id)
    assert.equal(await review.getAttribute('data-act'), 'radar')
    assert(await review.evaluate(el => el.hasAttribute('data-review-pause')))
    assert.equal((await brain.locator('.brain-core span').innerText()).trim(), 'Already purchased')
    assert.equal(await brain.locator('.brain-pause bdi').textContent(), paused.query)
    assert.equal(await brain.locator('.brain-pause blockquote').textContent(), paused.intentSource)
    assert.equal(await brain.locator('.brain-pause time').getAttribute('datetime'), new Date(paused.intentAt).toISOString())
    assert.equal(await brain.locator('[data-probe]').count(), 0)
    assert(await fits())
    await staysPrivate()
  }
  const rule = name => brain.locator('[data-rule=' + name + ']')
  const field = brain.locator('#brain-term')
  const toggle = brain.getByRole('switch', { name: 'Use my ratings to rank results' })
  const toggleRanking = async () => {
    const before = toggles.length
    await toggle.click()
    await brain.locator('.brain-shell:not([aria-busy])').waitFor()
    assert.equal(toggles.length, before + 1)
    if (invalidReceipt) {
      await brain.locator('[role=alert]').waitFor()
      assert.equal(await toggle.count(), 0)
    } else {
      assert.equal(await toggle.getAttribute('aria-checked'), String(profile.rankRatings))
      assert(await toggle.evaluate(el => document.activeElement === el))
      assert(await fits())
    }
    await staysPrivate()
  }
  const saved = brain.locator('.brain-saved')
  const mode = value => brain.locator('input[name=brain-mode][value=' + value + ']')
  const change = async (item, preference) => {
    const revision = profile.revision, before = writes.length
    await rule(preference ? 'save' : 'remove').click()
    await brain.locator('.brain-shell:not([aria-busy])').waitFor()
    assert.deepEqual(writes.slice(before), [{ op: 'radar', action: 'preference', item: item.id, expected, revision, preference }])
    if (invalidReceipt) {
      await brain.locator('[role=alert]').waitFor()
      assert.equal(await brain.locator('.brain-map').count(), 0)
      return
    }
    assert.equal(await brain.locator('[data-node][aria-pressed=true]').getAttribute('data-node'), item.id)
    if (preference) assert.equal(await saved.locator('bdi').innerText(), preference.term)
    else assert.equal(await saved.count(), 0)
    await staysPrivate()
    assert(await fits())
  }
  await page.route(base + '/api', handler)
  try {
    await page.evaluate(() => localStorage.setItem('ratchet.language', 'en'))
    await page.setViewportSize({ width: 1280, height: 900 })
    await checkpoint(page)
    // A direct route is mounted before the initial session lock is removed.
    session = new Promise(resolve => { release = resolve })
    const checking = page.waitForRequest(req => req.url() === base + '/api' && req.postDataJSON().op === 'me')
    await page.goto(base + '/?fixture=direct#/brain', { waitUntil: 'domcontentloaded' })
    await checking
    assert.equal(await page.locator('body.locked').count(), 1)
    assert.equal(await brain.count(), 0)
    assert.equal(reads, 0)
    release(owner)
    session = owner
    await brain.locator('.brain-map').waitFor()
    assert.equal(reads, 1)
    await page.reload()
    await brain.locator('.brain-map').waitFor()
    assert.equal(reads, 2)
    assert.equal(await brain.locator('[data-node][aria-pressed=true]').getAttribute('data-node'), topic.id)
    await staysPrivate()
    await page.evaluate(() => document.body.classList.add('locked'))
    assert.equal(await brain.locator('.brain-shell').textContent(), '')
    await checkpoint(page)
    await page.goto(base + '/?fixture=brain#/chats/brain-origin')
    await page.reload()
    // A watch can have more recent checks than the one the user opened.
    const hit = topic.activity[1]
    const message = { id: uuid(80), item: topic.id, chat: topic.chat, source: topic.source, topic: topic.topic,
      created: hit.at, title: hit.title, site: hit.site, query: hit.query, reason: hit.reason, excerpt: '',
      url: 'https://example.org/street', seen: true, opened: true, vote: 1, ignored: false,
      bundle: false, alternatives: [], replies: [] }
    const trace = async () => {
      await page.goto(base + '/?fixture=brain#/inbox')
      await page.reload()
      await page.locator('#inbox article summary').last().click()
      await page.locator('[data-inbox=trace]').click()
      await brain.locator('.brain-shell:not([aria-busy])').waitFor()
      assert.equal(new URL(page.url()).hash, '#/brain')
      await staysPrivate()
    }
    // Playwright normally disables the back/forward cache. Reproduce its
    // persisted events and require a fresh read before checking the view.
    const restore = async () => {
      const before = reads
      await page.evaluate(() => {
        window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }))
        window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
      })
      await brain.locator('.brain-shell:not([aria-busy])').waitFor()
      assert.equal(reads, before + 1)
      await staysPrivate()
    }
    privateTerms.push(hit.title, topic.id, message.id)
    deliveries.push(message)
    await page.setViewportSize({ width: 340, height: 720 })
    await trace()
    const opened = brain.locator('.brain-log details[open]')
    assert.equal(await opened.count(), 1)
    assert((await opened.innerText()).includes(hit.title))
    assert.equal(await opened.locator('[data-probe]').count(), 0)
    assert(await fits())
    await checkSummaries()
    await restore()
    assert.equal(await brain.locator('.brain-log details').count(), 2)
    await brain.locator('.brain-log summary').last().click()
    assert((await opened.innerText()).includes(hit.title))
    await opened.locator('[data-jump]').click()
    assert.equal(await brain.locator('[data-node][aria-pressed=true]').getAttribute('data-node'), topic.id)
    // The topic can disappear after opening the map or while Radar is open.
    // Neither a retry nor the automatic Brain read on close may choose a sibling.
    const radar = page.locator('#modal[open] #radar')
    const missingTopic = async () => {
      await radar.getByRole('alert').waitFor()
      assert.equal(await radar.getByRole('alert').innerText(), 'Item not found')
      assert.equal(await radar.locator('.radar-map, .radar-topics, .radar-confirm').count(), 0)
      assert.deepEqual(await radar.locator('button').allInnerTexts(), ['Refresh'])
    }
    radarItems = [paused, noticed]
    await brain.locator('.brain-focus footer [data-act=radar]').click()
    await missingTopic()
    radarItems = [paused, topic, noticed]
    await radar.locator('[data-radar=refresh]').click()
    await radar.locator('.radar-map').waitFor()
    assert.equal(await radar.locator('[data-radar=topic][aria-pressed=true]').getAttribute('data-item'), topic.id)
    const originals = profile.items
    profile.items = radarItems = [paused, noticed]
    await radar.locator('[data-radar=refresh]').click()
    await missingTopic()
    await page.keyboard.press('Escape')
    await brain.getByText('Item not found').waitFor()
    assert.equal(await brain.locator('.brain-map, .brain-rule').count(), 0)
    await brain.getByRole('button', { name: 'Activity log' }).click()
    await brain.locator('[data-brain=map]').waitFor()
    profile.items = originals
    radarItems = undefined
    await staysPrivate()
    for (const bad of [{ created: hit.at - 1 }, { site: 'not-this-site.example' }]) {
      deliveries[0] = { ...message, ...bad }
      await trace()
      await brain.getByText('This search is no longer in the activity log.').waitFor()
      assert.equal(await opened.count(), 0)
      assert.equal(await brain.locator('.brain-map').count(), 0)
    }
    deliveries[0] = message
    profile.items = [paused, noticed]
    await trace()
    const expired = brain.getByText('This search is no longer in the activity log.')
    await expired.waitFor()
    await restore()
    assert.equal(await brain.locator('.brain-map, .brain-rule, .brain-log').count(), 0)
    assert(await expired.isVisible())
    assert(!(await brain.innerText()).includes(paused.topic))
    await brain.getByRole('button', { name: 'Activity log' }).click()
    await brain.locator('[data-brain=log][aria-pressed=true]').waitFor()
    profile.items = originals
    deliveries.length = 0
    privateTerms.splice(-3)
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.goto(base + '/?fixture=brain#/chats/brain-origin')
    await page.reload()
    console.log('PASS  private inbox opens the exact search in Brain and refuses stale or conflicting matches')
    await go()
    await brain.locator('.brain-map').waitFor()
    assert.equal(new URL(page.url()).hash, '#/brain')
    assert.deepEqual(await brain.locator('.brain-map a').evaluateAll(nodes => nodes.map(n => n.hash)), ['#/chats/origin', '#/chats/other'])
    assert(await fits())
    await brain.locator('[data-brain=log]').click()
    await checkSummaries()
    await brain.locator('[data-brain=map]').click()
    await brain.locator('[data-node="' + noticed.id + '"]').click()
    assert.equal(await brain.locator('.brain-rule').count(), 0)
    await brain.locator('[data-node="' + paused.id + '"]').click()
    assert.equal(await brain.locator('.brain-map a').first().getAttribute('href'), '#/chats/park')
    assert.equal(await brain.locator('.brain-hold').getAttribute('href'), '#/chats/later')
    await checkPause()
    await rule('edit').click()
    await field.fill(shortWord)
    assert.equal(await toggle.getAttribute('aria-checked'), 'true')
    await toggleRanking()
    assert.equal(profile.rankRatings, false)
    assert.equal(await field.inputValue(), shortWord)
    await mode('hide').check()
    await change(paused, { mode: 'hide', term: shortWord })
    await checkPause()
    await brain.locator('[data-node="' + topic.id + '"]').click()
    assert.equal(await saved.count(), 0)
    await rule('edit').click()
    assert(await mode('boost').isChecked())
    assert.equal(await field.getAttribute('autocomplete'), 'off')
    for (const invalid of ['𐐀', '雪'.repeat(33), 'blue sky', 'word!', 'a😀', '<img data-probe>']) {
      await field.fill(invalid)
      await rule('save').click()
      assert.equal(await field.getAttribute('aria-invalid'), 'true')
    }
    await field.fill('  ' + word + '  ')
    assert.equal(await field.getAttribute('aria-invalid'), null)
    assert.equal(writes.length, 1)
    assert(await fits())
    await change(topic, { mode: 'boost', term: word })
    await rule('edit').click()
    assert.equal(await field.inputValue(), word)
    await field.fill('cancelled')
    await rule('cancel').click()
    assert.equal(await saved.locator('bdi').innerText(), word)
    assert.equal(writes.length, 2)
    await page.setViewportSize({ width: 320, height: 820 })
    await rule('edit').click()
    await mode('lower').check()
    assert(await fits())
    await field.fill('किताब')
    await change(topic, { mode: 'lower', term: 'किताब' })
    await rule('edit').click()
    await field.fill('Cafe\u0301')
    await change(topic, { mode: 'lower', term: 'Café' })
    await rule('edit').click()
    await field.fill(longWord)
    await change(topic, { mode: 'lower', term: longWord })
    await rule('edit').click()
    assert(await mode('lower').isChecked())
    await rule('cancel').click()
    await change(topic, null)
    await brain.locator('[data-brain=log]').click()
    assert.equal(await brain.locator('.brain-log details').count(), 2)
    await brain.locator('.brain-log summary').first().click()
    await checkSummaries()
    assert.equal(await brain.locator('.brain-log details[open] .brain-hidden b').innerText(), '2')
    await brain.locator('.brain-log summary').last().click()
    assert((await brain.innerText()).includes('street photography news'))
    const details = brain.locator('.brain-log details[open] .brain-ranking')
    assert.deepEqual(await details.locator('dd').allTextContents(), ['+3', '-2', '+1', '0', '5', '4'])
    assert.equal(await toggle.getAttribute('aria-checked'), 'false')
    await toggleRanking()
    assert.equal(profile.rankRatings, true)
    assert.equal(await details.locator('[data-rank=pairs] dd').innerText(), '4')
    assert(!(await brain.innerText()).includes(shortWord))
    assert.equal(await brain.locator('[data-probe]').count(), 0)
    assert(await fits())
    await brain.locator('[data-brain=map]').click()
    for (invalidReceipt of [{ stale: true }, { changes: { query: 'expanded' } }, { changes: { web: true } }]) {
      await rule('edit').click()
      await field.fill(word)
      await change(topic, { mode: 'boost', term: word })
      await brain.locator('[data-brain=refresh]').click()
      await rule('edit').waitFor()
      assert.equal(await saved.count(), 0)
    }
    for (invalidReceipt of [{ stale: true }, { changes: { web: false } }, { changes: { preference: null } },
      { changes: { intentAt: paused.intentAt + 1 } }]) {
      await toggleRanking()
      await brain.locator('[data-brain=refresh]').click()
      await toggle.waitFor()
    }
    invalidReceipt = undefined
    for (const invalid of [{ preference: { mode: 'hide', term: '<img data-probe>' } },
      { activity: [{ ...topic.activity[0], matches: 1, hidden: 6 }] },
      { activity: [{ ...topic.activity[0], ranking }] },
      ...[{ votes: 3 }, { pairs: -1 }, { context: 7 }, { explore: 2 }, { semantic: '<img data-probe>' },
        { user: 'private' }].map(bad => ({ activity: [{ ...topic.activity[1], ranking: { ...ranking, ...bad } }] }))]) {
      profile.items[0] = { ...topic, ...invalid }
      await brain.locator('[data-brain=refresh]').click()
      await brain.locator('[role=alert]').waitFor()
      assert.equal(await brain.locator('.brain-map, [data-probe]').count(), 0)
    }
    profile.items[0] = topic
    profile.rankRatings = 'false'
    await brain.locator('[data-brain=refresh]').click()
    await brain.locator('[role=alert]').waitFor()
    delete profile.rankRatings
    await brain.locator('[data-brain=refresh]').click()
    await brain.locator('.brain-map').waitFor()
    assert.equal(await toggle.count(), 0)
    profile.rankRatings = true
    await brain.locator('[data-brain=refresh]').click()
    await brain.locator('[data-node="' + paused.id + '"]').click()
    assert.equal(await saved.locator('bdi').innerText(), shortWord)
    await checkPause()
    const noSource = { ...paused, intentReason: undefined, intentSource: undefined, intentChat: undefined, intentAt: undefined }
    const refreshPaused = async item => {
      profile.items[1] = item
      await brain.locator('[data-brain=refresh]').click()
      await brain.locator('.brain-shell:not([aria-busy]) [data-review-pause]').waitFor()
    }
    await refreshPaused(noSource)
    assert((await brain.innerText()).includes('Source no longer available'))
    assert.equal(await brain.locator('.brain-hold, .brain-pause blockquote, .brain-pause time').count(), 0)
    await refreshPaused({ ...noSource, intentReason: 'postponed', intentSource: paused.intentSource, intentChat: paused.intentChat })
    assert((await brain.innerText()).includes('Purchase postponed'))
    assert.equal(await brain.locator('.brain-pause time').count(), 0)
    await refreshPaused(paused)
    await review.evaluate((button, id) => { button.dataset.topic = id }, topic.id)
    await review.click()
    assert.equal(await radar.count(), 0)
    await refreshPaused(paused)
    // A vanished or resumed topic must never select the first remaining topic.
    for (radarItems of [[topic, noticed], [topic, { ...noSource, intentPaused: false }, noticed]]) {
      await review.click()
      await radar.locator('[role=alert]').waitFor()
      assert.equal(await radar.locator('.radar-interest, .radar-confirm').count(), 0)
      await page.keyboard.press('Escape')
      await radar.waitFor({ state: 'detached' })
    }
    // A fresh decision in another chat supersedes the older Brain snapshot.
    radarItems = [topic, { ...paused, intentReason: 'budget', intentSource: 'My budget changed.' }, noticed]
    await review.click()
    await radar.getByRole('button', { name: 'Keep paused' }).waitFor()
    assert((await radar.innerText()).includes('Budget changed'))
    assert.equal(await radar.locator('blockquote').textContent(), 'My budget changed.')
    assert.equal(await radar.locator('.radar-query').textContent(), paused.query)
    await radar.getByRole('button', { name: 'Keep paused' }).click()
    assert.equal(await radar.locator('.radar-interest bdi').innerText(), shortWord)
    radarItems = undefined
    await page.keyboard.press('Escape')
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.locator('#rail .inbox-link').click()
    const entry = page.locator('#inbox .agenda-entry')
    await entry.locator('summary').click()
    assert((await entry.innerText()).includes(task.steps[0].result))
    await entry.locator('[data-agenda=pause]').click()
    await entry.locator('[data-agenda=resume]').click()
    await entry.locator('[data-agenda=pause]').waitFor()
    assert.deepEqual(actions, ['pause', 'resume'])
    delay = new Promise(resolve => { requested = resolve })
    hold = new Promise(resolve => { release = resolve })
    await go()
    await delay
    await page.locator('#rail .inbox-link').click()
    await brain.waitFor({ state: 'detached' })
    release()
    await entry.waitFor()
    const inbox = await page.locator('body').innerText()
    assert(!inbox.includes(topic.source) && !inbox.includes(shortWord))
    hold = undefined
    const before = reads
    session = { ...owner, username: 'reader', role: 'viewer' }
    await checkpoint(page)
    await page.goto(base + '/?fixture=reader#/brain')
    await page.locator('body:not(.locked) #top').waitFor()
    assert.equal(await page.locator('#brain, #rail [data-id=brain]').count(), 0)
    assert.equal(reads, before)
    await staysPrivate()
    console.log('PASS  private ranking switch, title rules, evidence, activity, late navigation and resumable preparation')
  } finally {
    release?.()
    await page.unroute(base + '/api', handler)
    await page.setViewportSize(size)
    await page.evaluate(value => value === null ? localStorage.removeItem('ratchet.language') : localStorage.setItem('ratchet.language', value), language)
    await page.goto(origin)
    await page.reload()
  }
}
