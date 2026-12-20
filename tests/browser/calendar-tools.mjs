import { checkDurationFile } from './duration-file.mjs'
import assert from 'node:assert/strict'
import { base, state, proof, checkpoint } from './fixture.mjs'
import { checkEventInput, checkHourInput } from './event-input.mjs'

// A separate inspector fixture. Text-only tools get no calendar controls.
export async function checkCalendarTools(page) {
  const name = 'minutes_to_seconds'
  const other = 'hours_to_seconds'
  const model = { ...state, custom: [name, other] }
  const receipt = '1'.repeat(64)
  let fault = ''
  const typed = []
  const handler = async route => {
    const req = route.request().postDataJSON()
    const reply = data => route.fulfill({ json: { data } })
    if (req.op === 'state') return reply(model)
    if (req.op === 'toolSource') {
      assert.equal(req.view, 'inspector')
      assert.ok([name, other].includes(req.id))
      const unitMinutes = req.id === name ? 1 : 60
      return reply({ script: req.id, receipt, calendar: { proof, receipt, unitMinutes } })
    }
    if (req.op === 'previewTool') {
      typed.push(req)
      return reply({ proof, output: fault === 'quantity' ? '10800' : '7200', localKind: 'decimal' })
    }
    if (req.op === 'verifyTool') return reply({ proof, output: '' })
    if (req.op === 'previewEventMinutes') {
      const operand = req.id === name ? req.input : '2'
      const valid = String(Number(req.input) * 60)
      const output = fault === 'output' ? '432000' : fault === 'private' ? valid + ' private meeting' : valid
      return reply({ output,
        proof: fault === 'proof' ? 'f'.repeat(64) : proof,
        operand: fault === 'quantity' ? '120' : operand })
    }
    return route.fallback()
  }
  await page.route(base + '/api', handler)
  try {
    await checkpoint(page)
    await page.goto(base + '/#/tools/' + name)
    await page.reload()
    await page.locator('#codeSource').waitFor()
    await checkEventInput(page, proof)
    await page.keyboard.press('Escape')
    await page.goto(base + '/#/tools/' + other)
    await page.locator('#codeSource').waitFor()
    const form = page.locator('#jobPlan')
    const field = form.locator('[name=input]')
    const test = form.locator('[data-act=testJob]')
    const result = form.locator('.report-quantity')
    await page.setViewportSize({ width: 320, height: 550 })
    await form.evaluate(node => { node.closest('dialog').scrollTop = 0 })
    assert.ok(await test.evaluate(button => {
      const dialog = button.closest('dialog')
      const box = button.getBoundingClientRect()
      const bounds = dialog.getBoundingClientRect()
      return box.top >= bounds.top && box.bottom <= bounds.bottom && dialog.scrollWidth <= dialog.clientWidth + 1
    }))
    assert.ok(await form.locator('.duration-rule').isVisible())
    await field.fill('2')
    assert.deepEqual(typed, [])
    fault = 'quantity'
    await test.press('Enter')
    await form.locator('.hex-error:not(:empty)').waitFor()
    assert.equal(await field.inputValue(), '2')
    assert.equal(await form.locator('.dry-run:visible, [data-act=scheduleTrial], #jobSummary .proof').count(), 0)
    fault = ''
    await test.press('Enter')
    await result.waitFor()
    assert.equal(await result.locator('.pre').innerText(), '7200')
    assert.equal(await result.innerText(), await page.evaluate(() => new Intl.NumberFormat(
      document.documentElement.lang, { style: 'unit', unit: 'second', unitDisplay: 'long', useGrouping: false,
        numberingSystem: 'latn' }).format(7200)))
    assert.equal(await form.locator('[data-act=scheduleTrial]').count(), 1)
    assert.deepEqual(typed.map(r => [r.id, r.input, r.receipt]), Array(2).fill([other, '2', receipt]))
    await field.fill('')
    assert.equal(await result.count(), 0)
    await checkHourInput(page, proof, value => { fault = value })
    fault = ''
    await checkDurationFile(page, receipt, '2', '7200')
    await page.keyboard.press('Escape')
  } finally {
    await page.unroute(base + '/api', handler)
  }
}
