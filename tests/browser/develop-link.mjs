import assert from 'node:assert/strict'
import { base } from './fixture.mjs'

export async function checkMissionLink(page, fixture, restored, { key, note, saved, read }) {
  const { id, info, reads, changes, close, dialog, reload, ready } = fixture
  const before = reads.length, actions = changes.length
  const copy = dialog.getByRole('button', { name: 'Copy link', exact: true })
  await dialog.locator('.develop-scope summary').click()
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writes: [], async writeText(text) { this.writes.push(text) },
    } })
  })
  let url
  try {
    await copy.evaluate(el => el.click())
    await copy.press('Enter')
    const writes = await page.evaluate(() => navigator.clipboard.writes)
    assert.equal(writes.length, 1)
    url = writes[0]
    assert.equal(new URL(url).origin, base)
    assert.equal(new URL(url).search, '')
    assert.ok(new URL(url).hash.startsWith('#/chats/' + id + '/hex/'))
    assert.match(url.split('/hex/')[1], /^[a-f0-9]{64}$/)
    for (const secret of [restored.run, restored.restoredFrom, restored.goal, restored.files[0], info.token])
      assert.ok(!url.includes(secret))
    await page.evaluate(() => { navigator.clipboard.writeText = async () => { throw Error('Denied') } })
    await copy.click()
    await page.waitForFunction(value => getSelection().toString() === value, url)
    await fixture.fits()
  } finally {
    await page.evaluate(() => { delete navigator.clipboard })
  }
  await close()
  assert.equal(reads.length, before)
  // Simulate reopening after losing all tab state. The link only identifies
  // the expected mission. No status call until the user asks for it.
  await page.evaluate(k => sessionStorage.removeItem(k), key)
  const follow = async () => {
    await page.goto(url)
    const prompt = page.locator('#modal[open]')
    await prompt.getByRole('button', { name: 'Show progress', exact: true }).waitFor()
    return prompt.getByRole('button', { name: 'Show progress', exact: true })
  }
  await follow()
  await close()
  await page.waitForURL(base + '/#/chats/' + id)
  await checkLeaveDuringLookup(page, fixture, url, follow, 'back')
  await checkLeaveDuringLookup(page, fixture, url, follow, 'dismiss')
  await reload()
  assert.equal(await dialog.count(), 0, 'dismissing a pending lookup must dismiss the invitation on reload')
  await checkLinkSession(page, fixture, url, follow)
  const first = await follow()
  assert.equal(reads.length, before)
  assert.equal(await read(), null)
  // A busy bridge cannot authenticate the link yet. Keep the digest
  // until a user-requested lookup confirms the original mission.
  const waitForResult = async (prompt, expectedBookmark, count) => {
    Object.assign(info, { busy: true, current: null })
    await prompt.click()
    await dialog.getByRole('heading', { name: 'Waiting for an update', exact: true }).waitFor()
    assert.ok(await dialog.getByText(/This won’t start a new mission/).isVisible())
    const check = dialog.getByRole('button', { name: 'Check status', exact: true })
    assert.ok(await check.isVisible() && await check.isEnabled())
    assert.equal(page.url(), url)
    assert.equal(await read(), expectedBookmark)
    assert.equal(await dialog.locator('.develop-pr,.develop-diff,.develop-actions,textarea').count(), 0)
    assert.deepEqual(reads.slice(before), Array(count).fill({ op: 'developInfo', id }))
    assert.equal(changes.length, actions)
    return check
  }
  const check = await waitForResult(first, null, 1)
  Object.assign(info, { busy: false, current: restored })
  await check.click()
  await dialog.getByText(note, { exact: true }).waitFor()
  await page.waitForURL(base + '/#/chats/' + id)
  assert.equal(await read(), saved)
  assert.equal(await dialog.locator('.develop-pr [role=region]').textContent(), restored.pr)
  await close()
  // The host may have put another mission in the same chat.
  const stale = await waitForResult(await follow(), saved, 3)
  Object.assign(info, { busy: false, current: ready('6'.repeat(32)) })
  await stale.click()
  await dialog.getByText(/Mission details changed/).waitFor()
  assert.equal(await dialog.locator('.develop-pr,.develop-diff,textarea').count(), 0)
  assert.equal(await read(), saved)
  assert.equal(changes.length, actions)
  await close()
  info.current = restored
  assert.equal(page.url(), base + '/#/chats/' + id, 'a dismissed stale link must not reopen on reload')
  await reload()
  assert.equal(await dialog.count(), 0)
  await fixture.shortcut.click()
  await dialog.getByText(note, { exact: true }).waitFor()
  assert.deepEqual(reads.slice(before), Array(5).fill({ op: 'developInfo', id }))
  assert.equal(changes.length, actions)
  console.log('PASS  mission links require consent, survive reconnection and reject stale or late results')
}

async function checkLeaveDuringLookup(page, { id, info, dialog, draft }, url, follow, how) {
  const size = page.viewportSize()
  let release, finished
  const pause = new Promise(resolve => { release = resolve })
  const done = new Promise(resolve => { finished = resolve })
  const handler = async route => {
    const req = route.request().postDataJSON()
    if (req.op === 'messages') return route.fulfill({ json: { data: [{ role: 'user', content: 'hello', time: 1 }] } })
    if (req.op !== 'developInfo') return route.fallback()
    assert.equal(req.id, id)
    await pause
    await route.fulfill({ json: { data: info } })
    finished()
  }
  await page.route(base + '/api', handler)
  try {
    await page.setViewportSize({ width: 320, height: 640 })
    await draft.fill('Still typing')
    const accept = await follow()
    assert.ok(await accept.evaluate(el => el.getBoundingClientRect().right <= innerWidth))
    await Promise.all([page.waitForRequest(request =>
      request.url() === base + '/api' && request.postDataJSON().op === 'developInfo'), accept.click()])
    assert.equal(page.url(), url, 'retain the invitation until the host validates the result')
    if (how === 'back') await page.goBack()
    else {
      await dialog.locator('[data-dismiss]').click()
      assert.equal(page.url(), base + '/#/chats/' + id, 'close must retire a pending mission link')
    }
    await page.waitForURL(base + '/#/chats/' + id)
    await dialog.waitFor({ state: 'hidden' })
    release()
    await done
    await page.locator('#feed .thread').waitFor()
    assert.equal(await draft.inputValue(), 'Still typing')
    assert.equal(await dialog.count(), 0)
    await draft.fill('')
  } finally {
    release()
    await page.unroute(base + '/api', handler)
    await page.setViewportSize(size)
  }
}

async function checkLinkSession(page, { user, info, dialog, close, reload, id }, url, follow) {
  const account = { ...user }
  const prompt = page.locator('#modal[open] [data-follow]')
  const inspect = async route => {
    if (route.request().postDataJSON().op !== 'developInfo') return route.fallback()
    if (user.tenant === account.tenant) return route.fulfill({ json: { error: 'AUTH' } })
    return route.fulfill({ json: { data: info } })
  }
  await page.route(base + '/api', inspect)
  try {
    const first = await follow()
    await Promise.all([page.waitForEvent('load'), first.click()])
    await prompt.waitFor()
    assert.equal(page.url(), url, 'logging back in should offer the same mission')
    user.role = 'operator'
    await reload()
    assert.equal(await dialog.count(), 0, 'only a workspace admin can request mission status')
    // Even matching chat and run IDs must not display a result from another tenant.
    Object.assign(user, account, { tenant: 'another' })
    await reload()
    await prompt.click()
    await dialog.getByText(/Mission details changed/).waitFor()
    assert.equal(await dialog.locator('.develop-pr,.develop-diff,textarea').count(), 0)
    await close()
  } finally {
    Object.assign(user, account)
    await page.unroute(base + '/api', inspect)
    await page.goto(base + '/#/chats/' + id)
    await reload()
  }
}
