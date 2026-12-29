import assert from 'node:assert/strict'
import { base } from './fixture.mjs'

// Hold the normal status read across layout changes. Restoring the panel
// must preserve this same read, the draft and the user's open disclosures.
export async function checkMini(page, { id, info, draft, open, close, ready, dialog, changes }) {
  const size = page.viewportSize()
  const typed = await draft.inputValue()
  const original = info.current
  const done = { ...ready(info.token), elapsedSeconds: 3725 }
  const initial = { ...done, stage: 'verifying', checkStage: 'proof', proofStep: 'theorem', elapsedSeconds: 90 }
  const panel = page.locator('#developPanel')
  const mini = page.locator('#compose .develop-mini')
  const button = panel.getByRole('button', { name: 'Keep watching in chat', exact: true })
  const restore = mini.getByRole('button', { name: /Show progress/ })
  const calls = []
  let release
  const held = new Promise(resolve => { release = resolve })
  const status = async route => {
    const request = route.request().postDataJSON()
    if (request.op !== 'developStatus') return route.fallback()
    calls.push(request)
    await held
    await route.fulfill({ json: { data: done } })
  }
  await page.route(base + '/api', status)
  try {
    await page.setViewportSize({ width: 320, height: 640 })
    info.current = initial
    await open()
    await panel.locator('.develop-scope summary').click()
    const node = await panel.elementHandle()
    await button.waitFor()
    assert.ok(await button.isVisible())
    await button.press('Enter')
    await restore.waitFor()
    assert.equal(await dialog.count(), 0)
    assert.equal(await page.locator('#compose .develop-return').count(), 0)
    assert.ok(await draft.isEditable())
    assert.match(await mini.innerText(), /2 \/ 3 · Proving the engine/)
    assert.equal(await mini.getAttribute('data-passed'), null)
    assert.equal(await mini.locator('time').textContent(), '01:30')
    await draft.fill('Write while Hex works')
    await page.setViewportSize({ width: 1200, height: 760 })
    await restore.click()
    assert.ok(await node.evaluate(el => el.isConnected && el.open && !el.matches(':modal')))
    assert.ok(await panel.locator('.develop-scope').evaluate(el => el.open))
    await button.click()
    await page.setViewportSize({ width: 320, height: 640 })
    await restore.waitFor()
    assert.ok(await mini.evaluate(el => {
      const box = el.getBoundingClientRect()
      return box.left >= 0 && box.right <= innerWidth && el.scrollWidth <= el.clientWidth &&
        box.bottom <= document.querySelector('#compose textarea').getBoundingClientRect().top
    }))
    await page.locator('#top [data-act=menu]').click()
    await page.locator('main[inert]').waitFor({ state: 'attached' })
    release()
    await mini.getByText('Rattle checks passed', { exact: true }).waitFor()
    assert.equal(await mini.getAttribute('data-passed'), '')
    await page.keyboard.press('Escape')
    await page.locator('main[inert]').waitFor({ state: 'detached' })
    assert.equal(await mini.locator('time').textContent(), '1:02:05')
    await restore.click()
    await page.locator('#developPanel:modal .develop-pr').waitFor()
    assert.equal(await panel.locator('.develop-pr [role=region]').textContent(), done.pr)
    assert.equal(await draft.inputValue(), 'Write while Hex works')
    await close()
    assert.deepEqual(calls, [{ op: 'developStatus', id, run: done.run }])
    await checkCompactReconnect(page, { initial, open, close, dialog, button, mini, restore })
    await open()
    await button.click()
    await mini.getByRole('button', { name: 'Close', exact: true }).click()
    assert.equal(await page.locator('#developPanel,.develop-mini').count(), 0)
    assert.equal(await draft.inputValue(), 'Write while Hex works')
    await draft.fill(typed)
    assert.deepEqual(changes, [])
    console.log('PASS  compact Hex status preserves the live read, chat draft and review across a mobile drawer and resize')
  } finally {
    release()
    info.current = original
    await page.unroute(base + '/api', status)
    await page.setViewportSize(size)
  }
}

async function checkCompactReconnect(page, { initial, open, close, dialog, button, mini, restore }) {
  let release, looking = false
  const held = new Promise(resolve => { release = resolve })
  const handler = async route => {
    const req = route.request().postDataJSON()
    if (req.op === 'developStatus') return route.fulfill({ status: 503, json: {} })
    if (req.op !== 'developInfo' || !looking) return route.fallback()
    await held
    const current = { ...initial, workerDelayed: true }
    return route.fulfill({ json: { data: { base: current.base, files: current.files, current,
      token: 'a'.repeat(32), busy: true } } })
  }
  await page.route(base + '/api', handler)
  try {
    await open()
    const check = dialog.getByRole('button', { name: 'Check status', exact: true })
    await check.waitFor()
    looking = true
    await check.click()
    await button.click()
    await page.locator('#top [data-act=menu]').click()
    await page.locator('main[inert]').waitFor({ state: 'attached' })
    release()
    await mini.getByText('Waiting for an update', { exact: true }).waitFor()
    await page.keyboard.press('Escape')
    await restore.click()
    await dialog.getByRole('button', { name: 'Stop', exact: true }).waitFor()
    await close()
  } finally {
    release()
    await page.unroute(base + '/api', handler)
  }
}
