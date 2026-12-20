import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { base, state } from './fixture.mjs'

export async function checkToolRemoval(page) {
  const id = 'weekly_totals'
  const job = 'local-' + '3'.repeat(32)
  const generation = '6'.repeat(32)
  const valid = { id, reports: job, generation }
  const model = { ...state, custom: [id] }
  const writes = [], dialogs = []
  let review, release, wake, reads = 0
  const handler = async route => {
    const req = route.request().postDataJSON()
    const reply = data => route.fulfill({ json: { data } })
    if (req.op === 'state') return reply(model)
    if (req.op === 'reviewToolRemoval') {
      reads++
      if (wake) {
        const ready = wake
        wake = null
        await new Promise(resolve => { release = resolve; ready() })
      }
      return reply(review)
    }
    if (req.op === 'deleteTool') {
      writes.push(req)
      return route.fulfill({ json: { error: 'The tool or its reports changed. Review the removal again.' } })
    }
    return route.fallback()
  }
  const accept = dialog => {
    dialogs.push(dialog.message())
    return dialog.accept()
  }
  await page.route(base + '/api', handler)
  page.on('dialog', accept)
  const go = route => page.evaluate(r => { location.hash = '#/' + r }, route)
  try {
    await go('skills')
    await page.waitForSelector('#skillFilter')
    await go('tools')
    const remove = page.locator('[data-act=deleteTool][data-id="' + id + '"]')
    await remove.waitFor()
    const settled = () => page.waitForFunction(() => !document.querySelector('[data-act=deleteTool]')?.hasAttribute('aria-busy'))
    const malformed = [
      null, { ...valid, id: 'another' }, { ...valid, reports: [job] }, { ...valid, generation: '' },
      { ...valid, reports: job + ',' + job }, { ...valid, reports: job + ',local-' + '2'.repeat(32) },
    ]
    for (const data of malformed) {
      review = data
      await remove.press('Enter')
      await settled()
    }
    assert.equal(reads, malformed.length)
    assert.deepEqual(dialogs, [])
    review = valid
    const ready = new Promise(resolve => { wake = resolve })
    const old = await remove.elementHandle()
    await remove.press('Enter')
    await ready
    await remove.press('Enter')
    await go('skills')
    await page.waitForSelector('#skillFilter')
    release()
    await page.waitForFunction(el => !el.hasAttribute('aria-busy'), old)
    assert.equal(reads, malformed.length + 1)
    assert.deepEqual(writes, [])
    assert.deepEqual(dialogs, [])
    await go('tools')
    await remove.waitFor()
    await remove.press('Enter')
    const locale = await page.evaluate(() => localStorage.getItem('ratchet.language') || 'en')
    assert.match(locale, /^[a-z]{2}$/)
    const labels = locale === 'en' ? {} : JSON.parse(readFileSync('web/locales/' + locale + '.json', 'utf8'))
    const error = 'The tool or its reports changed. Review the removal again.'
    await page.waitForFunction(text => document.querySelector('#toast').textContent === text, labels[error] || error)
    await settled()
    assert.equal(dialogs.length, 1)
    assert.match(dialogs[0], /weekly_totals/)
    assert.doesNotMatch(dialogs[0], /[a-f0-9]{32}/)
    assert.deepEqual(writes, [{ op: 'deleteTool', ...valid, decision: 'delete' }])
    assert.ok(await remove.isVisible())
    console.log('PASS  invalid, duplicated and delayed removal reviews never authorize a deletion or retry')
  } finally {
    release?.()
    page.off('dialog', accept)
    await page.unroute(base + '/api', handler)
  }
}
