import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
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
  const inline = form === '#chatEdit'
  const ru = JSON.parse(readFileSync('web/locales/ru.json'))
  let release
  const pending = new Promise(resolve => { release = resolve })
  const switchTo = async language => {
    await click('#top .language')
    await click('[data-language=' + language + ']')
    await page.waitForSelector('html[lang=' + language + ']')
  }
  let current
  let conflictPending = false
  const handler = async route => {
    const req = route.request().postDataJSON()
    if (req.op === 'verifyScript' || req.op === 'previewScript') checks.push(req.script)
    if (req.op === 'editJob') {
      calls.push(req)
      if (inline && calls.length === 1) await pending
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
    const sent = page.waitForRequest(r => r.url() === base + '/api' && r.postDataJSON().op === 'editJob')
    await save()
    await sent
    if (inline) {
      await switchTo('ru')
      assert.equal(await box.getAttribute('aria-busy'), 'true')
      assert.equal(await box.locator(':scope > .hex-bottom .primary').textContent(), ru.Saving)
      release()
    }
    await box.locator(':scope > .schedule-review, :scope > .hex-error:not(:empty)').first().waitFor()
    assert.equal(await review.count(), 1, 'Server conflicts must open a review in the current language')
    await review.waitFor()
    await assertFit()
    if (inline) {
      assert.equal(await review.locator('h3').textContent(), ru['Task changed elsewhere'])
      assert.equal(await box.locator(':scope > .hex-bottom .primary').textContent(), ru.Save)
      assert.equal(calls.length, 1)
      await switchTo('en')
      assert.equal(await review.locator('h3').textContent(), 'Task changed elsewhere')
      assert.equal(await apply.textContent(), 'Apply to draft')
    }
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
      await switchTo('ru')
      assert.equal(await name.isChecked(), true)
      assert.equal(await apply.isDisabled(), true)
      assert.equal(await apply.textContent(), ru['Apply to draft'])
      assert.equal(await review.locator('[data-field=script] legend').textContent(), ru['Rattle script'])
      assert.match(await review.innerText(), /Mine <em>draft<\/em>/)
      await switchTo('en')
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
    release()
    await page.unroute(base + '/api', handler)
  }
  console.log('PASS  schedule review, exact script, repeat conflict and explicit save at', width)
}
