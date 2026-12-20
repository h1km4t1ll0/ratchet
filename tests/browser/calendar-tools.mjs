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
    await checkHourInput(page, proof, value => { fault = value })
    await page.keyboard.press('Escape')
  } finally {
    await page.unroute(base + '/api', handler)
  }
}
