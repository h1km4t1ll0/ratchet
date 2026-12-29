import assert from 'node:assert/strict'
import { base } from './fixture.mjs'
import { checkFocused } from './develop-focused.mjs'

// Stub the clipboard before opening the dialog. Never read or replace
// anything on the real clipboard, including when a check fails.
export async function checkBridgeCommand(page, { open, dialog, fits }, tenant) {
  const command = 'RATCHET_TENANT=' + tenant + ' ./ratchet codex --develop '
  const example = 'src/tasks/restart.rt'
  const files = dialog.getByRole('textbox', { name: 'Allowed files', exact: true })
  const examples = dialog.getByRole('group', { name: 'Example file', exact: true })
  const mentions = dialog.getByRole('group', { name: 'From your message', exact: true })
  const copy = dialog.getByRole('button', { name: 'Copy command', exact: true })
  const pre = dialog.locator('#develop pre')
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writes: [], async writeText(value) { this.writes.push(value) },
    } })
  })
  const writes = () => page.evaluate(() => navigator.clipboard.writes)
  async function empty() {
    assert.equal(await files.inputValue(), '')
    assert.equal(await files.getAttribute('aria-invalid'), 'false')
    assert.equal(await pre.textContent(), '')
    assert.ok(await copy.isDisabled())
    assert.deepEqual(await writes(), [])
  }
  try {
    if (tenant === 'default') {
      const draft = page.locator('#compose textarea')
      const typed = await draft.inputValue()
      const message = 'Compare `src/tasks/outline.rt` with src/x.rt, then (src/main.rt). Recheck src/x.rt.\n' +
        'Ignore src/credentials.rt src/tasks/secret-key.rt /tmp/src/abs.rt ../src/up.rt src/../src/back.rt ' +
        'https://example.invalid/src/url.rt src/inject.rt;echo $(src/shell.rt) src/other.rt.bak'
      await draft.fill(message)
      await open()
      await mentions.waitFor()
      assert.equal(await examples.count(), 0)
      assert.equal(await mentions.getByRole('button').count(), 3)
      assert.ok(await mentions.getByRole('button', { name: 'src/main.rt', exact: true }).isVisible())
      const first = mentions.getByRole('button', { name: 'src/tasks/outline.rt', exact: true })
      const second = mentions.getByRole('button', { name: 'src/x.rt', exact: true })
      await empty()
      assert.equal(await first.getAttribute('aria-pressed'), 'false')
      await first.evaluate(el => el.click())
      await empty()
      assert.equal(await first.getAttribute('aria-pressed'), 'false')
      await first.click()
      assert.equal(await first.getAttribute('aria-pressed'), 'true')
      assert.equal(await pre.textContent(), command + 'src/tasks/outline.rt')
      await second.click()
      assert.equal(await second.getAttribute('aria-pressed'), 'true')
      assert.equal(await files.inputValue(), 'src/tasks/outline.rt\nsrc/x.rt')
      assert.equal(await pre.textContent(), command + 'src/tasks/outline.rt src/x.rt')
      await first.click()
      assert.equal(await first.getAttribute('aria-pressed'), 'false')
      assert.equal(await files.inputValue(), 'src/x.rt')
      assert.equal(await pre.textContent(), command + 'src/x.rt')
      await fits()
      await dialog.getByRole('button', { name: 'Check status' }).click()
      await mentions.waitFor()
      assert.equal(await second.getAttribute('aria-pressed'), 'true')
      assert.equal(await files.inputValue(), 'src/x.rt')
      assert.equal(await pre.textContent(), command + 'src/x.rt')
      assert.deepEqual(await writes(), [])
      await page.keyboard.press('Escape')
      await dialog.waitFor({ state: 'hidden' })
      assert.equal(await draft.inputValue(), message)
      await draft.fill(typed)
    }
    await open()
    await dialog.getByText('Connect the development bridge', { exact: true }).waitFor()
    assert.ok(await dialog.getByRole('button', { name: 'Check status' }).isVisible())
    assert.equal(await dialog.getByRole('button', { name: /Select model|Start mission/ }).count(), 0)
    assert.deepEqual(await writes(), [])
    await fits()
    if (!tenant) {
      assert.equal(await pre.count(), 0)
      assert.equal(await copy.count(), 0)
      assert.doesNotMatch(await dialog.innerText(), /RATCHET_TENANT|wrong-tenant|\.\/ratchet codex/)
      return
    }
    assert.ok(await files.isVisible(), 'Choose host files before copying the command')
    await empty()
    assert.equal(await mentions.count(), 0)
    const choice = examples.getByRole('button', { name: example, exact: true })
    assert.equal(await choice.getAttribute('aria-pressed'), 'false')
    await choice.click()
    assert.equal(await choice.getAttribute('aria-pressed'), 'true')
    assert.equal(await files.inputValue(), example)
    assert.deepEqual(await writes(), [])
    const expected = command + example
    assert.equal(await pre.textContent(), expected)
    assert.ok(await pre.evaluate(el => el.scrollWidth <= el.clientWidth))
    const singleLine = await dialog.locator('.snippet small').evaluate(el =>
      el.getBoundingClientRect().height <= parseFloat(getComputedStyle(el).fontSize) * 2)
    assert.ok(singleLine, 'the terminal label must stay on one line on phones')
    await copy.click()
    assert.deepEqual(await writes(), [expected])
    const pair = 'src/tasks/outline.rt\nsrc/tasks/review.rt'
    const selected = command + pair.replace('\n', ' ')
    await files.fill(pair + '\n')
    assert.equal(await choice.getAttribute('aria-pressed'), 'false')
    assert.equal(await pre.textContent(), selected)
    await copy.evaluate(el => el.click())
    assert.deepEqual(await writes(), [expected])
    await copy.click()
    assert.deepEqual(await writes(), [expected, selected])
    await fits()
    // A disconnected refresh must not silently restore the example path.
    await dialog.getByRole('button', { name: 'Check status' }).click()
    await files.waitFor()
    assert.equal(await files.inputValue(), pair + '\n')
    assert.equal(await pre.textContent(), selected)
    const eight = Array.from({ length: 8 }, (_, i) => 'src/example_' + i + '.rt').join('\n')
    await files.fill(eight)
    assert.ok(await copy.isEnabled())
    assert.ok(await choice.isDisabled())
    for (const bad of ['', eight + '\nsrc/extra.rt', 'src/main.rt\nsrc/main.rt', 'src/../main.rt',
      'src/credentials.rt', 'src/tasks/secret-key.rt', 'src/a file.rt', 'src/a.rt; echo', 'src/a.rt\n--help',
      'src/' + 'x'.repeat(506) + '.rt', 'src/a.rt\n\nsrc/b.rt', 'src/a.rt\n<svg data-fake>']) {
      await files.fill(bad)
      assert.equal(await pre.textContent(), '')
      assert.ok(await copy.isDisabled())
      assert.equal(await files.getAttribute('aria-invalid'), String(!!bad))
      assert.equal(await choice.isDisabled(), !!bad)
    }
    await files.fill(pair)
    await files.evaluate(el => { el.value = 'src/other.rt' })
    await copy.click()
    assert.deepEqual(await writes(), [expected, selected])
    assert.equal(await dialog.locator('[data-fake]').count(), 0)
    await files.fill(pair)
    assert.equal(await pre.textContent(), selected)
    await fits()
  } finally {
    await page.evaluate(() => { delete navigator.clipboard })
  }
}

export async function checkConnected(dialog) {
  await dialog.getByText('The development bridge is connected.', { exact: true }).waitFor()
  await dialog.getByText('Select Codex for this workspace. The change also applies to other chats and scheduled tasks.',
    { exact: true }).waitFor()
  assert.equal(await dialog.locator('#develop pre,#develop textarea,#picker').count(), 0)
  assert.doesNotMatch(await dialog.innerText(), /\.\/ratchet codex/)
  assert.equal(await dialog.getByRole('button', { name: /Copy command|Start mission/ }).count(), 0)
  assert.ok(await dialog.getByRole('button', { name: 'Select model', exact: true }).isVisible())
}

export async function checkBridgePicker(page, { open, close, dialog, fits, draft, typed, model, changes }) {
  const url = page.url()
  const calls = []
  const lookup = { op: 'models', provider: 'codex', token: '' }
  const save = { op: 'connection', provider: 'codex', model: 'Codex', token: '' }
  const handler = route => {
    const req = route.request().postDataJSON()
    if (req.op !== 'models' && req.op !== 'connection') return route.fallback()
    calls.push(req)
    if (req.op === 'models') return route.fulfill({ json: { data: ['Codex'] } })
    model.config.provider = req.provider
    model.config.model = req.model
    return route.fulfill({ json: { data: true } })
  }
  const picker = dialog.locator('#picker')
  const select = picker.locator('button[type=submit]:enabled')
  await page.route(base + '/api', handler)
  try {
    await dialog.getByRole('button', { name: 'Check status' }).click()
    await checkConnected(dialog)
    await fits()
    assert.deepEqual(calls, [])
    for (const cancel of [true, false]) {
      await dialog.getByRole('button', { name: 'Select model', exact: true }).click()
      await select.waitFor()
      assert.equal(await picker.locator('[name=provider]').inputValue(), 'codex')
      assert.equal(await picker.locator('[name=model]').inputValue(), 'Codex')
      assert.ok(await picker.locator('[name=token]').isDisabled())
      assert.equal(await draft.inputValue(), typed)
      assert.equal(page.url(), url)
      assert.deepEqual(calls.splice(0), [lookup])
      assert.deepEqual(changes, [])
      if (cancel) {
        await picker.getByRole('button', { name: 'Cancel' }).click()
        await picker.waitFor({ state: 'hidden' })
        if (!(await dialog.isVisible())) await open()
        await checkConnected(dialog)
        assert.deepEqual(calls, [])
        assert.equal(model.config.provider, 'offline')
      }
    }
    await select.click()
    const goal = dialog.locator('#develop textarea')
    assert.equal(await goal.inputValue(), typed)
    assert.deepEqual(calls, [save])
    assert.equal(await dialog.locator('#develop input:checked').count(), 0)
    assert.ok(await dialog.getByRole('button', { name: 'Start mission' }).isDisabled())
    assert.equal(await draft.inputValue(), typed)
    assert.equal(page.url(), url)
    await fits()
    await close()
    assert.deepEqual(changes, [])
  } finally {
    await page.unroute(base + '/api', handler)
  }
}

// Keep the editor text when an approval expires, but never carry file
// selections or the old token into the refreshed request.
export async function checkMissionDraft(page, { open, close, dialog, fits, draft, typed, info, changes }) {
  const url = page.url()
  const id = new URL(url).hash.split('/').at(-1)
  const lookup = { op: 'developInfo', id }
  const expired = 'Review and confirm the current development request.'
  const replacement = 'src/tasks/retry.rt'
  const refreshed = { ...info, token: '9'.repeat(32), base: '8'.repeat(40), files: [info.files[1], replacement] }
  const boundary = '雪 '.repeat(1023) + 'done'
  const edited = '  Review the retry path 🔍\n\n  Keep </textarea><img data-fake> literal.\t  '
  const request = ({ token, base }, files) => ({
    op: 'developStart', id, token, base, files, input: edited.trim(), confirmed: true,
  })
  const first = request(info, info.files)
  const second = request(refreshed, [replacement])
  const calls = []
  let current = info
  let refusal = expired
  const handler = async route => {
    const req = route.request().postDataJSON()
    if (!req.op.startsWith('develop')) return route.fallback()
    calls.push(req)
    if (req.op === 'developInfo') return route.fulfill({ json: { data: current } })
    if (req.op !== 'developStart') return route.fulfill({ json: { error: 'Unexpected operation' } })
    if (req.token !== refreshed.token) {
      current = refreshed
      return route.fulfill({ json: { error: refusal } })
    }
    return route.fulfill({ json: { data: {
      run: req.token, base: req.base, files: req.files, goal: req.input, stage: 'starting',
    } } })
  }
  const goal = dialog.locator('#develop textarea')
  const box = name => dialog.getByRole('checkbox', { name, exact: true })
  const start = dialog.getByRole('button', { name: 'Start mission', exact: true })
  const limit = dialog.getByText('Shorten the goal to 4,096 bytes.', { exact: true })
  const review = dialog.getByText('Review the files again before starting.', { exact: true })
  await page.route(base + '/api', handler)
  try {
    await open()
    assert.equal(await goal.inputValue(), typed)
    for (const file of info.files) await box(file).check()
    await goal.fill(' \n\t ')
    assert.ok(await start.isDisabled())
    assert.equal(Buffer.byteLength(boundary, 'utf8'), 4096)
    await goal.fill(boundary)
    assert.ok(await start.isEnabled())
    assert.ok(await limit.isHidden())
    await goal.fill(boundary + '!')
    assert.equal(await goal.inputValue(), boundary + '!')
    assert.ok(await start.isDisabled(), '4,097 UTF-8 bytes must block submission')
    assert.ok(await limit.isVisible())
    await fits()
    await goal.fill(edited)
    assert.ok(await limit.isHidden())
    assert.ok(await start.isEnabled())
    // Scripted clicks cannot approve sharing source. The main launch
    // scenario separately exercises two trusted pointer clicks.
    await start.evaluate(el => { el.click(); el.click() })
    assert.ok(await start.isEnabled())
    assert.deepEqual(calls, [lookup])
    for (refusal of [expired, 'Review the current source revision and confirm again.', 'Source changed']) {
      if (refusal !== expired) {
        await close()
        current = info
        calls.length = 0
        await open()
        assert.equal(await goal.inputValue(), typed)
        for (const file of info.files) await box(file).check()
        await goal.fill(edited)
      }
      await start.click()
      if (refusal === 'Source changed') {
        await dialog.getByText(refusal, { exact: true }).waitFor()
        assert.deepEqual(calls, [lookup, first])
        await dialog.getByRole('button', { name: 'Check status', exact: true }).click()
      }
      await review.waitFor()
      assert.deepEqual(calls, [lookup, first, lookup])
      assert.equal(await draft.inputValue(), typed)
      assert.equal(await goal.inputValue(), edited)
      assert.equal(await dialog.locator('[data-fake],input:checked').count(), 0)
      assert.equal(await dialog.locator('.develop-pin code').textContent(), refreshed.base)
      assert.equal(await box(info.files[0]).count(), 0)
      for (const file of refreshed.files) assert.ok(await box(file).isVisible())
      assert.ok(await start.isDisabled())
      await fits()
    }
    await box(replacement).check()
    assert.ok(await start.isEnabled())
    assert.deepEqual(calls, [lookup, first, lookup])
    await start.click()
    await dialog.getByRole('button', { name: 'Stop', exact: true }).waitFor()
    await close()
    assert.deepEqual(calls, [lookup, first, lookup, second])

    current = info
    await open()
    assert.equal(await goal.inputValue(), typed)
    assert.ok(await review.isHidden() && await limit.isHidden())
    assert.equal(await dialog.locator('input:checked').count(), 0)
    assert.ok(await start.isDisabled())
    await close()
    assert.deepEqual(calls, [lookup, first, lookup, second, lookup])
    assert.deepEqual(changes, [])
    assert.equal(await draft.inputValue(), typed)
    assert.equal(page.url(), url)
    console.log('PASS  mission editor enforces UTF-8 limits and keeps the goal without renewing consent')
  } finally {
    await page.unroute(base + '/api', handler)
  }
  await checkFocused(page, { open, close, dialog, fits, draft, typed, info, changes })
}
