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
  const topic = {
    id: uuid(41), topic: 'Street photography', query: 'street photography', learned: true,
    status: 'watching', chat: 'other', source: 'I photograph architecture in the street.', created: now - 5400000,
    firstChat: 'origin', firstSource: 'Getting into photography <img data-probe>', firstCreated: now - 7200000,
    checked: now, web: false, title: '', url: '', reason: '', seen: false, rated: 1, lastVote: 1,
    activity: [
      { at: now, route: 'web', candidates: 6, matches: 0, query: 'street photography' },
      { at: now - 1800000, route: 'web', candidates: 4, matches: 1, query: 'street photography',
        matchedQuery: 'street photography news', title: 'Night walks <img data-probe>', site: 'example.org', reason: 'One new match' },
    ],
  }
  const profile = { enabled: true, revision: uuid(101), items: [topic, { ...topic, id: uuid(42), topic: 'Urban wildlife',
    query: 'urban wildlife', activity: [], firstSource: 'Urban walks', firstChat: 'park' }],
    webAvailable: true, scout: false, instant: false, hour: 19, zone: 'UTC', nextRun: 0 }
  const task = { id: uuid(7), kind: 'prepare', status: 'queued', title: 'Prepare a kit', detail: '', due: now,
    priority: 'high', goal: 'Keep it light', created: now, sources: [{ chat: 'origin', text: 'Walking with a camera' }],
    steps: [{ title: 'List equipment', result: 'A camera and a strap' }, { title: 'Check the weight' }] }
  const agenda = { semantic: true, mail: false, memory: true, zone: 'UTC', linked: 0, calendar: 0,
    revision: uuid(99), entries: [task] }
  let hold, release, delay, requested
  const actions = []
  const handler = async route => {
    const req = route.request().postDataJSON()
    const reply = data => route.fulfill({ json: { data } })
    if (req.op === 'me') return reply(owner)
    if (req.op === 'state') return reply({ ...state, config: { ...state.config, provider: 'codex' } })
    if (req.op === 'inbox') return reply({ messages: [], revision: uuid(100), passive: false })
    if (req.op === 'radar') {
      if (req.action === 'brain') {
        assert.deepEqual(req.expected, expected)
        if (hold) { requested(); await hold }
      }
      return reply(profile)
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
  const go = () => page.locator('#rail [data-id=brain]').click()
  const fits = () => brain.evaluate(el => [el, ...el.querySelectorAll('.brain-map,.brain-log,.brain-focus')].every(e => e.scrollWidth <= e.clientWidth + 1))
  await page.route(base + '/api', handler)
  try {
    await page.evaluate(() => localStorage.setItem('ratchet.language', 'en'))
    await page.setViewportSize({ width: 1280, height: 900 })
    await checkpoint(page)
    await page.goto(base + '/?fixture=brain#/chats/brain-origin')
    await page.reload()
    await go()
    await brain.locator('.brain-map').waitFor()
    assert.equal(new URL(page.url()).hash, '#/brain')
    assert.deepEqual(await brain.locator('.brain-map a').evaluateAll(nodes => nodes.map(n => n.hash)), ['#/chats/origin', '#/chats/other'])
    assert(await fits())
    await brain.locator('[data-node="' + uuid(42) + '"]').click()
    assert.equal(await brain.locator('.brain-map a').first().getAttribute('href'), '#/chats/park')
    await brain.locator('[data-node="' + uuid(41) + '"]').click()
    await page.setViewportSize({ width: 320, height: 820 })
    assert(await fits())
    await brain.locator('[data-brain=log]').click()
    assert.equal(await brain.locator('.brain-log details').count(), 2)
    await brain.locator('.brain-log summary').last().click()
    assert((await brain.innerText()).includes('street photography news'))
    assert.equal(await brain.locator('[data-probe]').count(), 0)
    assert(await fits())
    await brain.locator('[data-brain=map]').click()
    await brain.locator('[data-act=radar]').first().click()
    await page.locator('#modal[open] #radar').waitFor()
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
    assert(!(await page.locator('body').innerText()).includes(topic.source))
    console.log('PASS  private memory links, activity, late navigation and resumable preparation')
  } finally {
    release?.()
    await page.unroute(base + '/api', handler)
    await page.setViewportSize(size)
    await page.evaluate(value => value === null ? localStorage.removeItem('ratchet.language') : localStorage.setItem('ratchet.language', value), language)
    await page.goto(origin)
    await page.reload()
  }
}
