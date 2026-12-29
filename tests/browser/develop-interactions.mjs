import assert from 'node:assert/strict'
import { base } from './fixture.mjs'
import { checkDisconnect } from './develop-disconnect.mjs'
import { checkMini } from './develop-mini.mjs'

export async function checkPanelActions(page, fixture) {
  const { id, info, changes, draft, open, close, ready, dialog } = fixture
  const panel = page.locator('#view > #developPanel[open]')
  const turn = 'Explain the remaining work'
  const response = 'A separate verification is still running.'
  const rows = [], sent = []
  const chat = async route => {
    const req = route.request().postDataJSON()
    const reply = data => route.fulfill({ json: { data } })
    if (req.op === 'messages' && req.id === id) return reply(rows)
    if (req.op !== 'chat') return route.fallback()
    sent.push(req)
    rows.push({ role: 'user', content: req.input, time: 1 }, { role: 'assistant', content: response, time: 2 })
    return reply(response)
  }
  await page.route(base + '/api', chat)
  try {
    const known = ready(info.token)
    info.current = { ...known, stage: 'verifying', checkStage: 'proof' }
    await open()
    await panel.getByText('Rattle proof and verdict', { exact: true }).first().waitFor()
    const contents = await panel.locator('#develop').elementHandle()
    await draft.fill(turn)
    await draft.press('Enter')
    await page.locator('#feed').getByText(response, { exact: true }).waitFor()
    assert.equal(sent.length, 1)
    assert.equal(sent[0].id, id)
    assert.equal(sent[0].input, turn)
    assert.ok(await contents.evaluate(node => node.isConnected))
    assert.ok(await panel.getByRole('button', { name: 'Stop', exact: true }).isVisible())

    const next = 'Only this new draft may prefill the next mission'
    await draft.fill(next)
    info.current = known
    await panel.getByRole('button', { name: 'New mission' }).click()
    await page.locator('#modal:modal #develop textarea').waitFor()
    assert.equal(await dialog.locator('textarea').inputValue(), next)
    assert.equal(await panel.count(), 0)
    await close()
    assert.equal(await draft.inputValue(), next)

    await open()
    await panel.locator('.develop-pr summary').click()
    await page.locator('.mode-btn').click()
    await page.locator('#quick [data-act=setMode][data-id=read]').click()
    assert.equal(await page.locator('#developPanel,.develop-pr').count(), 0)
    assert.equal(await draft.inputValue(), next)
    assert.deepEqual(changes, [], 'chatting, opening a form and reducing access must not mutate a mission')
    console.log('PASS  a chat reply keeps the live panel, new missions read the latest draft and read-only mode clears results')
    await page.locator('.mode-btn').click()
    await page.locator('#quick [data-act=setMode][data-id=ask]').click()
    await checkMini(page, fixture)
    await checkDisconnect(page, fixture)
  } finally {
    await page.unroute(base + '/api', chat)
  }
}
