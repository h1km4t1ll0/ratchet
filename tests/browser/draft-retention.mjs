import assert from 'node:assert/strict'
import { base } from './fixture.mjs'

export async function checkInlineRetention(page, click) {
  const box = page.locator('#chatEdit')
  const title = box.locator('[name=title]')
  const initial = await title.inputValue()
  const changed = 'My unsent title'
  await title.fill(changed)
  await click('#chatEdit > details:has([name=script]) > summary')
  const source = box.locator('[name=script]')
  const original = await source.inputValue()
  const script = 'fn run() { hex::post("My draft"); }'
  await source.fill(script)
  await click('#chatEdit [data-act=verifyJob]')
  await box.locator('#jobSummary .proof').waitFor()
  const edits = []
  const runs = []
  const proofs = []
  const handler = async route => {
    const req = route.request().postDataJSON()
    if (['verifyScript', 'previewScript'].includes(req.op)) proofs.push(req)
    if (req.op === 'runJob') {
      runs.push(req)
      return route.fulfill({ json: { data: { id: req.id, ok: true } } })
    }
    if (req.op === 'editJob') {
      edits.push(req)
      return route.fulfill({ json: { error: 'Task changed. Reopen it before saving.' } })
    }
    return route.fallback()
  }
  await page.route(base + '/api', handler)
  try {
    const composer = page.locator('#compose textarea')
    const note = 'Unsent message, separate from the task'
    const digest = box.locator('#jobSummary .proof-info code')
    const proof = await digest.textContent()
    assert.match(proof, /^[a-f0-9]{64}$/)
    const size = page.viewportSize()
    await composer.fill(note)
    for (const [width, language] of [[320, 'ru'], [1280, 'en']]) {
      await page.setViewportSize({ width, height: 680 })
      await click('#top .language')
      await click('[data-language=' + language + ']')
      await page.waitForSelector('html[lang=' + language + ']')
      assert.equal(await composer.inputValue(), note)
      assert.equal(await box.count(), 1)
      assert.equal(await title.inputValue(), changed)
      assert.equal(await source.isVisible(), true)
      assert.equal(await source.inputValue(), script)
      assert.equal(await digest.textContent(), proof)
    }
    assert.deepEqual([edits, runs, proofs], [[], [], []])
    await composer.fill('')
    await page.setViewportSize(size)
    await click('.live-job [data-act=editInThread]')
    assert.equal(await title.inputValue(), changed)
    const response = page.waitForResponse(r => r.url() === base + '/api' && r.request().postDataJSON().op === 'messages')
    await click('.live-job [data-act=runJob]')
    await response
    await page.waitForFunction(() => document.querySelector('#toast').textContent === 'Report ready')
    assert.equal(await source.isVisible(), true)
    assert.equal(await source.inputValue(), script)
    assert.equal(await title.inputValue(), changed)
    await box.locator('#jobSummary .proof').waitFor()
    assert.equal(await page.locator('.live-job').count(), 1)
    assert.equal(await box.count(), 1)
    assert.deepEqual(edits, [])
    assert.deepEqual(runs, [{ op: 'runJob', id: await box.getAttribute('data-job'), receipt: 'status', guard: 'c'.repeat(32) }])
  } finally {
    await page.unroute(base + '/api', handler)
  }
  await title.fill(initial)
  await source.fill(original)
  await click('#chatEdit > details:has([name=script]) > summary')
  console.log('PASS  reopening the inline editor and running the saved job keep its unsent draft and receipt')
}
