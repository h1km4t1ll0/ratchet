import assert from 'node:assert/strict'

// Both variants matter to a byte check. Dropping the BOM or normalizing
// CRLF would change this answer from over the limit to within the limit.
export async function testToolFile(page, proof, root) {
  const box = page.locator('#jobPlan')
  const open = page.locator('.saved-run [data-act=inspectTool]')
  const usage = (await root('stats')).usage.count
  await page.setViewportSize({ width: 320, height: 680 })
  await open.press('Enter')
  const picker = box.locator('[data-act=openToolFile]')
  await picker.waitFor()
  const bytes = Buffer.from('\ufeffПрив\r\n')
  assert.equal(bytes.length, 13)
  const [dialog] = await Promise.all([page.waitForEvent('filechooser'), picker.click()])
  await dialog.setFiles({ name: 'notice.txt', mimeType: 'text/plain', buffer: bytes })
  await page.waitForSelector('.file-input:visible')
  assert.equal(await box.locator('.dry-run').isVisible(), false)
  await box.locator('[data-act=testJob]').click()
  const result = box.locator('.dry-run')
  await result.waitFor()
  assert.equal(await result.textContent(), 'false')
  assert.equal(await box.locator('#jobSummary .proof-info code').textContent(), proof)
  assert.equal((await root('stats')).usage.count, usage)
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 1280, height: 800 })
  console.log('PASS  pinned chat receipt, local file, byte-exact trial on mobile, no provider usage')
}

export async function testLibraryRevoke(page, root, id) {
  // Start in chat. The library must still require an explicit confirmation.
  const agent = page.locator('#rail .agent-nav')
  if (!(await agent.evaluate(element => element.open))) await agent.locator('summary').click()
  await page.locator('#rail [data-id=tool]').click()
  const remove = page.locator('[data-act=deleteTool][data-id="' + id + '"]')
  await remove.waitFor()
  await page.setViewportSize({ width: 320, height: 640 })
  const cancel = page.waitForEvent('dialog').then(dialog => dialog.dismiss())
  await remove.click()
  await cancel
  assert.ok((await root('state')).custom.includes(id))
  const confirm = page.waitForEvent('dialog').then(dialog => dialog.accept())
  await remove.click()
  await confirm
  await remove.waitFor({ state: 'detached' })
  assert.ok(!(await root('state')).custom.includes(id))
  await assert.rejects(root('toolSource', { id }))
  console.log('PASS  mobile library keeps the approved tool on cancellation and revokes it on confirmation')
}
