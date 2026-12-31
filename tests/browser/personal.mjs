import assert from 'node:assert/strict'
import { base, checkpoint, requests } from './fixture.mjs'

// Only the personal endpoint is scripted. The application must never use
// a shared prompt, a conversation, or a model to learn from these votes.
export async function checkPersonal(page) {
  const size = page.viewportSize()
  const language = await page.evaluate(() => localStorage.getItem('ratchet.language'))
  const revision = n => 'fda004ee-65b8-4451-b7b3-' + String(n).padStart(12, '0')
  const profile = (n, order = [], counts = [[0, 0], [0, 0], [0, 0], [0, 0]]) =>
    ({ profile: { enabled: !!order.length, revision: revision(n), counts }, order })
  const initial = profile(1)
  const enabled = profile(2, [0, 1, 2, 3])
  const useful = profile(3, [2, 0, 1, 3], [[0, 0], [0, 0], [1, 0], [0, 0]])
  const less = profile(4, [2, 1, 3, 0], [[0, 1], [0, 0], [1, 0], [0, 0]])
  const erased = profile(5)
  const read = { op: 'personal', action: 'read' }
  const calls = []
  let answer = initial, pending, release
  const handler = async route => {
    const request = route.request()
    const req = request.postDataJSON()
    if (req.op !== 'personal') return route.fallback()
    assert.equal(request.method(), 'POST')
    const { expected, ...action } = req
    assert.deepEqual(expected, { tenant: 'default', username: 'admin' })
    calls.push(action)
    const data = answer
    const delay = pending
    pending = undefined
    if (delay) await delay
    if (!data) return route.fulfill({ status: 503, json: {} })
    return route.fulfill({ json: { data } })
  }
  const pause = async button => {
    pending = new Promise(resolve => { release = resolve })
    const sent = page.waitForRequest(r => r.url() === base + '/api' && r.postDataJSON().op === 'personal')
    await button.click()
    await sent
    await panel.locator('[aria-busy=true]').waitFor()
  }
  const trigger = page.locator('#view [data-act=personal]')
  const panel = page.locator('#modal[open]')
  const root = panel.locator('#personal')
  const preview = root.locator('[data-enable]')
  const reset = root.locator('[data-reset]')
  const vote = (index, kind) => root.locator('[data-item="' + index + '"] [data-vote="' + kind + '"]')
  const checkOrder = async result => {
    await root.locator('ol').waitFor()
    assert.deepEqual(await root.locator('[data-item]').evaluateAll(items => items.map(el => Number(el.dataset.item))),
      result.order)
  }
  const fits = async () => {
    assert.ok(await panel.evaluate(async el => {
      await Promise.all(el.getAnimations().map(anim => anim.finished))
      const box = el.getBoundingClientRect()
      return box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight &&
        [el, ...el.querySelectorAll('#personal, ol, li, .personal-controls, .personal-confirm')]
          .every(item => item.scrollWidth <= item.clientWidth + 1)
    }), 'personal prompts and controls must fit a 320px screen')
  }
  const close = async () => {
    await page.keyboard.press('Escape')
    await panel.waitFor({ state: 'hidden' })
  }

  await page.route(base + '/api', handler)
  try {
    await page.evaluate(() => localStorage.setItem('ratchet.language', 'en'))
    await page.goto(base + '/#/access')
    await checkpoint(page)
    await page.reload()
    await trigger.waitFor()
    const before = requests.length
    assert.deepEqual(calls, [])
    await trigger.click()
    await preview.waitFor()
    assert.equal(await root.locator('.personal-preview li').count(), 4)
    assert.equal(await root.locator('[data-vote],[data-copy],[data-reset]').count(), 0)
    assert.match(await root.innerText(), /Only your private votes/)
    await preview.evaluate(button => button.click())
    assert.deepEqual(calls, [read], 'opening the account and synthetic clicks cannot enable ranking')

    await page.setViewportSize({ width: 320, height: 610 })
    await fits()
    answer = enabled
    await preview.click()
    await checkOrder(enabled)
    await fits()
    assert.deepEqual(calls[1], { op: 'personal', action: 'enable', revision: revision(1) })
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
        writes: [], async writeText(text) { this.writes.push(text) },
      } })
    })
    const row = root.locator('[data-item="2"]')
    await row.locator('[data-copy]').click()
    assert.deepEqual(await page.evaluate(() => navigator.clipboard.writes), [await row.locator('p').textContent()])
    assert.equal(calls.length, 2)

    answer = useful
    await pause(vote(2, 'useful'))
    assert.equal(await root.locator('button:enabled').count(), 0)
    release()
    await root.locator('.personal-saved[data-item="2"]').waitFor()
    await checkOrder(useful)
    assert.equal(await vote(2, 'useful').locator('small').textContent(), '1')
    assert.ok(await vote(2, 'useful').evaluate(el => el === document.activeElement))
    assert.deepEqual(calls[2], { op: 'personal', action: 'vote', item: 2, useful: true, revision: revision(2) })

    // The vote committed, but its response was lost. Refresh reads exactly
    // once and the vote names the original prompt, not its new position.
    answer = null
    await vote(0, 'less').click()
    await root.getByRole('alert').waitFor()
    assert.equal(await root.locator('[data-vote]').count(), 0)
    answer = less
    await root.locator('[data-refresh]').click()
    await checkOrder(less)
    assert.equal(await vote(0, 'less').locator('small').textContent(), '1')
    assert.deepEqual(calls.slice(3), [
      { op: 'personal', action: 'vote', revision: revision(3), item: 0, useful: false }, read,
    ])

    await reset.click()
    await fits()
    await root.locator('[data-cancel]').click()
    await checkOrder(less)
    assert.equal(calls.length, 5)
    await reset.click()
    answer = erased
    await pause(root.locator('[data-confirm]'))
    await close()
    await trigger.click()
    await root.locator('[role=status]').waitFor()
    assert.equal(calls.length, 6, 'reopening waits for the pending reset')
    release()
    await preview.waitFor()
    assert.deepEqual(calls.slice(5), [{ op: 'personal', action: 'reset', revision: revision(4) }, read])
    assert.equal(await root.locator('[data-item]').count(), 0)
    await close()

    // A previous lookup arriving after a fresh read cannot resurrect erased votes.
    answer = useful
    await pause(trigger)
    await close()
    answer = erased
    await trigger.click()
    await preview.waitFor()
    const stale = page.waitForResponse(r => r.url() === base + '/api' && r.request().postDataJSON().op === 'personal')
    release()
    await (await stale).finished()
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    assert.ok(await preview.isVisible())
    assert.equal(await root.locator('[data-vote]').count(), 0)
    assert.deepEqual(calls.slice(7), [read, read])
    assert.deepEqual(requests.slice(before).filter(op => !['state', 'taskStatus', 'approval'].includes(op)), [])
    await close()
    console.log('PASS  personal suggestions need consent, preserve prompt IDs and never replay lost votes or stale results')
  } finally {
    release?.()
    await page.unroute(base + '/api', handler)
    await page.evaluate(value => {
      delete navigator.clipboard
      if (value === null) localStorage.removeItem('ratchet.language')
      else localStorage.setItem('ratchet.language', value)
    }, language)
    await page.setViewportSize(size)
  }
}
