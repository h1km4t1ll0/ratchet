import assert from 'node:assert/strict'
import { base } from './fixture.mjs'

// Stub the clipboard before opening the dialog. Never read or replace
// anything on the real clipboard, including when a check fails.
export async function checkBridgeCommand(page, { open, dialog, fits }, tenant) {
  const command = './ratchet codex --develop src/tasks/restart.rt'
  const copy = dialog.getByRole('button', { name: 'Copy command', exact: true })
  const pre = dialog.locator('#develop pre')
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writes: [], async writeText(value) { this.writes.push(value) },
    } })
  })
  const writes = () => page.evaluate(() => navigator.clipboard.writes)
  try {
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
    const expected = tenant === 'default' ? command : 'RATCHET_TENANT=' + tenant + ' ' + command
    assert.equal(await pre.textContent(), expected)
    assert.ok(await pre.evaluate(el => el.scrollWidth <= el.clientWidth))
    await copy.click()
    assert.deepEqual(await writes(), [expected])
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
