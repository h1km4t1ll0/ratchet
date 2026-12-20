import { checkReportCopy } from './report-copy.mjs'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { base, state, proof, checkpoint } from './fixture.mjs'

export async function checkLocalReports(page) {
  const name = 'hours_to_minutes'
  const prompt = 'Convert 17 hours to minutes'
  const chat = 'calc-test'
  const model = { ...state, busy: false, sessions: [{ id: chat, title: 'Warehouse' }], custom: [name], jobs: [] }
  const jobId = 'local-' + 'f'.repeat(32)
  const run = { id: jobId, executable: proof, status: 'success', ok: true, runId: '4'.repeat(32),
    time: 23, scheduledFor: 0, title: name, result: '2100' }
  const receipt = '7'.repeat(64)
  const action = { tool: 'run_tool', path: name, proof, receipt }
  const messages = [
    { role: 'user', local: true, content: prompt },
    { role: 'action', content: JSON.stringify(action) },
    { role: 'observation', content: '1020' },
    { role: 'assistant', content: '1020 minutes' },
  ]
  const discarded = [], previews = [], approvals = []
  let late, reply, fault = ''
  const handler = async route => {
    const req = route.request().postDataJSON()
    const ok = data => route.fulfill({ json: { data } })
    if (req.op === 'state') {
      if (fault === 'lost' && model.jobs.length) {
        return ok({ ...model, jobs: [{ ...model.jobs[0], executable: '2'.repeat(64) }] })
      }
      return ok(model)
    }
    if (req.op === 'messages' && req.id === 'job-' + jobId) {
      return ok([{ ...run, role: 'assistant', job: name, content: run.result }])
    }
    if (req.op === 'messages' && req.id === chat) return ok(messages)
    if (req.op === 'previewTool') return ok({ proof, output: '2100', localKind: 'decimal' })
    if (req.op === 'previewLocalReport' || req.op === 'previewRunReport' || req.op === 'previewInspectorReport') {
      previews.push(req)
      const token = String(previews.length).padStart(32, '0')
      if (late) await new Promise(resolve => { reply = resolve; late() })
      return ok({ token, proof: fault === 'digest' ? '9'.repeat(64) : proof,
        result: fault === 'question' ? '1080 minutes'
          : fault === 'quantity' ? '2160' : req.sourceKind === 'question' ? '1020 minutes' : '2100',
        sourceKind: req.sourceKind, minutes: req.minutes, tool: req.id })
    }
    if (req.op === 'enableLocalReport') {
      approvals.push(req)
      if (fault === 'expired') return route.fulfill({ json: { error: 'Report preview expired or changed. Preview it again.' } })
      const id = 'local-' + req.token
      model.jobs = [{ id, localTool: name, title: name, sourceKind: 'file', executable: proof,
        minutes: '180', next: Date.now() + 180 * 60000, paused: false }]
      if (fault === 'lost') return route.abort('failed')
      return ok(id)
    }
    if (req.op === 'discardLocalReport') {
      discarded.push(req.token)
      return ok(true)
    }
    return route.fallback()
  }
  await page.route(base + '/api', handler)
  const open = page.locator('[data-act=scheduleAnswer]')
  const form = page.locator('dialog[open] .local-report')
  const preview = form.locator('.report-preview')
  const enable = form.locator('.report-enable')
  const minutes = form.locator('[name=minutes]')
  const go = async route => {
    await checkpoint(page)
    await page.goto(base + '/#/' + route)
    await page.reload()
  }
  const fits = async () => assert.ok(await form.evaluate(f =>
    f.scrollWidth <= f.clientWidth + 1 && f.closest('dialog').scrollWidth <= f.closest('dialog').clientWidth + 1))
  try {
    await page.setViewportSize({ width: 320, height: 640 })
    await go('chats/' + chat)
    const locale = await page.evaluate(() => localStorage.getItem('ratchet.language') || 'en')
    assert.match(locale, /^[a-z]{2}$/)
    const labels = locale === 'en' ? {} : JSON.parse(readFileSync('web/locales/' + locale + '.json', 'utf8'))
    const text = label => labels[label] || label
    await open.focus()
    await page.keyboard.press('Enter')
    assert.equal(await minutes.inputValue(), '60')
    assert.equal(await enable.isVisible(), false)
    await minutes.press('Enter')
    await enable.waitFor()
    assert.equal(await form.locator('.report-review .pre').innerText(), '1020 minutes')
    assert.equal(await minutes.isDisabled(), true)
    assert.equal(previews[0].input, prompt)
    assert.equal(previews[0].sourceKind, 'question')
    assert.equal(previews[0].proof, proof)
    assert.equal(previews[0].op, 'previewRunReport')
    assert.equal(previews[0].receipt, receipt)
    assert.ok(!(await form.innerHTML()).includes(receipt))
    await fits()
    await page.keyboard.press('Enter')
    await preview.waitFor()
    assert.equal(approvals.length, 0)
    // Same question, receipt, executable and duration unit, wrong result.
    fault = 'question'
    const refused = page.waitForRequest(req => req.method() === 'POST' &&
      req.postDataJSON()?.op === 'discardLocalReport' && req.postDataJSON().token === '2'.padStart(32, '0'))
    await minutes.press('Enter')
    await form.locator('.hex-error:not(:empty)').waitFor()
    await refused
    assert.equal(await enable.isVisible(), false)
    assert.equal(await form.locator('.report-review').textContent(), '')
    assert.equal(await minutes.isEnabled(), true)
    assert.equal(approvals.length, 0)
    assert.deepEqual(previews[1], previews[0])
    assert.ok(!('expected' in previews[1]))
    assert.ok(!JSON.stringify(previews[1]).includes('1020'))
    await form.locator('[value=file]').check()
    await form.locator('[name=file]').fill('private-number.txt')
    await minutes.fill('180')
    fault = 'digest'
    await preview.click()
    await form.locator('.hex-error:not(:empty)').waitFor()
    assert.equal(await enable.isVisible(), false)
    assert.equal(await form.locator('.report-quantity').count(), 0)
    fault = 'expired'
    await preview.click()
    await enable.click()
    await form.getByText(text('Report preview expired or changed. Preview it again.')).waitFor()
    assert.equal(await enable.isVisible(), false)
    assert.equal(await form.locator('[name=file]').inputValue(), 'private-number.txt')
    fault = ''
    await preview.click()
    await enable.waitFor()
    await fits()
    const labelled = new Intl.NumberFormat(locale, {
      style: 'unit', unit: 'minute', unitDisplay: 'long', useGrouping: false, numberingSystem: 'latn',
    }).format(2100)
    assert.equal(await form.locator('.report-review .report-quantity').innerText(), labelled)
    assert.equal(await form.locator('.report-review .pre').innerText(), '2100')
    assert.equal(previews.at(-1).sourceKind, 'file')
    assert.equal(previews.at(-1).op, 'previewRunReport')
    assert.equal(previews.at(-1).receipt, receipt)
    assert.equal(previews.at(-1).minutes, '180')
    fault = 'lost'
    await enable.click()
    await form.getByText(text('Activation unconfirmed. Check status before creating another report.')).waitFor()
    assert.equal(await minutes.isDisabled(), true)
    assert.equal(await preview.isVisible(), false)
    assert.equal(await enable.innerText(), text('Check status'))
    assert.equal(approvals.length, 2)
    await fits()
    fault = ''
    await enable.press('Enter')
    await form.waitFor({ state: 'detached' })
    assert.deepEqual(approvals.map(a => Object.keys(a).sort()), Array(2).fill(['decision', 'op', 'token']))
    assert.equal(approvals[1].decision, 'enable')
    assert.notEqual(approvals[0].token, approvals[1].token)
    assert.ok(discarded.includes('1'.padStart(32, '0')))
    assert.doesNotMatch(await page.content(), /private-number/)
    await go('scripts')
    const card = page.locator('article.job').filter({ hasText: name })
    await card.locator('[data-act=pauseJob]').waitFor()
    assert.ok((await card.innerText()).includes(text('Workspace file')))
    assert.equal(await card.locator('[data-act=editJob]').count(), 0)
    model.jobs[0].revoked = true
    await page.reload()
    await card.getByText(text('Tool revoked')).waitFor()
    assert.equal(await card.locator('[data-act=runJob],[data-act=resumeJob],[data-act=pauseJob]').count(), 0)
    await page.setViewportSize({ width: 1280, height: 800 })
    await go('tools')
    await page.locator('[data-act=inspectTool]').first().click()
    await page.fill('#jobPlan [name=input]', '35')
    await page.click('[data-act=testJob]')
    await page.click('[data-act=scheduleTrial]')
    await preview.waitFor()
    await fits()
    fault = 'quantity'
    const rejected = async () => {
      const dropped = page.waitForRequest(req => req.method() === 'POST' && req.postDataJSON()?.op === 'discardLocalReport')
      await preview.click()
      assert.equal((await dropped).postDataJSON().token, String(previews.length).padStart(32, '0'))
      await form.locator('.hex-error:not(:empty)').waitFor()
      assert.equal(await enable.isVisible(), false)
      assert.equal(await form.locator('.report-review').textContent(), '')
      assert.ok(!JSON.stringify(previews.at(-1)).includes('2100'))
      assert.ok(!('expected' in previews.at(-1)))
      assert.equal(approvals.length, 2)
    }
    await rejected()
    await form.locator('[value=file]').check()
    await form.locator('[name=file]').fill('changed.txt')
    await preview.click()
    await enable.waitFor()
    assert.equal(await form.locator('.report-review .pre').innerText(), '2160')
    assert.equal(previews.at(-1).op, 'previewInspectorReport')
    assert.equal(previews.at(-1).receipt, receipt)
    assert.equal(previews.at(-1).sourceKind, 'file')
    assert.ok(!('expected' in previews.at(-1)))
    await form.locator('.report-back').click()
    await form.locator('[value=fixed]').check()
    await rejected()
    fault = ''
    const started = new Promise(resolve => { late = resolve })
    await preview.click()
    await started
    await page.keyboard.press('Escape')
    await form.waitFor({ state: 'detached' })
    const closed = page.waitForRequest(req => req.method() === 'POST' && req.postDataJSON()?.op === 'discardLocalReport')
    reply()
    await closed
    assert.equal(previews.at(-1).input, '35')
    assert.equal(previews.at(-1).sourceKind, 'input')
    assert.equal(previews.at(-1).op, 'previewInspectorReport')
    assert.equal(previews.at(-1).receipt, receipt)
    assert.equal(approvals.length, 2)
    assert.equal(await page.locator('.local-report').count(), 0)
    model.sessions.push({ id: 'job-' + jobId, title: name })
    model.jobs = [{ id: jobId, title: name, localTool: name, sourceKind: 'file', executable: proof, minutes: '180' }]
    model.history = [run]
    await go('chats/job-' + jobId)
    await page.locator('#feed .report-quantity').waitFor()
    await checkReportCopy(page, labelled, true)
    console.log('PASS  report review from chat and library, edit, stale approval, changed proof, late close and revocation')
  } finally {
    reply?.()
    await page.unroute(base + '/api', handler)
  }
}
