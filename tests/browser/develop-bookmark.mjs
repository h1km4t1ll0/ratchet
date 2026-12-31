import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { base } from './fixture.mjs'
import { checkMissionLink } from './develop-link.mjs'

const key = 'ratchet.development'
const note = 'Recovered from a previous connection. Nothing was restarted.'

const patchButton = root => root.getByRole('button', { name: 'Download patch', exact: true })

async function checkPatchDownload(page, panel, restored) {
  const diff = panel.locator('.develop-diff[open]')
  const button = patchButton(diff)
  const requests = []
  const listen = request => { if (/^https?:/.test(request.url())) requests.push(request.url()) }
  const spy = await page.evaluateHandle(() => {
    const Native = window.Blob
    let count = 0
    window.Blob = class extends Native {
      constructor(...args) { super(...args); count++ }
    }
    return { count: () => count, restore() { window.Blob = Native } }
  })
  page.on('request', listen)
  try {
    assert.ok(await button.isVisible())
    await button.evaluate(el => el.click())
    assert.equal(await spy.evaluate(s => s.count()), 0, 'synthetic clicks must not create a patch')
    // Alter the reviewed text without replacing any highlighted lines.
    const extra = await diff.locator('pre').evaluateHandle(el => el.appendChild(document.createTextNode('+different\n')))
    await button.click()
    assert.equal(await spy.evaluate(s => s.count()), 0, 'changed review text must not create a patch')
    await extra.evaluate(node => node.remove())
    await extra.dispose()
    const [file] = await Promise.all([page.waitForEvent('download'), button.click()])
    try {
      assert.equal(file.suggestedFilename(), 'ratchet-' + restored.revision.slice(0, 12) + '.patch')
      assert.deepEqual(readFileSync(await file.path()), Buffer.from(restored.diff, 'utf8'))
    } finally {
      await file.delete()
    }
    assert.equal(await spy.evaluate(s => s.count()), 1)
    assert.deepEqual(requests, [], 'downloading a reviewed patch must stay local')
  } finally {
    page.off('request', listen)
    await spy.evaluate(s => s.restore())
    await spy.dispose()
  }
}

// Both disclosures have been opened from the chat. The review should
// move the existing dialog, preserving the original content and controls.
async function checkExpandedReview(page, panel, restored, fits) {
  const size = page.viewportSize()
  const header = panel.locator('header')
  const expand = header.getByRole('button', { name: 'Expand review', exact: true })
  const exit = header.getByRole('button', { name: 'Exit expanded view', exact: true })
  const originals = await panel.evaluateHandle(node => ({
    node, diff: node.querySelector('.develop-diff'), pr: node.querySelector('.develop-pr'),
    source: node.querySelector('.develop-diff pre'), draft: node.querySelector('.develop-pr [role=region]'),
  }))
  const retained = async () => {
    assert.ok(await originals.evaluate(({ node, diff, pr, source, draft }) =>
      node === document.querySelector('#developPanel[open]') && diff.open && pr.open &&
      diff === node.querySelector('.develop-diff') && pr === node.querySelector('.develop-pr') &&
      source === diff.querySelector('pre') && draft === pr.querySelector('[role=region]')),
    'expanding or resizing replaced the verified review or closed its disclosures')
    assert.equal(await panel.locator('.develop-diff pre').textContent(), restored.diff)
    assert.deepEqual(await panel.locator('.develop-diff [data-from]').evaluateAll(lines =>
      lines.map(line => [line.dataset.from, line.dataset.to])), [['1', ''], ['', '1']])
    assert.equal(await panel.locator('.develop-pr [role=region]').textContent(), restored.pr)
    assert.equal(await panel.locator('[data-fake]').count(), 0)
  }
  const expanded = async () => {
    await exit.waitFor()
    assert.ok(await expand.isHidden())
    assert.ok(await panel.evaluate(async node => {
      await new Promise(resolve => requestAnimationFrame(resolve))
      await Promise.all(node.getAnimations().map(animation => animation.finished))
      const box = node.getBoundingClientRect()
      return node.matches(':modal[data-expanded]') && (innerWidth <= 1099 || box.width > 800) &&
        box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight &&
        node.scrollWidth <= node.clientWidth && node.querySelector('#develop').scrollWidth <= node.clientWidth
    }), 'expanded review must use a wide desktop modal and fit the phone')
    await retained()
  }
  const normal = async () => {
    await expand.waitFor()
    await fits()
    assert.ok(await exit.isHidden())
    assert.ok(await panel.evaluate(node => !node.hasAttribute('data-expanded') &&
      node.matches(':modal') === (innerWidth <= 1099)))
    await retained()
  }
  try {
    await normal()
    await expand.press('Enter')
    await expanded()
    await checkPatchDownload(page, panel, restored)
    await retained()
    await page.setViewportSize({ width: 320, height: 550 })
    await expanded()
    await page.keyboard.press('Escape')
    await normal()
    await expand.click()
    await expanded()
    await page.setViewportSize(size)
    await expanded()
    await page.keyboard.press('Escape')
    await normal()
    await expand.click()
    await exit.click()
    await normal()
  } finally {
    await originals.dispose()
    await page.setViewportSize(size)
  }
}

// A chat with a history has no welcome tiles. It still needs a direct way
// back to the same run after dismissing the overlay to type a message.
async function checkThreadReturn(page, { id, other, draft, reads, changes, dialog, close, reload }) {
  const size = page.viewportSize()
  const resume = page.locator('#compose [data-act=showDevelopment]')
  const history = Array.from({ length: 20 }, (_, i) =>
    ({ role: 'user', content: 'Check the plan reader ' + i, time: i + 1 }))
  const messages = route => route.request().postDataJSON().op === 'messages'
    ? route.fulfill({ json: { data: history } }) : route.fallback()
  const writes = changes.length, before = reads.length
  await page.route(base + '/api', messages)
  try {
    assert.equal(await resume.count(), 0, 'the welcome screen already has a shortcut')
    await reload()
    await page.locator('#feed .thread').waitFor()
    assert.equal(reads.length, before)
    for (const width of [320, 1280]) {
      await page.setViewportSize({ width, height: 640 })
      const typed = 'What did the reviewer find? ' + width
      await draft.fill(typed)
      assert.ok(await resume.isVisible(), 'return to Hex from a nonempty chat without opening the drawer')
      assert.match(await resume.innerText(), /Show progress/)
      assert.ok(await resume.evaluate(el => {
        const box = el.getBoundingClientRect()
        return el.type === 'button' && box.width > 0 && box.left >= 0 && box.right <= innerWidth &&
          box.height >= 40 && box.bottom <= document.querySelector('#compose textarea').getBoundingClientRect().top
      }))
      const count = reads.length
      if (width === 320) await resume.click()
      else await resume.press('Enter')
      await dialog.getByRole('button', { name: 'Stop', exact: true }).waitFor()
      assert.deepEqual(reads.slice(count), [{ op: 'developInfo', id }])
      assert.ok(await resume.isHidden())
      await close()
      assert.ok(await resume.isVisible())
      assert.equal(await draft.inputValue(), typed)
    }
    await draft.fill('')
    const count = reads.length
    const feed = page.locator('#feed')
    await feed.evaluate(el => { el.scrollTop = 90 })
    for (const mode of ['read', 'ask']) {
      await page.locator('.mode-btn').click()
      await page.locator('#quick [data-id=' + mode + ']').click()
      assert.equal(await resume.isVisible(), mode === 'ask')
      assert.equal(await feed.evaluate(el => el.scrollTop), 90, 'keep the visible messages when switching access')
    }
    await page.goto(base + '/#/chats/' + other)
    await reload()
    await page.locator('#feed .thread').waitFor()
    assert.equal(await resume.count(), 0)
    assert.equal(reads.length, count)
    assert.equal(changes.length, writes)
    console.log('PASS  return to the same Hex mission from a conversation without losing the draft or restarting work')
  } finally {
    await page.unroute(base + '/api', messages)
    await page.setViewportSize(size)
  }
}

export async function checkBookmark(page, fixture) {
  const { id, other, info, user, reads, changes, ready, open, close, reload, draft, shortcut, dialog, fits } = fixture
  const original = info.current, account = { ...user }, writes = changes.length
  const panel = page.locator('#developPanel[open]')
  const expand = panel.getByRole('button', { name: 'Expand review', exact: true })
  const read = () => page.evaluate(k => sessionStorage.getItem(k), key)
  const set = value => page.evaluate(([k, v]) => sessionStorage.setItem(k, v), [key, value])
  const bookmark = { id, run: original.run, tenant: user.tenant, username: user.username }
  const saved = await read()
  assert.deepEqual(JSON.parse(saved), bookmark, 'only a chat locator, public run and account binding may persist')
  assert.equal(await page.evaluate(k => localStorage.getItem(k), key), null)
  const reloadQuietly = async () => {
    const count = reads.length
    await reload()
    assert.equal(reads.length, count, 'a page load must not query the development bridge')
    assert.equal(await dialog.count(), 0)
  }
  const cleared = async () => {
    assert.equal(await read(), null)
    assert.equal(await shortcut.count(), 0)
    assert.equal(await page.locator('#feed [data-act=showDevelopment]').count(), 0)
  }
  const click = async () => {
    const before = reads.length
    const lookup = page.waitForResponse(res =>
      res.url() === base + '/api' && res.request().postDataJSON().op === 'developInfo')
    await Promise.all([lookup, shortcut.click()])
    assert.ok(page.url().endsWith('/chats/' + id))
    assert.deepEqual(reads.slice(before), [{ op: 'developInfo', id }])
  }
  const restored = { ...ready('d'.repeat(32)), restored: true, restoredFrom: original.run }
  await checkThreadReturn(page, fixture)
  restored.revision = 'abcdef012345' + restored.revision.slice(12)
  restored.diff = restored.diff.replace('-err\n', '-err · 雪\r\n')
  Object.assign(restored.task, { meteredCalls: 6, reportedTokens: 1234 })
  await page.goto(base + '/#/chats/' + other)
  await reloadQuietly()
  assert.ok(await page.locator('#feed [data-act=develop]').isVisible())
  assert.equal(await page.locator('#feed [data-act=showDevelopment]').count(), 0)
  assert.ok(await shortcut.isVisible())
  await click()
  await dialog.getByRole('button', { name: 'Stop', exact: true }).waitFor()
  assert.equal(await dialog.getByText(note).count(), 0)
  assert.ok(await expand.isHidden())
  assert.ok(await patchButton(panel).isHidden())
  await close()

  // The tenant lock outlives the old connection. A bookmark must survive
  // a busy result, dismissal and reload without starting a replacement.
  const beforeBusy = reads.length
  Object.assign(info, { busy: true, current: null })
  for (const dismiss of [true, false]) {
    await reloadQuietly()
    assert.ok(await shortcut.isVisible())
    await click()
    await dialog.getByText('Waiting for an update', { exact: true }).waitFor()
    assert.equal(await read(), saved)
    assert.equal(await panel.locator('.develop-pr,.develop-diff,.develop-actions,textarea').count(), 0)
    const check = panel.getByRole('button', { name: 'Check status', exact: true })
    assert.ok(await check.isVisible() && await check.isEnabled())
    if (dismiss) {
      await check.press('Enter')
      await page.waitForFunction(() => document.activeElement?.matches('#develop > button:not([aria-busy])'))
      assert.equal(reads.length, beforeBusy + 2)
      await page.keyboard.press('Escape')
      await dialog.waitFor({ state: 'hidden' })
      assert.equal(await read(), saved)
    } else {
      Object.assign(info, { busy: false, current: restored })
      await check.click()
      await dialog.getByText(note, { exact: true }).waitFor()
      assert.equal(await panel.locator('.develop-diff pre').textContent(), restored.diff)
      assert.equal(await read(), saved)
      await close()
    }
  }
  assert.deepEqual(reads.slice(beforeBusy), Array(4).fill({ op: 'developInfo', id }))
  assert.equal(changes.length, writes)

  // The host changes the control ID on each connection. Only a revalidated
  // result whose original ID matches the bookmark may inherit the shortcut.
  info.current = restored
  await page.goto(base + '/#/chats/' + other)
  await reloadQuietly()
  await click()
  await dialog.getByText(note, { exact: true }).waitFor()
  assert.match(await dialog.innerText(), /Recovered from.*Rattle checks passed.*Reported tokens.*1,234/s)
  assert.equal(await dialog.locator('.develop-pr [role=region]').textContent(), restored.pr)
  assert.equal(await read(), saved)
  await checkMissionLink(page, fixture, restored, { key, note, saved, read })
  const beforeLinks = reads.length
  assert.ok(await patchButton(panel).isHidden())
  await expand.click()
  assert.ok(await panel.locator('.develop-diff[open] pre').isVisible())
  await page.keyboard.press('Escape')
  assert.equal(await panel.locator('.develop-result details[open]').count(), 0)
  assert.ok(await expand.evaluate(button => button === document.activeElement))
  for (const [jump, detail] of [['diff', '.develop-diff'], ['pr', '.develop-pr']]) {
    const link = page.locator('#feed [data-jump=' + jump + ']')
    await link.focus()
    await page.keyboard.press('Enter')
    assert.ok(await dialog.locator(detail).evaluate(el =>
      el.open && document.activeElement === el.querySelector('summary')))
  }
  await checkExpandedReview(page, panel, restored, fits)
  assert.equal(reads.length, beforeLinks)
  assert.equal(changes.length, writes)
  assert.equal(await read(), saved)
  await close()
  assert.equal(reads.length, beforeLinks)
  assert.equal(changes.length, writes)
  assert.equal(await page.locator('#feed [data-jump]').count(), 0)
  assert.ok(await page.locator('#feed .verify-link').isVisible())
  info.current = { ...restored, run: '8'.repeat(32) }
  await reloadQuietly()
  assert.ok(await page.locator('#feed [data-act=showDevelopment]').isVisible())
  assert.equal(await page.locator('#feed .greeting h1').textContent(), 'What can Hex do for you?')
  await click()
  await dialog.getByText(note, { exact: true }).waitFor()
  assert.equal(await dialog.locator('.develop-pr [role=region]').textContent(), restored.pr)
  assert.equal(await read(), saved)
  await close()

  // A verified revision can arrive without either review document.
  info.current = { ...restored, diff: undefined, pr: undefined }
  await open()
  await dialog.getByText(note, { exact: true }).waitFor()
  assert.equal(await panel.locator('.develop-diff,.develop-pr').count(), 0)
  assert.ok(await expand.isHidden())
  assert.equal(await patchButton(panel).count(), 0)
  await close()
  info.current = { ...restored, diff: undefined }
  await open()
  await panel.locator('.develop-pr').waitFor()
  assert.equal(await patchButton(panel).count(), 0)
  await close()

  const failed = { ...original, run: 'e'.repeat(32), restored: true, restoredFrom: '9'.repeat(32), task: restored.task,
    stage: 'stopped', reason: 'proof', canRecheck: true }
  info.current = failed
  await open()
  await dialog.getByText(note, { exact: true }).waitFor()
  assert.equal(await page.locator('#feed .greeting h1').innerText(), 'Verification failed')
  assert.equal(await page.locator('#feed [data-jump=diff], #feed [data-jump=pr]').count(), 0)
  assert.ok(await expand.isHidden())
  assert.equal(await patchButton(panel).count(), 0)
  await close()
  await page.setViewportSize({ width: 320, height: 550 })
  await reloadQuietly()
  await page.locator('#top [data-act=menu]').click()
  await click()
  const retry = dialog.getByRole('button', { name: 'Retry verification' })
  await retry.waitFor()
  assert.ok(await expand.isHidden())
  assert.match(await dialog.innerText(), /Recovered from.*Stopped.*Reported tokens.*1,234.*Rattle verification failed/s)
  assert.deepEqual(JSON.parse(await read()), { ...bookmark, run: failed.restoredFrom })
  await fits()
  assert.equal(changes.length, writes)
  const retries = []
  const intercept = async route => {
    const req = route.request().postDataJSON()
    if (req.op !== 'developRecheck') return route.fallback()
    retries.push(req)
    info.current = { ...original, run: 'a'.repeat(32), recheck: true }
    return route.fulfill({ json: { data: info.current } })
  }
  await page.route(base + '/api', intercept)
  try {
    await retry.click()
    await dialog.getByRole('button', { name: 'Stop', exact: true }).waitFor()
    assert.deepEqual(retries, [{ op: 'developRecheck', id, run: failed.run, confirmed: true }])
    assert.equal(await dialog.getByText(note).count(), 0)
    assert.equal(JSON.parse(await read()).run, info.current.run)
    await close()
  } finally {
    await page.unroute(base + '/api', intercept)
  }

  await page.setViewportSize({ width: 1280, height: 800 })
  info.current = restored
  await reloadQuietly()
  await click()
  await dialog.getByText(/Mission details changed/).waitFor()
  assert.equal(await dialog.locator('.develop-actions,.develop-pr,.develop-recheck').count(), 0)
  await close()
  await cleared()
  for (const invalid of [
    { ...restored, stage: 'verifying' }, { ...restored, restored: 'true' }, { ...restored, restored: undefined },
    { ...restored, restoredFrom: undefined }, { ...restored, restoredFrom: 'X'.repeat(32) },
    { ...restored, restoredFrom: restored.run }, { ...failed, canRecheck: false },
    { ...failed, reason: 'cancelled' }, { ...failed, task: { completed: 3 } },
    { ...restored, reason: 'proof' }, { ...failed, pr: restored.pr }, { ...restored, base: 'f'.repeat(40) },
  ]) {
    info.current = invalid
    await open()
    await dialog.getByText(/Mission details changed/).waitFor()
    assert.equal(await dialog.locator('.develop-actions,.develop-pr,.develop-recheck').count(), 0)
    await close()
    await cleared()
  }
  for (const value of ['{', { ...bookmark, id: '../other' }, { ...bookmark, id: 'a'.repeat(65) },
    { ...bookmark, run: ['a'.repeat(32)] }, { ...bookmark, goal: 'not permitted' }]) {
    await set(typeof value === 'string' ? value : JSON.stringify(value))
    await reloadQuietly()
    await cleared()
  }
  for (const changed of [{ role: 'operator' }, { tenant: 'other' }, { username: 'other' }]) {
    Object.assign(user, account, changed)
    await set(saved)
    await reloadQuietly()
    await cleared()
  }
  Object.assign(user, account, { authenticated: false })
  await set(saved)
  await page.reload()
  await page.locator('#login').waitFor()
  await cleared()
  Object.assign(user, account)
  await reloadQuietly()
  await cleared()
  info.current = original

  // Return the same admin after forced reloads. A successful logout or
  // expired session must have discarded the previous login's bookmark.
  const session = async route => {
    const { op } = route.request().postDataJSON()
    if (op === 'members') return route.fulfill({ json: { data: { members: [] } } })
    if (op === 'logout') return route.fulfill({ json: { data: true } })
    if (op === 'developInfo') return route.fulfill({ json: { error: 'AUTH' } })
    return route.fallback()
  }
  await page.route(base + '/api', session)
  try {
    await set(saved)
    await reloadQuietly()
    await Promise.all([page.waitForEvent('load'), shortcut.click()])
    await draft.waitFor()
    await cleared()
    await set(saved)
    await reloadQuietly()
    await page.locator('#rail .account').click()
    const logout = page.locator('[data-act=logout]')
    await Promise.all([page.waitForEvent('load'), logout.click()])
    await logout.waitFor()
    await cleared()
  } finally {
    await page.unroute(base + '/api', session)
  }
  await page.goto(base + '/#/chats/' + id)
  await draft.waitFor()
  await open()
  await dialog.getByRole('button', { name: 'Stop', exact: true }).waitFor()
  await close()
  assert.equal(changes.length, writes)
  console.log('PASS  tab-local mission bookmarks revalidate terminal recoveries and expire with the login')
}
