import assert from 'node:assert/strict'
import { base, checkpoint, state } from './fixture.mjs'

const expected = { tenant: 'default', username: 'admin' }
const account = { ...expected, role: 'admin', authenticated: true, inboxAvailable: true }
const uuid = n => '7c204734-35fc-42ef-b8a0-' + String(n).padStart(12, '0')
const address = 'mail-fixture@gmail.com'
const password = 'fixture-app-password'
const header = {
  id: 'a'.repeat(64), sender: 'Private <img data-mail-probe src=x>', date: '2025-03-05T12:15:00Z',
  title: 'Meeting <a data-mail-probe href="/private">details</a> 雪',
}

export async function checkMail(page) {
  const size = page.viewportSize()
  const location = page.url()
  const label = key => page.evaluate(async k => (await import('/i18n.js')).tr(k), key)
  const calls = []
  let linked = false, revision = 1, holdRefresh
  const handler = async route => {
    const req = route.request().postDataJSON()
    const reply = data => route.fulfill({ json: { data } })
    if (req.op === 'me') return reply(account)
    if (req.op === 'state') return reply(state)
    if (req.op === 'inbox') return reply({ messages: [], revision: uuid(8), passive: false })
    if (req.op !== 'mail') {
      if (['chat', 'send', 'messages'].includes(req.op)) calls.push(req)
      return route.fallback()
    }
    calls.push(req)
    const provider = req.provider
    const available = provider !== 'icloud'
    if (req.action === 'link') {
      if (req.password !== password)
        return route.fulfill({ json: { error: 'Could not read the mailbox.' } })
      linked = true
    }
    if (req.action === 'disconnect') linked = false
    if (req.action !== 'read') revision++
    const connected = linked && provider === 'gmail'
    const held = req.action === 'refresh' && holdRefresh
    if (held) await held
    return reply({
      provider, available, linked: connected, address: connected ? address : '', revision: uuid(revision),
      checked: connected ? Date.now() : 0, messages: req.action === 'link' || held ? [header] : [],
    })
  }
  const panel = page.locator('#modal[open] #mail-panel')
  const mail = page.locator('#inbox [data-inbox=mail]')
  const field = panel.locator('[name=password]')
  const action = name => panel.locator('[data-mail="' + name + '"]')
  const provider = name => panel.locator('.mail-services').getByRole('button', { name, exact: true })
  const submit = async secret => {
    await panel.locator('[name=address]').fill(address)
    await field.fill(secret)
    // Keep a handle to the actual input. Removing the form alone does
    // not guarantee that the value has been cleared from that node.
    const input = await field.elementHandle()
    await panel.locator('[type=submit]').click()
    assert.equal(await input.evaluate(node => node.value), '')
    await input.dispose()
  }
  const fit = async () => assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
  const privateStorage = async () => {
    const saved = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))
    for (const value of [password, address, header.title, header.sender]) assert.ok(!saved.includes(value))
  }
  await page.route(base + '/api', handler)
  try {
    await page.setViewportSize({ width: 1200, height: 900 })
    await checkpoint(page)
    await page.goto(base + '/?fixture=mail#/inbox')
    await page.reload()
    await mail.waitFor()
    assert.equal(calls.filter(r => r.op === 'mail').length, 0)
    calls.length = 0
    await mail.click()
    await field.waitFor()
    assert.deepEqual(calls, [{ op: 'mail', action: 'read', provider: 'gmail', expected }])
    assert.equal(await field.getAttribute('type'), 'password')
    assert.equal(await field.getAttribute('autocomplete'), 'new-password')
    await fit()

    // A provider refusal cannot silently resubmit a stored password.
    await submit(password + '-wrong')
    await panel.locator('[role=alert]').waitFor()
    assert.equal(await panel.locator('[role=alert]').innerText(),
      await label('Could not check mail. Verify the address and app password.'))
    assert.equal(await field.count(), 0)
    assert.ok(!(await page.content()).includes(password))
    await action('read').click()
    await field.waitFor()
    assert.equal(await field.inputValue(), '')
    assert.deepEqual(calls.slice(-2).map(r => r.action), ['link', 'read'])
    await privateStorage()

    await submit(password)
    const message = panel.locator('article')
    await message.waitFor()
    assert.deepEqual(calls.at(-1), {
      op: 'mail', expected, provider: 'gmail', action: 'link', revision: uuid(1), address, password,
    })
    assert.equal(await message.locator('strong').textContent(), header.title)
    assert.equal(await message.locator('bdi').textContent(), header.sender)
    assert.equal(await message.locator('time').textContent(), header.date)
    assert.equal(await panel.locator('[data-mail-probe],a,img,input').count(), 0)
    assert.ok(!(await page.content()).includes(password))
    await privateStorage()
    await page.setViewportSize({ width: 320, height: 640 })
    await fit()
    await page.keyboard.press('Escape')
    await page.locator('#mail-panel').waitFor({ state: 'detached' })
    assert.ok(!(await page.locator('body').innerText()).includes(header.title))

    // Reopening reveals link state only. Fresh headers need an explicit check.
    await mail.click()
    await action('refresh').waitFor()
    assert.equal(calls.at(-1).action, 'read')
    assert.equal(await message.count(), 0)
    await action('refresh').click()
    await panel.getByText(await label('No unread messages'), { exact: true }).waitFor()
    assert.deepEqual(calls.at(-1), {
      op: 'mail', expected, provider: 'gmail', action: 'refresh', revision: uuid(2),
    })
    // Close a pending check and open a fresh dialog before the old
    // response arrives. Headers must not cross that boundary.
    let release
    holdRefresh = new Promise(resolve => { release = resolve })
    try {
      const request = page.waitForRequest(r => r.url() === base + '/api' &&
        r.postDataJSON().op === 'mail' && r.postDataJSON().action === 'refresh')
      await action('refresh').click()
      const pending = await request
      await page.keyboard.press('Escape')
      await page.locator('#mail-panel').waitFor({ state: 'detached' })
      await mail.click()
      await action('refresh').waitFor()
      release()
      await (await pending.response()).finished()
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      assert.equal(await message.count(), 0)
    } finally { release() }
    await action('remove').click()
    await action('disconnect').waitFor()
    assert.equal(calls.at(-1).action, 'read')
    await action('read').click()
    await action('remove').click()
    assert.equal(calls.at(-1).action, 'read')
    await action('disconnect').click()
    await field.waitFor()
    assert.deepEqual(calls.at(-1), {
      op: 'mail', expected, provider: 'gmail', action: 'disconnect', revision: uuid(4),
    })
    assert.equal(await field.inputValue(), '')

    await provider('iCloud').click()
    await panel.locator('.mail-off').waitFor()
    assert.equal(await panel.locator('form').count(), 0)
    assert.ok((await panel.locator('.mail-off').innerText()).includes(await label('Mail is off on this server.')))
    await fit()
    await provider('Yandex').click()
    await field.waitFor()
    assert.equal(await panel.locator('[name=address]').getAttribute('placeholder'), 'name@yandex.ru')
    assert.equal(await field.inputValue(), '')
    assert.deepEqual(calls.slice(-2).map(r => [r.provider, r.action]), [['icloud', 'read'], ['yandex', 'read']])
    for (const req of calls) {
      assert.equal(req.op, 'mail')
      assert.deepEqual(req.expected, expected)
      assert.equal(Object.hasOwn(req, 'password'), req.action === 'link')
      assert.equal(Object.hasOwn(req, 'address'), req.action === 'link')
    }
    await privateStorage()
    await page.keyboard.press('Escape')
    await page.locator('#mail-panel').waitFor({ state: 'detached' })
    console.log('PASS  Mail links, refreshes and disconnects without retaining credentials or rendering HTML')
  } finally {
    await page.unroute(base + '/api', handler)
    await page.setViewportSize(size)
    await checkpoint(page)
    await page.goto(location)
    await page.reload()
  }
}
