import assert from 'node:assert/strict'
import { base } from './fixture.mjs'

const conflict = 'Task changed. Reopen it before saving.'

export async function checkRecovery(page, click, form) {
  const box = page.locator(form)
  const title = box.locator('[name=title]')
  const code = box.locator('[name=script]')
  const review = box.locator('.schedule-review')
  const apply = review.locator('.primary')
  const original = await title.inputValue()
  const changed = '\r\nfn run() {\r\n  hex::post("Saved");\r\n}'
  const calls = []
  const checks = []
  let current
  let conflictPending = false
  const handler = async route => {
    const req = route.request().postDataJSON()
    if (req.op === 'verifyScript' || req.op === 'previewScript') checks.push(req.script)
    if (req.op === 'editJob') {
      calls.push(req)
      conflictPending = true
      current ??= { ...req.base, script: changed, cron: '15 11 * * *', offset: '330',
        executable: 'b'.repeat(64), prompt: '<img src=x>' }
      return route.fulfill({ json: { error: conflict } })
    }
    if (req.op === 'state' && conflictPending) {
      conflictPending = false
      return route.fulfill({ json: { data: { jobs: [current] } } })
    }
    if (req.op === 'runJob')
      return route.fulfill({ json: { data: { id: req.id, ok: false } } })
    return route.fallback()
  }
  await page.route(base + '/api', handler)
  const width = form === '#jobPlan' ? 1280 : 375
  await page.setViewportSize({ width, height: 720 })
  const save = () => click(form + ' > .hex-bottom .primary')
  const assertFit = async () => {
    assert.ok(await review.evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth))
    assert.ok(await review.locator('h3').evaluate(el => el === document.activeElement))
    assert.equal(await review.locator('img').count(), 0)
  }
  try {
    await title.fill('Mine <em>draft</em>')
    await save()
    await review.waitFor()
    await assertFit()
    assert.equal(await apply.isEnabled(), true)
    assert.match(await review.innerText(), /Mine <em>draft<\/em>/)
    assert.equal(await review.locator('em').count(), 0)
    assert.match(await review.innerText(), /<img src=x>/)
    assert.match(await review.innerText(), /UTC\+05:30/)
    assert.equal(await review.locator('[type=radio]').count(), 0)
    await review.locator('.quiet').click()
    assert.equal(await title.inputValue(), 'Mine <em>draft</em>')
    assert.equal(await code.inputValue(), calls[0].base.script)
    await save()
    await apply.click()
    assert.deepEqual(calls[0], calls[1])
    assert.equal(await title.inputValue(), 'Mine <em>draft</em>')
    assert.equal(await code.inputValue(), changed.replaceAll('\r', ''))
    assert.equal(await box.locator('[name=cron]').inputValue(), current.cron)
    assert.equal(await box.locator('#localTime').inputValue(), '11:15')
    assert.match(await box.locator('.plan-time').innerText(), /UTC\+05:30/)
    assert.equal(await box.locator('#jobSummary').textContent(), '')
    await click(form + ' [data-act=verifyJob]')
    await box.locator('#jobSummary .proof').waitFor()
    await click(form + ' [data-act=testJob]')
    await box.locator('.dry-run').waitFor()
    assert.deepEqual(checks, [changed, changed])
    const previous = current
    current = { ...previous, title: 'Saved elsewhere', script: 'fn run() { hex::post("' + 'x'.repeat(300) + '"); }',
      executable: 'c'.repeat(64) }
    const mine = 'fn run() { hex::post("New draft"); }'
    await code.fill(mine)
    await save()
    await review.waitFor()
    await assertFit()
    assert.equal(calls.length, 3)
    assert.deepEqual(calls[2].base, previous)
    assert.equal(calls[2].script, mine)
    assert.equal(calls[2].prompt, previous.prompt)
    assert.equal(calls[2].offset, previous.offset)
    assert.equal(await apply.isDisabled(), true)
    await box.evaluate(el => el.requestSubmit())
    const name = review.locator('[name=resolve-title][value=draft]')
    await name.focus()
    await name.press('Space')
    if (form === '#chatEdit') {
      await click('.live-job [data-act=runJob]')
      await page.waitForFunction(() => document.querySelector('#toast').textContent === 'Task failed with an error')
      assert.equal(await name.isChecked(), true)
      assert.equal(await review.isVisible(), true)
    }
    assert.equal(await apply.isDisabled(), true)
    await review.locator('[name=resolve-script][value=saved]').check()
    await apply.click()
    assert.equal(await title.inputValue(), 'Mine <em>draft</em>')
    assert.equal(await code.inputValue(), current.script)
    assert.equal(await box.locator('#jobSummary').textContent(), '')
    assert.equal(await box.locator('.dry-run').isVisible(), false)
    assert.equal(calls.length, 3)
    await save()
    await box.locator('.hex-error').getByText(conflict, { exact: true }).waitFor()
    assert.equal(calls.length, 4)
    assert.deepEqual(calls[3].base, current)
    assert.equal(calls[3].script, current.script)
    assert.equal(calls[3].title, 'Mine <em>draft</em>')
    assert.equal(calls[0].base.title, original)
  } finally {
    await page.unroute(base + '/api', handler)
  }
  console.log('PASS  schedule review, exact script, repeat conflict and explicit save at', width)
}
