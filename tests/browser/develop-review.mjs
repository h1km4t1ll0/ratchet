import assert from 'node:assert/strict'

// Keep the real clipboard out of this fixture, including on failure.
export async function copyDraft(page, preview, expected) {
  const copy = preview.getByRole('button', { name: 'Copy text', exact: true })
  const value = preview.getByRole('region', { name: 'PR draft', exact: true })
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writes: [], async writeText(text) { this.writes.push(text) },
    } })
  })
  const writes = () => page.evaluate(() => navigator.clipboard.writes)
  try {
    await preview.locator('summary').press('Enter')
    assert.equal(await value.textContent(), expected)
    await copy.evaluate(el => el.click())
    await value.evaluate(el => { el.textContent = 'Different text' })
    await copy.click()
    assert.deepEqual(await writes(), [])
    await value.evaluate((el, text) => { el.textContent = text }, expected)
    await copy.click()
    assert.deepEqual(await writes(), [expected])
    await page.evaluate(() => { navigator.clipboard.writeText = async () => { throw Error('private clipboard error') } })
    await copy.press('Enter')
    await page.waitForFunction(() => getSelection()?.toString().includes('Local draft'))
    assert.doesNotMatch(await page.locator('#toast').innerText(), /private clipboard/)
    assert.deepEqual(await writes(), [expected])
  } finally {
    await page.evaluate(() => { delete navigator.clipboard })
  }
}

const title = 'Keep <b data-fake>findings</b> for malformed headers'
const summary = 'Treat [details](https://example.invalid) and `commands` as untrusted text.'
function report(m, extra) {
  return [
    '# Local draft for review', '', "## Hex's proposal", '', '    ' + title, '    ' + summary, '',
    '## Checked revision', '', '- Branch: ' + m.branch, '- Base: ' + m.base, '- Candidate: ' + m.revision,
    '- Codex through Ratchet, 2 provider calls', '',
    'Rattle verdict passed. The resulting executable passed the offline engine suite.', '',
    '## Development mission', '', 'The independent reviewer approved the proposed edit.', '',
    '- Source scope `' + m.files[0] + '`', '- Attempt limit 4', '',
    ...(extra ? [
      '| Role | Calls used | Limit | Metered calls | Reported tokens |',
      '| --- | ---: | ---: | ---: | ---: |',
      '| Planner | 1 | 4 | 0 / 1 | Unreported |',
      '| Source researcher | 1 | 4 | 0 / 1 | Unreported |',
      '| Boundary researcher | 1 | 4 | 0 / 1 | Unreported |',
      '| Implementer | 1 | 2 | 1 / 1 | 2,118 |', '| Reviewer | 1 | 2 | 1 / 1 | 2,066 |',
    ] : [
      '| Role | Calls used | Limit |', '| --- | ---: | ---: |',
      '| Implementer | 1 | 2 |', '| Reviewer | 1 | 2 |',
    ]),
    '', '| Phase | Metered calls | Reported tokens |', '| --- | ---: | ---: |',
    '| Implementation + review | 2 / 2 | 4,184 |', '| Total | 2 / 2 | 4,184 |', '',
    '### Matched locations in the base revision', '',
    '- `' + m.files[0] + ':40` · bytes [1940, 2121)', '',
    'Review the diff, the contracts and the behavior before publishing. Nothing was pushed or installed.', '',
  ].join('\n')
}

export async function checkReview(page, { info, result, open, close, dialog, fits }) {
  const size = page.viewportSize()
  const original = info.current
  const preview = dialog.locator('.develop-pr')
  const value = preview.getByRole('region', { name: 'PR draft', exact: true })
  const raw = preview.getByRole('button', { name: /PR\.md/ })
  const copy = preview.getByRole('button', { name: 'Copy text', exact: true })
  const fixtures = [report(result, false), report(result, true)]
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writes: [], async writeText(text) { this.writes.push(text) },
    } })
  })
  try {
    for (const [index, pr] of fixtures.entries()) {
      info.current = { ...result, pr }
      await open()
      await preview.locator('summary').click()
      assert.equal(await value.textContent(), pr)
      assert.equal(await value.getByRole('table').count(), 2)
      assert.equal(await value.getByRole('columnheader').count(), index ? 8 : 6)
      assert.equal(await value.getByRole('rowheader').count(), index ? 7 : 4)
      assert.ok(await value.getByRole('heading', { name: title, exact: true }).isVisible())
      assert.ok((await value.innerText()).includes(summary))
      assert.doesNotMatch(await value.innerText(), /##|\| ---/)
      assert.equal(await dialog.locator('a,[data-fake],img').count(), 0)
      for (const width of [320, 1280]) {
        await page.setViewportSize({ width, height: 680 })
        await fits()
        assert.ok(await value.evaluate(el => el.scrollWidth <= el.clientWidth))
      }
      await raw.press('Enter')
      assert.equal(await value.innerText(), pr)
      await raw.press('Enter')
      assert.equal(await value.getByRole('table').count(), 2)
      await copy.click()
      assert.deepEqual(await page.evaluate(() => navigator.clipboard.writes), fixtures.slice(0, index + 1))
      if (index) {
        await page.evaluate(() => { navigator.clipboard.writeText = async () => { throw Error('denied') } })
        await copy.press('Enter')
        await page.waitForFunction(text => getSelection()?.toString() === text, pr)
        assert.equal(await raw.getAttribute('aria-pressed'), 'true')
      }
      await close()
    }
    for (const malformed of [fixtures[0].replace('1 | 2 |', '1 | 2 | hidden |'),
      fixtures[0].replace(result.revision, '0'.repeat(40))]) {
      info.current = { ...result, pr: malformed }
      await open()
      await preview.locator('summary').click()
      assert.equal(await value.innerText(), malformed)
      assert.equal(await raw.count(), 0)
      assert.equal(await dialog.locator('.pr-title').count(), 0)
      await close()
    }
    console.log('PASS  Hex drafts show safe proposal text, readable usage tables and the exact original for copying')
  } finally {
    await page.evaluate(() => { delete navigator.clipboard })
    await page.setViewportSize(size)
    info.current = original
  }
}
