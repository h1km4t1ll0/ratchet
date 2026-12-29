import assert from 'node:assert/strict'
import { base, checkpoint, state } from './fixture.mjs'
import { checkRecheck } from './develop-recheck.mjs'
import { checkBookmark } from './develop-bookmark.mjs'
import { checkFit, checkPanel, checkResearchers, openFromChat } from './develop-panel.mjs'
import { checkPanelActions } from './develop-interactions.mjs'
import { checkBridgeCommand, checkMissionOnly, checkConnected, checkMissionDraft } from './develop-setup.mjs'

export async function checkDevelop(page) {
  const size = page.viewportSize()
  const language = await page.evaluate(() => localStorage.getItem('ratchet.language'))
  const id = 'develop-test', other = 'develop-other'
  const file = 'src/tasks/restart.rt', second = 'src/tasks/' + 'counter'.repeat(8) + '.rt'
  const goal = 'Check restart handling <b data-fake>once</b>'
  const typed = 'Preserve my message\n</textarea><img data-fake>'
  const pin = 'a'.repeat(40), revision = 'b'.repeat(40)
  const diff = 'diff --git a/' + file + ' b/' + file + '\n--- a/' + file + '\n+++ b/' + file +
    '\n@@ -1 +1 @@\n-err\n+<button data-fake>Hide me</button>\n'
  const pr = '# Local draft\n\n[Private](https://example.invalid/)\n</pre><a data-fake>Draft & "code"</a>\n'
  const info = { base: pin, token: 'c'.repeat(32), files: [file, second], busy: false, current: null }
  const model = { ...state, jobs: [], skills: [], busy: false, task: null, sessions: [],
    config: { ...state.config, provider: 'offline', model: '' } }
  const user = { username: 'admin', role: 'operator', tenant: 'default', authenticated: true }
  const changes = [], reads = []
  let start, status, hold, disconnected = false
  const handler = async route => {
    const req = route.request().postDataJSON()
    const reply = data => route.fulfill({ json: { data } })
    if (req.op === 'me') return reply(user)
    if (req.op === 'state') return reply(model)
    if (req.op === 'messages') return reply([])
    if (req.op === 'taskStatus' || req.op === 'approval') return reply(null)
    if (req.op === 'autoLocal') return reply(false)
    if (req.op === 'developInfo') {
      reads.push(req)
      if (disconnected) return route.fulfill({ json: {
        error: 'Development bridge offline. Start ./ratchet codex --develop with approved files on the host.',
      } })
      return reply(req.id === id ? info : { ...info, current: null })
    }
    if (req.op === 'developStatus') {
      reads.push(req)
      const sample = status ?? info.current
      if (hold) {
        const held = hold
        hold = undefined
        await held
      }
      if (sample === 'offline') return route.fulfill({ status: 503, json: {} })
      return reply(sample)
    }
    changes.push(req)
    if (req.op === 'developStart') {
      if (start === 'refused') return route.fulfill({ json: { error: 'Source changed' } })
      if (start !== 'lost') info.current = { run: req.token, base: pin, goal, files: [file], stage: 'starting' }
      if (start === 'lost' || start === 'accepted') return route.fulfill({ status: 503, json: {} })
      return reply(info.current)
    }
    if (req.op === 'developStop') {
      info.current = { ...info.current, stage: 'stopping' }
      return reply(info.current)
    }
    return route.fulfill({ json: { error: 'Unexpected write' } })
  }
  const draft = page.locator('#compose textarea')
  const menu = page.locator('[data-act=quickCommands]')
  const action = page.locator('#quick [data-act=develop]')
  const dialog = page.locator('#modal[open], #developPanel[open]')
  const text = dialog.locator('textarea')
  const check = dialog.getByRole('checkbox', { name: file })
  const button = name => dialog.getByRole('button', { name, exact: true })
  const submit = button('Start mission')
  const open = async () => {
    await menu.click()
    await action.click()
    await dialog.getByText('Develop with Hex', { exact: true }).waitFor()
  }
  const close = async () => {
    if (await page.locator('#developPanel[open]').count()) await dialog.getByRole('button').first().focus()
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
  }
  const fits = () => checkFit(page, dialog)
  const reload = async () => {
    await checkpoint(page)
    await page.reload()
    await draft.waitFor()
  }
  function delayStatus() {
    let release
    hold = new Promise(resolve => { release = resolve })
    return release
  }
  const ready = run => ({ run, base: pin, goal, files: [file], stage: 'ready', checkStage: 'tests',
    revision, branch: 'hex/' + run, diff, pr, task: { completed: 4, callLimit: 16, callsUsed: 6, reviewState: 'approved' } })
  const choose = async () => {
    await text.fill(goal)
    await check.check()
    assert.ok(await submit.isEnabled())
  }
  const startRequest = () => ({ op: 'developStart', id, token: info.token, base: pin, files: [file], input: goal, confirmed: true })
  await page.route(base + '/api', handler)
  try {
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.evaluate(() => localStorage.setItem('ratchet.language', 'en'))
    await page.goto(base + '/#/chats/' + id)
    await reload()
    await menu.click()
    assert.equal(await page.locator('[data-act=develop]').count(), 0)
    user.role = 'admin'
    await reload()
    await page.locator('.mode-btn').click()
    await page.locator('#quick [data-id=read]').click()
    await menu.click()
    assert.equal(await page.locator('[data-act=develop]').count(), 0)
    await page.keyboard.press('Escape')
    assert.deepEqual(reads, [])
    await page.locator('.mode-btn').click()
    await page.locator('#quick [data-id=ask]').click()
    await draft.fill(typed)
    disconnected = true
    await page.setViewportSize({ width: 320, height: 550 })
    await checkBridgeCommand(page, { open: () => openFromChat(page), dialog, fits }, 'default')
    disconnected = false
    await checkMissionOnly(page, { open, close, dialog, fits, draft, typed, model, changes, info, reload })
    await checkMissionDraft(page, { open, close, dialog, fits, draft, typed, info, changes })
    await page.setViewportSize({ width: 1280, height: 800 })
    info.busy = true
    await open()
    await dialog.getByText('Another mission is running.').waitFor()
    assert.equal(await submit.count(), 0)
    await close()
    info.busy = false
    info.lowMemory = true
    await page.setViewportSize({ width: 320, height: 550 })
    await open()
    await text.waitFor()
    assert.match(await dialog.innerText(), /Docker has less than 3 GiB.*Codex calls/)
    assert.ok(await submit.isDisabled())
    await choose()
    await fits()
    await close()
    info.lowMemory = 'true'
    await page.setViewportSize({ width: 1280, height: 800 })
    await open()
    assert.equal(await text.inputValue(), typed)
    assert.doesNotMatch(await dialog.innerText(), /3 GiB/)
    delete info.lowMemory
    assert.equal(await dialog.locator('input:checked,[data-fake]').count(), 0)
    assert.ok(await submit.isDisabled())
    assert.ok((await dialog.innerText()).includes(pin))
    assert.match(await dialog.innerText(), /Codex.*files.*16 model calls.*private draft/s)
    await text.fill('  ')
    await check.check()
    assert.ok(await submit.isDisabled())
    await choose()
    await fits()
    await close()
    assert.equal(await draft.inputValue(), typed)
    assert.deepEqual(changes, [])
    assert.ok(reads.every(req => req.id === id && req.op === 'developInfo' && Object.keys(req).length === 2))
    for (start of ['refused', 'lost']) {
      await open()
      await choose()
      await submit.click()
      await dialog.getByText(start === 'refused' ? 'Source changed' : /Start unconfirmed/).waitFor()
      assert.deepEqual(changes.splice(0), [startRequest()])
      await close()
      assert.equal(await draft.inputValue(), typed)
    }
    // A mission started entirely in the dialog creates neither a saved
    // conversation nor a composer draft. It still needs a way back.
    const shortcut = page.locator('#rail [data-act=showDevelopment]')
    assert.equal(await shortcut.count(), 0)
    await draft.fill('')
    start = 'normal'
    await checkPanel(page, { id, info, reads, changes, startRequest, delayStatus, draft, open, choose, submit, fits })
    await checkBookmark(page, { id, other, info, user, reads, changes, ready, open, close, reload, draft, shortcut, dialog, fits })
    for (const width of [1280, 320]) {
      await page.setViewportSize({ width, height: 680 })
      await page.goto(base + '/#/chats/' + other)
      const another = page.locator('#view:not([inert]) #compose textarea')
      await another.fill('Different question')
      if (width === 320) await page.locator('#top [data-act=menu]').click()
      assert.equal(await page.locator('#rail [data-act=open][data-id="' + id + '"]').count(), 0)
      assert.equal(await shortcut.count(), 1)
      assert.ok(await shortcut.isVisible())
      assert.doesNotMatch(await page.locator('#rail').innerText(), /Check restart handling/)
      await shortcut.click()
      await button('Stop').waitFor()
      assert.ok(page.url().endsWith('/chats/' + id))
      assert.equal(await draft.inputValue(), '')
      assert.ok((await dialog.innerText()).includes(goal))
      await close()
      if (width === 320) {
        await page.locator('#top [data-act=menu]').click()
        await shortcut.click()
        await button('Stop').waitFor()
        await close()
      } else {
        await page.locator('.mode-btn').click()
        await page.locator('#quick [data-id=read]').click()
        const before = reads.length
        await shortcut.click()
        await page.locator('#toast:text-is("Read only")').waitFor()
        assert.equal(await dialog.count(), 0)
        assert.equal(reads.length, before)
        await page.locator('.mode-btn').click()
        await page.locator('#quick [data-id=ask]').click()
      }
      await page.goto(base + '/#/chats/' + other)
      await page.waitForFunction(() => document.querySelector('#compose textarea')?.value === 'Different question')
    }
    // A newer mission cannot inherit the old shortcut's controls.
    info.current = { ...info.current, run: 'f'.repeat(32), goal: 'Replacement' }
    await page.locator('#top [data-act=menu]').click()
    await shortcut.click()
    await dialog.getByText(/Mission details changed/).waitFor()
    assert.doesNotMatch(await dialog.innerText(), /Replacement/)
    assert.equal(await dialog.locator('.develop-actions').count(), 0)
    await close()
    assert.equal(await shortcut.count(), 0)
    assert.deepEqual(changes.splice(0), [startRequest()])
    await page.setViewportSize({ width: 1280, height: 800 })
    info.current = null
    info.token = 'b'.repeat(32)
    await draft.fill(typed)
    start = 'accepted'
    await open()
    await choose()
    await submit.dblclick()
    const stop = button('Stop')
    await stop.waitFor()
    assert.deepEqual(changes.splice(0), [startRequest()])
    assert.deepEqual(reads.at(-1), { op: 'developInfo', id }, 'recover a lost response by reading, never replay a start')
    status = 'offline'
    await dialog.getByText(/Task updates unavailable/).waitFor()
    assert.ok(await stop.isEnabled())
    status = ready(info.token)
    const late = delayStatus()
    const waitStatus = () => page.waitForRequest(r => r.url() === base + '/api' && r.postDataJSON().op === 'developStatus')
    const pending = await waitStatus()
    await stop.click()
    await dialog.getByText('Stopping…').first().waitFor()
    assert.deepEqual(changes.splice(0), [{ op: 'developStop', id, run: info.token }])
    status = info.current = { ...info.current, stage: 'stopped', reason: 'cancelled', log: 'draft-cancelled' }
    late()
    await (await pending.response()).finished()
    await dialog.getByText(/No verified draft/).waitFor()
    assert.ok(await dialog.getByText('Mission cancelled.', { exact: true }).isVisible())
    assert.doesNotMatch(await dialog.innerText(), /checks\.log|draft-cancelled/)
    assert.equal(await dialog.locator('pre').count(), 0)
    info.token = 'd'.repeat(32)
    await button('New mission').click()
    assert.equal(await text.inputValue(), typed)
    assert.ok(await submit.isDisabled())
    await page.setViewportSize({ width: 320, height: 550 })
    await fits()
    await choose()
    status = undefined
    start = 'normal'
    await submit.click()
    await stop.waitFor()
    assert.deepEqual(changes.splice(0), [startRequest()])
    const result = ready(info.token)
    await checkResearchers(page, { info, result, dialog, stop, fits })
    assert.match(await dialog.innerText(), /Reported tokens · 12,345 \(2 \/ 3 Attempts\)/)
    assert.equal(await dialog.locator('pre,[data-fake]').count(), 0)
    await fits()
    await close()
    await open()
    await stop.waitFor()
    assert.ok((await dialog.innerText()).includes(goal))
    await dialog.locator('.hex-roles[open] summary').click()
    info.current = { ...result, stage: 'verifying', checkStage: 'proof', reason: 'proof', log: 'draft-ignored' }
    await dialog.getByRole('heading', { name: 'Rattle proof and verdict', exact: true }).waitFor()
    assert.ok(!(await dialog.innerText()).includes(revision))
    assert.doesNotMatch(await dialog.innerText(), /verification failed|draft-ignored|checks\.log/)
    // Reconcile four phase totals with the saved five-role receipt. Repainting
    // must not close a section the user is reading while the proof runs.
    const usage = [8381, 8144, 8222, 7486].map(reportedTokens => ({ callsUsed: 2, meteredCalls: 2, reportedTokens }))
    const task = { ...result.task, callsUsed: 8, meteredCalls: 8, reportedTokens: 32233,
      workerCalls: [2, 2, 2, 1, 1], phaseUsage: usage }
    info.current = { ...info.current, task }
    const breakdown = dialog.locator('.hex-usage')
    const roles = dialog.locator('.hex-roles')
    assert.ok(await roles.evaluate(el => !el.open))
    await roles.locator('summary').click()
    assert.equal(await roles.locator('li[data-state=saved]').count(), 5)
    assert.match(await roles.innerText(), /Reviewer.*Approved/s)
    await roles.locator('summary').click()
    await breakdown.locator('summary').click()
    await breakdown.getByText('8,381', { exact: true }).waitFor()
    assert.equal(await breakdown.locator('.hex-cost').count(), 4)
    await fits()
    info.current = { ...info.current, checkStage: 'tests' }
    await dialog.getByRole('heading', { name: 'Offline engine tests', exact: true }).waitFor()
    assert.ok(await breakdown.evaluate(el => el.open))
    assert.ok(await breakdown.getByText('7,486', { exact: true }).isVisible())
    info.current = { ...info.current, task: { ...task, reportedTokens: 31000 } }
    await breakdown.waitFor({ state: 'hidden' })
    assert.equal(await dialog.getByText('8,381', { exact: true }).count(), 0)
    info.current = { ...result, stage: 'verifying', checkStage: 'proof' }
    await dialog.getByRole('heading', { name: 'Rattle proof and verdict', exact: true }).waitFor()
    assert.equal(await dialog.locator('.develop-result').innerHTML(), '')
    assert.equal(await dialog.locator('.develop-pr,.develop-diff').count(), 0)
    for (const invalid of [{ run: 'f'.repeat(32) }, { base: revision }, { files: [second] }, { revision: pin },
      { task: { completed: 3, reviewState: 'requested' } }]) {
      status = { ...result, ...invalid }
      await dialog.getByText(/Mission details changed/).waitFor()
      assert.equal(await dialog.locator('pre,[data-fake]').count(), 0)
      await close()
      await open()
      await stop.waitFor()
    }
    status = info.current = { ...result, reason: 'proof', log: 'draft-ignored' }
    await dialog.getByText('Rattle checks passed').first().waitFor()
    assert.doesNotMatch(await dialog.innerText(), /verification failed|draft-ignored|checks\.log/)
    assert.ok((await dialog.innerText()).includes(revision))
    assert.ok((await dialog.innerText()).includes(result.branch))
    await dialog.getByText('View diff').click()
    assert.equal(await dialog.locator('pre').textContent(), diff)
    assert.equal(await dialog.locator('[data-fake]').count(), 0)
    const stats = dialog.locator('.develop-diff summary')
    assert.match(await stats.innerText(), /Changed files · 1.*\+1.*−1/s)
    const colors = await dialog.locator('pre').evaluate(pre =>
      ['.diff-add', '.diff-remove', '.diff-hunk'].map(name => getComputedStyle(pre.querySelector(name)).backgroundColor))
    assert.equal(new Set(colors).size, 3)
    const preview = dialog.locator('.develop-pr')
    assert.ok(!(await preview.evaluate(el => el.open)))
    await dialog.getByText('View diff').click()
    await copyDraft(page, preview, pr)
    assert.equal(await dialog.locator('a,[data-fake]').count(), 0)
    await fits()
    await page.setViewportSize({ width: 390, height: 720 })
    await fits()
    await page.setViewportSize({ width: 1280, height: 800 })
    await fits()
    await close()
    const multi = diff + 'diff --git a/' + second + ' b/' + second + '\nindex 12345..67890 100644\n' +
      '--- a/' + second + '\n+++ b/' + second + '\n@@ -5,3 +5,4 @@ fn run() {\n unchanged\n---\n-old\n+++\n+new\n+' +
      'long'.repeat(120) + '\n\\ No newline at end of file\n'
    info.current = { ...result, files: [file, second], diff: multi, pr: undefined }
    await open()
    await stats.waitFor()
    assert.match(await stats.innerText(), /Changed files · 2.*\+4.*−3/s)
    assert.equal(await preview.count(), 0)
    await stats.press('Enter')
    assert.equal(await dialog.locator('pre').textContent(), multi)
    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({ width, height: 680 })
      await fits()
      assert.ok(await dialog.locator('pre').evaluate(el => el.scrollWidth <= el.clientWidth))
    }
    await close()
    // Missing or malformed optional previews cannot offer unverified text to copy.
    for (const invalid of [{ pr: null, diff: undefined }, { pr: ['ignored'], diff: multi },
      { pr: '雪'.repeat(11000), diff: diff.slice(0, -40) }, { pr: '  ', diff: '+++ fake\n' }]) {
      info.current = { ...result, ...invalid }
      await open()
      await dialog.getByText('Rattle checks passed').first().waitFor()
      assert.equal(await dialog.locator('.develop-pr,.develop-diff,[data-fake]').count(), 0)
      await close()
    }
    info.current = result
    // The recovered scope stays pinned. A new mission uses the current revision.
    info.base = 'e'.repeat(40)
    await open()
    await dialog.getByText('Rattle checks passed').first().waitFor()
    await dialog.locator('.develop-scope summary').click()
    assert.ok((await dialog.innerText()).includes(pin))
    await button('New mission').click()
    await text.waitFor()
    assert.ok((await dialog.innerText()).includes(info.base))
    assert.ok(await submit.isDisabled())
    await close()
    info.base = pin
    info.current = { ...result, stage: 'verifying' }
    const old = delayStatus()
    await open()
    const previous = await waitStatus()
    await page.goto(base + '/#/chats/' + other)
    await dialog.waitFor({ state: 'hidden' })
    await page.locator('#view:not([inert]) #compose textarea').fill('Different question')
    await open()
    await text.waitFor()
    old()
    await (await previous.response()).finished()
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    assert.equal(await text.inputValue(), 'Different question')
    assert.equal(await dialog.locator('pre').count(), 0)
    await close()
    await page.goto(base + '/#/chats/' + id)
    await page.waitForFunction(value => document.querySelector('#compose textarea')?.value === value, typed)
    assert.deepEqual(changes, [])
    await checkRecheck(page, { id, info, result, open, close, fits, dialog, draft, shortcut })
    assert.deepEqual(changes, [])
    model.config.provider = 'offline'
    model.config.model = ''
    info.current = null
    await reload()
    await open()
    await checkConnected(dialog)
    await close()
    info.current = { ...result, stage: 'mission', task: { completed: 1, callsUsed: 2, meteredCalls: 3, reportedTokens: 10 } }
    status = undefined
    await open()
    await stop.waitFor()
    assert.doesNotMatch(await dialog.innerText(), /Reported tokens/)
    await stop.click()
    await dialog.getByText('Stopping…').first().waitFor()
    assert.deepEqual(changes, [{ op: 'developStop', id, run: info.token }])
    await close()
    const proof = 'Rattle verification failed. Check the host log before starting another mission.'
    const fallback = 'No verified draft was produced. Your checkout is unchanged.'
    const log = 'draft-Job_27'
    const failure = async (reason, directory, explanation, path = '') => {
      info.current = { ...result, stage: 'stopped', reason, log: directory, tenant: 'wrong-tenant' }
      await open()
      await dialog.getByText(fallback, { exact: true }).waitFor()
      if (explanation) await dialog.getByText(explanation, { exact: true }).waitFor()
      else assert.equal(await dialog.locator('.develop-stop').count(), 0)
      const body = await dialog.innerText()
      if (path) assert.ok(body.includes(path))
      else assert.doesNotMatch(body, /checks\.log|draft-Job|wrong-tenant/)
      assert.doesNotMatch(body, /host-output|__proto__|Rattle checks passed/)
      assert.equal(await dialog.locator('a,[data-fake],.develop-diff,.develop-pr').count(), 0)
      await fits()
      await close()
    }
    await page.setViewportSize({ width: 320, height: 550 })
    await failure('proof', log, proof, 'build/chat-develop/default/' + log + '/checks.log')
    for (const [reason, explanation] of [
      ['setup', 'Mission setup failed.'], ['tests', 'The offline engine tests failed.'],
      ['review', 'The proposal did not pass review.'], ['interrupted', 'The mission was interrupted.'],
    ]) await failure(reason, log, explanation)
    for (const reason of [undefined, '__proto__', ['proof'], '<a data-fake>host-output</a>'])
      await failure(reason, log)
    for (const invalid of [undefined, 'draft-../host-output', 'draft-' + 'd'.repeat(65), [log], 'draft-Job\n', 'unknown'])
      await failure('proof', invalid, proof)
    user.tenant = 'team_A-2'
    await reload()
    assert.equal(await shortcut.count(), 0)
    disconnected = true
    await checkBridgeCommand(page, { open, dialog, fits }, 'team_A-2')
    await close()
    disconnected = false
    await failure('proof', log, proof, 'build/chat-develop/team_A-2/' + log + '/checks.log')
    user.tenant = '../wrong-tenant'
    await reload()
    disconnected = true
    await checkBridgeCommand(page, { open, dialog, fits }, null)
    await close()
    disconnected = false
    await failure('proof', log, proof)
    assert.deepEqual(changes.splice(0), [{ op: 'developStop', id, run: info.token }])
    user.tenant = 'default'
    Object.assign(model.config, { provider: 'codex', model: 'Codex' })
    info.current = null
    await page.setViewportSize({ width: 1280, height: 800 })
    await reload()
    await checkPanelActions(page, { id, info, changes, draft, open, close, ready, dialog })
    console.log('PASS  scoped Hex missions require explicit consent, preserve chat, recover starts and reject stale results')
  } finally {
    await page.unroute(base + '/api', handler)
    await page.setViewportSize(size)
    await page.evaluate(lang => lang === null ? localStorage.removeItem('ratchet.language')
      : localStorage.setItem('ratchet.language', lang), language)
  }
}

// Keep the real clipboard out of this fixture, including on failure.
async function copyDraft(page, preview, expected) {
  const copy = preview.getByRole('button', { name: 'Copy text', exact: true })
  const value = preview.getByRole('region', { name: 'PR draft', exact: true })
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writes: [], async writeText(text) { this.writes.push(text) },
    } })
  })
  const writes = () => page.evaluate(() => navigator.clipboard.writes)
  try {
    await preview.locator('summary').press('Enter')
    assert.equal(await value.textContent(), expected)
    await copy.evaluate(el => el.click())
    await value.evaluate(el => { el.textContent = 'Different text' })
    await copy.click()
    assert.deepEqual(await writes(), [])
    await value.evaluate((el, text) => { el.textContent = text }, expected)
    await copy.click()
    assert.deepEqual(await writes(), [expected])
    await page.evaluate(() => { navigator.clipboard.writeText = async () => { throw Error('private clipboard error') } })
    await copy.press('Enter')
    await page.waitForFunction(() => getSelection()?.toString().includes('Local draft'))
    assert.doesNotMatch(await page.locator('#toast').innerText(), /private clipboard/)
    assert.deepEqual(await writes(), [expected])
  } finally {
    await page.evaluate(() => { delete navigator.clipboard })
  }
}
