import assert from 'node:assert/strict'
import { base, refusal, messages, exactExample, exactOutput, requests, snippet } from './fixture.mjs'

export async function checkChatSwitch(page, click) {
  const compose = page.locator('#compose textarea')
  const send = async () => {
    const request = page.waitForRequest(r => r.method() === 'POST' && r.postDataJSON().op === 'chat')
    await compose.press('Enter')
    const { id, input } = (await request).postDataJSON()
    await page.waitForFunction(text =>
      [...document.querySelectorAll('#feed .user')].some(el => el.textContent.includes(text)) &&
      !!document.querySelector('#compose .send[type=submit]'), input)
    return id
  }
  await compose.fill('Start a conversation')
  const original = await send()
  const note = 'Keep this in the original chat'
  await compose.fill(note)
  let attempted
  let release
  const held = new Promise(resolve => { release = resolve })
  const holdNext = async route => {
    const req = route.request().postDataJSON()
    if (req.op !== 'messages' || req.id === original) return route.fallback()
    attempted = req.id
    await held
    const error = req.id === 'missing-session' ? 'Missing conversation' : 'Could not load conversation'
    await route.fulfill({ json: { error } })
  }
  await page.route(base + '/api', holdNext)
  const loading = page.waitForRequest(r => r.method() === 'POST' &&
    r.postDataJSON().op === 'messages' && r.postDataJSON().id !== original)
  let blocked
  try {
    await click('#rail [data-act=new]')
    await loading
    blocked = await compose.evaluate(input => !!input.closest('[inert]'))
  } finally {
    release()
  }
  await page.locator('#toast', { hasText: 'Could not load conversation' }).waitFor()
  assert.notEqual(attempted, original)
  assert.equal(await compose.inputValue(), note)
  await page.evaluate(() => { location.hash = '#/chats/missing-session' })
  await page.locator('#toast', { hasText: 'Missing conversation' }).waitFor()
  await page.unroute(base + '/api', holdNext)
  assert.equal(new URL(page.url()).hash, '#/chats/' + original)
  assert.equal(await compose.inputValue(), note)
  assert.equal(await send(), original, 'a failed navigation must not redirect the pending draft')
  assert.ok(blocked)
  messages.length = 0
  await click('#rail [data-act=new]')
  await page.locator('.suggestions').waitFor()
  assert.equal(await compose.inputValue(), '')
  console.log('PASS  a failed chat switch leaves the draft and subsequent message in the original chat')
}

export async function checkExampleReplay(page, click) {
  await page.setViewportSize({ width: 320, height: 720 })
  const compose = page.locator('#compose textarea')
  await compose.fill('Review a verbatim example')
  await compose.press('Enter')
  const form = page.locator('#toolPlan')
  const replay = form.locator('[data-act=replayTool]')
  await replay.waitFor()
  await page.waitForSelector('#compose .send[type=submit]')
  const sample = form.locator('.tool-example')
  assert.deepEqual(await sample.locator('code').allTextContents(), [JSON.stringify(exactExample), JSON.stringify(exactOutput)])
  assert.equal(await form.locator('.tool-code pre').textContent(), snippet.replaceAll('\n', '\r\n'))
  assert.equal(await form.locator('img').count(), 0)
  assert.ok(await form.evaluate(el => el.scrollWidth <= el.clientWidth))
  await form.locator('.tool-test summary').click()
  const editor = form.locator('textarea')
  assert.equal(await editor.inputValue(), '', 'never prefill a normalized copy')
  await editor.fill('new text')
  const sent = []
  const replies = [null, exactOutput, '<img> other', 'OK\n']
  const handle = async route => {
    const req = route.request().postDataJSON()
    if (req.token !== 'verbatim') return route.fallback()
    sent.push([req.op, req.input ?? req.decision])
    if (req.op === 'decidePlan' && req.decision === 'cancel') {
      messages.push({ role: 'assistant', content: 'Cancelled', decision: req.token })
      return route.fulfill({ json: { data: true } })
    }
    await route.fulfill({ json: { data: replies.shift() } })
  }
  await page.route(base + '/api', handle)
  await replay.click()
  await form.getByText('Ratchet server unavailable').waitFor()
  assert.equal(await sample.locator('[role=status]').textContent(), '')
  await replay.click()
  await sample.getByText('Example matched').waitFor()
  assert.equal(await editor.inputValue(), 'new text')
  assert.ok(await form.locator('.primary').isEnabled())
  await form.locator('[data-act=tryTool]').click()
  await form.locator('.dry-run:visible').waitFor()
  assert.equal(await form.locator('.dry-run').textContent(), '<img> other')
  assert.equal(await form.locator('img').count(), 0)
  assert.ok(await form.evaluate(el => el.scrollWidth <= el.clientWidth))
  await page.setViewportSize({ width: 1280, height: 800 })
  await replay.click()
  await form.getByText(/Sample output changed/).waitFor()
  assert.equal(await form.locator('.proof, .build-preview, .dry-run:visible').count(), 0)
  assert.ok(await form.locator('.primary').isDisabled())
  await click('#top .language')
  await click('[data-language=ru]')
  await form.getByText(/Результат на примере изменился/).waitFor()
  assert.ok(await form.locator('.primary').isDisabled())
  await click('#top .language')
  await click('[data-language=en]')
  await form.evaluate(node => node.requestSubmit())
  await form.locator('[data-act=cancelTool]').click()
  await form.waitFor({ state: 'detached' })
  await page.unroute(base + '/api', handle)
  assert.deepEqual(sent, [
    ['tryTool', exactExample], ['tryTool', exactExample], ['tryTool', 'new text'],
    ['tryTool', exactExample], ['decidePlan', 'cancel'],
  ])
  messages.length = 0
  await click('#rail [data-act=new]')
  await page.locator('.suggestions').waitFor()
  console.log('PASS  original tool example replays exactly, separates manual input and blocks changed output')
}

export async function checkFailedCount(page, click) {
  await page.setViewportSize({ width: 320, height: 720 })
  const input = page.locator('#compose textarea')
  await input.fill('Old preview invalidated')
  await input.press('Enter')
  const form = page.locator('#toolPlan')
  await form.locator('.proof').waitFor()
  await page.waitForSelector('#compose .send[type=submit]')
  await form.locator('.tool-test summary').click()
  await form.locator('textarea').fill('private input')
  const start = requests.length
  await form.locator('[data-act=tryTool]').click()
  await page.locator('.msg.danger', { hasText: refusal.count }).waitFor()
  assert.equal(await form.count(), 0)
  assert.ok(!requests.slice(start).includes('decidePlan'))
  assert.doesNotMatch(await page.locator('.thread').innerText(), /private input/)
  await click('#top .language')
  await click('[data-language=ru]')
  await page.locator('.msg.danger', { hasText: /единиц/ }).waitFor()
  assert.equal(await form.count(), 0)
  await click('#top .language')
  await click('[data-language=en]')
  await page.setViewportSize({ width: 1280, height: 800 })
  messages.length = 0
  await click('#rail [data-act=new]')
  await page.locator('.suggestions').waitFor()
  console.log('PASS  a disproved count closes the card without replaying the private trial or sending approval')
}

export async function checkRejectedPlans(page, click) {
  for (const [label, tool] of [['constant', true], ['weak', true], ['count', true], ['detached', false]]) {
    await page.setViewportSize({ width: tool ? 320 : 1280, height: 720 })
    const input = page.locator('#compose textarea')
    await input.fill('Old preview ' + label)
    await input.press('Enter')
    const form = page.locator(tool ? '#toolPlan' : '#chatPlan')
    await form.locator('.proof').waitFor()
    await page.waitForSelector('#compose .send[type=submit]')
    const enable = form.locator('.primary')
    if (!tool) {
      // Rejecting a manually changed source must leave the editable
      // schedule available for correction, including the original source.
      const source = form.locator('textarea[name=script]')
      await source.evaluate(el => el.closest('details').open = true)
      const original = await source.inputValue()
      await source.fill('fn run() { println!("changed"); }')
      await enable.click()
      await form.getByText(refusal[label], { exact: true }).waitFor()
      assert.ok(await source.isEditable())
      assert.ok(await enable.isEnabled())
      await source.fill(original)
    }
    await (label === 'weak' ? form.locator('[data-act=replayTool]') : enable).click()
    await form.getByText(refusal[label], { exact: true }).waitFor()
    assert.ok(await enable.isDisabled(), label)
    assert.equal(await form.locator('.proof, .build-preview, .dry-run:visible').count(), 0)
    if (tool) assert.ok(await form.locator('[data-act=tryTool]').isDisabled())
    if (!tool) {
      assert.ok(await form.locator('[data-act=revisePlan]').isEnabled())
      assert.equal(await form.locator('[data-act=cronDay]:disabled').count(), 7)
      assert.equal(await form.locator('[data-act=cronPreset]:disabled').count(), 3)
    }
    await click('#top .language')
    await click('[data-language=ru]')
    await form.getByText(label === 'count' ? /единиц/ : /Ничего не включено/).waitFor()
    assert.ok(await enable.isDisabled())
    assert.equal(await form.locator('.proof, .build-preview').count(), 0)
    assert.ok(await form.evaluate(el => el.scrollWidth <= el.clientWidth))
    await click('#top .language')
    await click('[data-language=en]')
    const start = requests.length
    await form.evaluate(el => el.requestSubmit())
    await form.locator(tool ? '[data-act=cancelTool]' : '[data-act=cancelPlan]').click()
    await form.waitFor({ state: 'detached' })
    assert.deepEqual(requests.slice(start).filter(op => op === 'decidePlan'), ['decidePlan'])
    await page.setViewportSize({ width: 1280, height: 800 })
    messages.length = 0
    await click('#rail [data-act=new]')
    // The old composer remains mounted while the new chat loads.
    await page.locator('.suggestions').waitFor()
  }
  console.log('PASS  permanent Hex refusals clear old previews without locking an edited schedule')
}

export async function checkChangedPreview(page, click) {
  for (const [width, tool] of [[320, true], [1280, false]]) {
    await page.setViewportSize({ width, height: 720 })
    const input = page.locator('#compose textarea')
    await input.fill(tool ? 'Preview a tool' : 'Preview a task')
    await input.press('Enter')
    const form = page.locator(tool ? '#toolPlan' : '#chatPlan')
    await form.locator('.proof').waitFor()
    await page.waitForSelector('#compose .send[type=submit]')
    const evidence = form.locator('.output-check')
    assert.ok(await evidence.isVisible())
    if (tool) {
      assert.match(await form.locator('.tool-example').innerText(), /Whitespace-separated words/)
      assert.ok(await form.locator('.count-check').isVisible())
    }
    assert.match(await evidence.textContent(), tool ? /another input/ : /report to the function result/)
    assert.ok(await form.evaluate(el => el.scrollWidth <= el.clientWidth))
    const action = form.locator(tool ? '[data-act=tryTool]' : '.primary')
    if (tool) {
      await form.locator('.tool-test summary').click()
      await form.locator('textarea').fill('temporary')
      await action.click()
      await form.getByText('Try again').waitFor()
      assert.ok(await action.isEnabled())
      assert.equal(await form.locator('.proof').count(), 1)
      await form.locator('textarea').fill('second attempt')
    }
    await action.click()
    await form.getByText(/changed since preview/).waitFor()
    assert.equal(await evidence.count(), 0)
    assert.equal(await form.locator('.proof, .build-preview, .dry-run:visible').count(), 0)
    assert.ok(await action.isDisabled())
    assert.ok(await form.locator('.primary').isDisabled())
    assert.ok(await form.evaluate(el => el.scrollWidth <= el.clientWidth))
    if (!tool) {
      assert.ok(await form.locator('[data-act=revisePlan]').isEnabled())
      assert.equal(await form.locator('[data-act=cronDay]:disabled').count(), 7)
      assert.equal(await form.locator('[data-act=cronPreset]:disabled').count(), 3)
    }
    await click('#top .language')
    await click('[data-language=ru]')
    await form.getByText(/проверенная программа изменилась/).waitFor()
    assert.equal(await form.locator('.proof, .build-preview').count(), 0)
    assert.ok(await form.locator('.primary').isDisabled())
    await click('#top .language')
    await click('[data-language=en]')
    const first = requests.length
    await form.evaluate(el => el.requestSubmit())
    await form.locator(tool ? '[data-act=cancelTool]' : '[data-act=cancelPlan]').click()
    await form.waitFor({ state: 'detached' })
    assert.deepEqual(requests.slice(first).filter(op => op === 'decidePlan'), ['decidePlan'])
    await page.setViewportSize({ width: 1280, height: 800 })
    messages.length = 0
    await click('#rail [data-act=new]')
    await page.locator('.suggestions').waitFor()
  }
  console.log('PASS  mismatched previews clear stale evidence and block approval while cancellation remains available')
}

export async function checkLinePreview(page, click) {
  for (const [width, unit, label, translation] of [
    [320, 'blank', 'Blank lines (including whitespace)', 'Пустые строки и строки из одних пробельных символов'],
    [1280, 'nonblank', 'Lines with non-whitespace characters', 'Строки с непробельными символами'],
  ]) {
    await page.setViewportSize({ width, height: 720 })
    const input = page.locator('#compose textarea')
    await input.fill('Review ' + unit + ' lines')
    await input.press('Enter')
    const form = page.locator('#toolPlan')
    await form.locator('.count-check').waitFor()
    await page.waitForSelector('#compose .send[type=submit]')
    const example = form.locator('.tool-example')
    assert.ok((await example.innerText()).includes(label))
    assert.ok(await form.evaluate(el => el.scrollWidth <= el.clientWidth))
    const start = requests.length
    await click('#top .language')
    await click('[data-language=ru]')
    await example.getByText(translation).waitFor()
    assert.ok(await form.evaluate(el => el.scrollWidth <= el.clientWidth))
    assert.ok(await form.locator('.primary').isEnabled())
    await form.locator('[data-act=cancelTool]').click()
    await form.waitFor({ state: 'detached' })
    assert.deepEqual(requests.slice(start).filter(op => ['tryTool', 'decidePlan'].includes(op)), ['decidePlan'])
    await input.fill('Count a workspace file')
    await input.press('Enter')
    const receipt = page.locator('.file-count')
    await receipt.getByText('Подсчёт проверен локально').waitFor()
    assert.match(await receipt.innerText(), /Строки с непробельными символами · 2/)
    assert.match(await receipt.innerText(), /смена\.log/)
    assert.ok(await receipt.evaluate(el => el.scrollWidth <= el.clientWidth && el.clientWidth <= innerWidth))
    await page.waitForSelector('#compose .send[type=submit]')
    const before = requests.length
    await receipt.locator('[data-act=reuseCount]').press('Enter')
    const query = page.locator('#countQuery')
    await query.waitFor()
    assert.equal(await query.locator('select').inputValue(), 'nonblank')
    const caption = query.locator('.choice-field span')
    assert.equal(await caption.textContent(), 'Строки с непробельными символами')
    assert.ok(await caption.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight))
    assert.doesNotMatch(await page.innerText('#feed'), /Invalid Date/)
    const path = await query.locator('input').inputValue()
    assert.match(path, /смена\.log$/)
    assert.equal(await query.locator('output').textContent(), '/count nonblank ' + path)
    assert.ok(await page.locator('#modal').evaluate(el => el.scrollWidth <= el.clientWidth))
    await query.locator('.primary').click()
    assert.equal(await input.inputValue(), '/count nonblank ' + path)
    assert.deepEqual(requests.slice(before).filter(op => op === 'chat'), [])
    await input.fill('')
    await page.setViewportSize({ width: 1280, height: 800 })
    await click('#top .language')
    await click('[data-language=en]')
    messages.length = 0
    await click('#rail [data-act=new]')
    await page.locator('.suggestions').waitFor()
  }
  console.log('PASS  blank line filters stay visible across language switches at 320px and 1280px')
}
