import assert from 'node:assert/strict'

// The browser can read only the chosen file. Test the API boundary separately
// from the fixture's response. No local path, filename or manual draft is sent.
export async function checkFileInput(page) {
  const box = page.locator('#jobPlan')
  const field = box.locator('[name=input]')
  const open = box.locator('[data-act=openToolFile]')
  const receipt = box.locator('.file-input')
  const run = box.locator('[data-act=testJob]')
  const discard = box.locator('[data-act=discardToolFile]')
  const events = []
  const listen = req => {
    if (req.url().endsWith('/api')) events.push(req.postDataJSON())
  }
  const pick = async buffer => {
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), open.press('Enter')])
    assert.equal(chooser.isMultiple(), false)
    await chooser.setFiles({ name: 'private-note.txt', mimeType: 'text/plain', buffer })
  }
  const size = page.viewportSize()
  await page.setViewportSize({ width: 320, height: 630 })
  await page.waitForSelector('#jobPlan [name=input]')
  await field.fill('unfinished manual input')
  page.on('request', listen)
  try {
    for (const data of [Buffer.alloc(16385, 65), Buffer.from([0xc3, 0x28]), Buffer.from('a\0b')]) {
      await pick(data)
      await box.locator('.hex-error:not(:empty)').waitFor()
      assert.equal(await receipt.isVisible(), false)
      assert.equal(await field.inputValue(), 'unfinished manual input')
      assert.equal(await run.isEnabled(), true)
    }
    const input = '\ufeff<svg>\r\nПривет 🚄\r'
    await pick(Buffer.from(input))
    await discard.waitFor()
    assert.equal(await field.isVisible(), false)
    assert.equal(await receipt.locator('svg:not(button svg)').count(), 0)
    assert.ok((await receipt.textContent()).includes(String(Buffer.byteLength(input))))
    assert.ok((await receipt.textContent()).includes('\\r\\n'))
    assert.ok(await box.evaluate(form => form.scrollWidth <= form.clientWidth))
    assert.deepEqual(events, [])
    await box.locator('[data-act=verifyJob]').click()
    await box.locator('#jobSummary .build-ok').waitFor()
    assert.deepEqual(events.map(x => [x.op, x.input]), [['verifyTool', '']])
    await run.click()
    await box.locator('.dry-run:visible').waitFor()
    assert.deepEqual(events.map(x => x.op), ['verifyTool', 'previewTool'])
    assert.equal(events[1].input, input)
    assert.doesNotMatch(JSON.stringify(events), /private-note|unfinished manual/)
    assert.equal(await box.locator('[data-act=captureToolCase]').count(), 0)
    await discard.press('Enter')
    assert.equal(await field.inputValue(), 'unfinished manual input')
    assert.ok(await field.evaluate(node => document.activeElement === node))
    assert.equal(await box.locator('#jobSummary .proof').count(), 0)
    assert.equal(await box.locator('.dry-run').isVisible(), false)
    assert.equal(await box.locator('.dry-run').textContent(), '')
    await pick(Buffer.alloc(16384, 65))
    await discard.waitFor()
    assert.ok(await box.evaluate(form => form.scrollWidth <= form.clientWidth))
    await discard.click()
    assert.equal(events.length, 2)
    await pick(Buffer.from('private attachment'))
    await discard.waitFor()
    await page.keyboard.press('Escape')
    await box.waitFor({ state: 'detached' })
    assert.doesNotMatch(await page.locator('#modal').textContent(), /private attachment|unfinished manual/)
    assert.equal(events.length, 2)
  } finally {
    page.off('request', listen)
    await page.setViewportSize(size)
  }
  const inspect = page.locator('.tool-shortcuts [data-act=inspectTool]')
  await inspect.click()
  // The native picker can outlive the form that opened it.
  const [dialog] = await Promise.all([page.waitForEvent('filechooser'), open.press('Enter')])
  await page.keyboard.press('Escape')
  await box.waitFor({ state: 'detached' })
  await inspect.click()
  await field.waitFor()
  await dialog.setFiles({ name: 'late.txt', mimeType: 'text/plain', buffer: Buffer.from('old picker') })
  assert.equal(await field.inputValue(), '')
  assert.equal(await receipt.isVisible(), false)
  assert.doesNotMatch(await box.textContent(), /old picker/)
  console.log('PASS  closing the inspector drops private inputs and ignores the earlier file picker')
  console.log('PASS  local text selection, exact UTF-8 bytes, explicit submission and manual draft recovery')
}

export async function checkReplacedTool(page, click, messages, requests) {
  messages.length = 0
  messages.push(
    { role: 'user', local: true, content: 'Is this at least 3 words: one two' },
    { role: 'action', content: JSON.stringify({ tool: 'run_tool', path: 'word_count', proof: 'a'.repeat(64), receipt: '7'.repeat(64) }) },
    { role: 'observation', content: 'false' },
    { role: 'assistant', content: 'No' },
  )
  await click('#rail [data-act=new]')
  const inspect = page.locator('.saved-run [data-act=inspectTool]')
  await inspect.waitFor()
  const start = requests.length
  await inspect.click()
  await page.getByText('The executable changed. Reopen this tool.', { exact: true }).waitFor()
  assert.deepEqual(requests.slice(start), ['toolSource', 'verifyTool'])
  assert.equal(await page.locator('.code-check').count(), 0)
  console.log('PASS  a chat receipt cannot open same-name replacement code for new input')
}
