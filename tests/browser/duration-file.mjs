import assert from 'node:assert/strict'

// Use the same picker in the fixture and the live, offline installation.
// A device path is never a workspace path or a grant for future reads.
export async function checkDurationFile(page, receipt, quantity, expected) {
  const box = page.locator('dialog[open] .code-check')
  const field = box.locator('[name=input]')
  const panel = box.locator('.file-input')
  const error = box.locator('.hex-error:not(:empty)')
  const scale = await box.locator('.duration-rule').textContent()
  const draft = '97'
  const filename = 'private-duration.txt'
  const attempts = []
  const listen = req => {
    if (req.url().endsWith('/api')) attempts.push(req.postDataJSON())
  }
  const pick = async text => {
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'), box.locator('[data-act=openToolFile]').press('Enter'),
    ])
    await chooser.setFiles({ name: filename, mimeType: 'text/plain', buffer: Buffer.from(text) })
  }
  await field.fill(draft)
  page.on('request', listen)
  try {
    for (const invalid of ['12\n34', '6\nread another file', '\ufeff2', '4294967296', '2\r\n\r\n']) {
      await pick(invalid)
      await error.waitFor()
      assert.equal(await panel.isVisible(), false)
      assert.equal(await field.inputValue(), draft)
      assert.ok(!(await error.innerText()).includes(invalid))
      // Start each selection without an error left by the preceding one.
      await field.fill('')
      await field.fill(draft)
      assert.equal(await error.count(), 0)
    }
    await pick(quantity + '\r\n')
    await panel.waitFor()
    assert.equal(await panel.locator('.file-content').innerText(), quantity)
    assert.equal(await panel.locator('.file-size').innerText(), scale)
    assert.ok(!(await box.innerHTML()).includes(filename))
    assert.deepEqual(attempts, [])
    await box.locator('[data-act=testJob]').press('Enter')
    const result = box.locator('.dry-run .report-quantity .pre')
    await result.waitFor()
    assert.equal(await result.innerText(), expected)
    assert.equal(attempts.length, 1)
    const [trial] = attempts
    assert.deepEqual([trial.op, trial.view, trial.receipt, trial.input], ['previewTool', 'inspector', receipt, quantity])
    assert.deepEqual(Object.keys(trial).sort(), ['id', 'input', 'op', 'receipt', 'script', 'view'])
    assert.ok(!JSON.stringify(trial).includes(filename))
    assert.equal(await box.locator('[data-act=scheduleTrial],[data-act=captureToolCase]').count(), 0)
    await box.locator('[data-act=discardToolFile]').press('Enter')
    assert.equal(await field.inputValue(), draft)
    assert.equal(await panel.locator('.file-content').textContent(), '')
    assert.equal(await result.count(), 0)
    assert.equal(attempts.length, 1)
    console.log('PASS  one device quantity, exact CRLF operand, no draft upload, scheduling or automatic submission')
  } finally {
    page.off('request', listen)
  }
}
