import { openEmptyChat } from '../composer.mjs'
import assert from 'node:assert/strict'
import { base, messages, exportName, requests } from './fixture.mjs'

export async function checkExportApproval(page, click) {
  const compose = page.locator('#compose textarea')
  const selection = { table: 'input.csv', rule: 'limits.md', column: 'sku', filter: 'status=<img>,price>=15' }
  for (const [width, choice, incomplete] of [[1280, 'deny'], [320, 'approve'], [360, 'deny', true]]) {
    await page.setViewportSize({ width, height: 655 })
    const id = 'selection-' + width
    const decisions = []
    let release
    const handler = async route => {
      const req = route.request().postDataJSON()
      if (req.op === 'chat') await new Promise(resolve => { release = resolve })
      if (req.op === 'approval' && release) {
        const data = { id, tool: 'write', path: exportName, input: '猫,雪',
          selection: incomplete ? { ...selection, filter: null } : selection }
        return route.fulfill({ json: { data } })
      }
      if (['approve', 'deny'].includes(req.op)) {
        decisions.push([req.op, req.id])
        await route.fulfill({ json: { data: true } })
        release()
        release = undefined
        return
      }
      await route.fallback()
    }
    await page.route(base + '/api', handler)
    await compose.fill('Review a CSV write')
    await compose.press('Enter')
    const modal = page.locator('dialog[open]')
    const card = modal.locator(incomplete ? '[role=alert]' : '.selection-preview')
    await card.waitFor()
    if (incomplete) {
      assert.match(await card.innerText(), /Incomplete query details/)
      assert.equal(await modal.locator('[data-act=approve]').count(), 0)
    } else {
      assert.deepEqual(await card.locator('dd').allTextContents(), Object.values(selection))
      assert.deepEqual(await card.locator('li').allTextContents(), ['status Equals <img>', 'price At least 15'])
    }
    assert.equal(await card.locator('img, .proof').count(), 0)
    assert.equal(await modal.locator('pre.added').innerText(), '猫,雪')
    assert.equal(await modal.locator('p code').innerText(), exportName)
    assert.ok(await modal.evaluate(node => node.scrollWidth <= node.clientWidth))
    assert.deepEqual(decisions, [])
    const button = modal.locator('[data-act=' + choice + ']')
    await button.focus()
    await button.press('Enter')
    await card.waitFor({ state: 'detached' })
    await page.waitForSelector('#compose .send[type=submit]')
    assert.deepEqual(decisions, [[choice, id]])
    await page.unroute(base + '/api', handler)
    await page.setViewportSize({ width: 1280, height: 800 })
    messages.length = 0
    await openEmptyChat(page, click)
    await page.locator('.suggestions').waitFor()
  }
  console.log('PASS  desktop and phone export review shows the exact filter and awaits a single explicit decision')
  await checkDelayedDecision(page, click)
}

async function checkDelayedDecision(page, click) {
  const size = page.viewportSize()
  for (const [width, choice] of [[1280, 'deny'], [320, 'approve']]) {
    await page.setViewportSize({ width, height: 655 })
    const decisions = []
    const chat = Promise.withResolvers()
    const first = Promise.withResolvers()
    let active = false, polls = 0
    const handler = async route => {
      const { op, id } = route.request().postDataJSON()
      if (op === 'chat') {
        active = true
        await chat.promise
        return route.fallback()
      }
      if (op === 'approval' && active) {
        // After Escape the server still offers the pending action once.
        const key = ++polls <= 2 ? 'first' : 'next'
        return route.fulfill({ json: { data: { id: key, tool: 'write', path: key + '.txt', input: key } } })
      }
      if (op !== 'approve' && op !== 'deny') return route.fallback()
      decisions.push([op, id])
      if (id === 'first') {
        await first.promise
        return route.fulfill({ json: choice === 'deny' ? { data: true } : { error: 'Old review expired' } })
      }
      if (decisions.length === 2) return route.fulfill({ json: { error: 'Decision failed' } })
      active = false
      await route.fulfill({ json: { data: true } })
      chat.resolve()
    }
    await page.route(base + '/api', handler)
    try {
      const input = page.locator('#compose textarea')
      await input.fill('Review two writes')
      await input.press('Enter')
      const buttons = page.locator('dialog[open] [data-id=first]')
      await buttons.first().waitFor()
      const row = await buttons.first().evaluateHandle(b => b.parentElement)
      const submitted = page.waitForRequest(r => r.url() === base + '/api' && r.postDataJSON().op === choice)
      await page.locator('dialog [data-act=' + choice + ']').press('Enter')
      await submitted
      assert.deepEqual(await buttons.evaluateAll(list => list.map(b => b.disabled)), [true, true])
      await buttons.evaluateAll(list => list.forEach(b => b.click()))
      await page.keyboard.press('Escape')
      const next = page.locator('dialog[open] [data-id=next]')
      await next.first().waitFor()
      first.resolve()
      await page.waitForFunction(node => node.ariaBusy === 'false', row)
      await row.dispose()
      assert.equal(await next.count(), 2)
      assert.doesNotMatch(await page.innerText('#toast'), /Old review/)
      assert.deepEqual(decisions, [[choice, 'first']])
      const deny = page.locator('dialog[open] [data-id=next][data-act=deny]')
      await deny.click()
      await page.locator('dialog #toast').filter({ hasText: 'Decision failed' }).waitFor()
      assert.deepEqual(await next.evaluateAll(list => list.map(b => b.disabled)), [false, false])
      await deny.click()
      await page.waitForSelector('#compose .send[type=submit]')
      assert.deepEqual(decisions, [[choice, 'first'], ['deny', 'next'], ['deny', 'next']])
    } finally {
      active = false
      first.resolve()
      chat.resolve()
      await page.unroute(base + '/api', handler)
    }
    await page.setViewportSize(size)
    messages.length = 0
    await openEmptyChat(page, click)
  }
  console.log('PASS  a pending decision cannot be repeated or dismiss a later review, and a failed decision can be retried')
}

export async function checkReceipt(page, click) {
  const compose = page.locator('#compose textarea')
  await compose.fill('Route the package list')
  await compose.press('Enter')
  const receipt = page.locator('.export-receipt')
  const summary = receipt.locator('summary')
  await summary.waitFor()
  await page.waitForSelector('#compose .send[type=submit]')
  const count = requests.length
  await compose.fill('An unsent note')
  for (const width of [1280, 320]) {
    await page.setViewportSize({ width, height: 655 })
    assert.match(await summary.innerText(), /Saved and read back/)
    assert.equal(await summary.locator('bdi').innerText(), exportName)
    assert.equal(await summary.locator('small').innerText(), '7 bytes')
    assert.equal(await receipt.locator('pre').isVisible(), false)
    await summary.focus()
    await summary.press('Enter')
    assert.equal(await receipt.locator('pre').innerText(), '猫,雪')
    assert.equal(await receipt.locator('code').innerText(), '/select_csv stock.csv label count<8')
    assert.equal(await receipt.locator('.query-conditions li').textContent(), 'count Less than 8')
    assert.equal(await receipt.locator('.proof').count(), 0)
    assert.ok(await receipt.evaluate(node => node.scrollWidth <= node.clientWidth))
    await page.keyboard.press('Tab')
    assert.ok(await receipt.locator('[data-act=copy]').evaluate(button => document.activeElement === button))
    const reuse = receipt.getByRole('button', { name: 'Reuse query' })
    await page.keyboard.press('Tab')
    assert.ok(await reuse.evaluate(button => document.activeElement === button))
    await reuse.press('Enter')
    assert.equal(await page.locator('dialog[open] #csvQuery').count(), 0)
    assert.equal(await page.textContent('#toast'), 'Send a message or clear the field first')
    assert.equal(await compose.inputValue(), 'An unsent note')
    const prepare = receipt.getByRole('button', { name: 'Prepare skill' })
    await page.keyboard.press('Tab')
    assert.ok(await prepare.evaluate(button => document.activeElement === button))
    const first = requests.length
    await prepare.press('Enter')
    assert.equal(await page.inputValue('#saveSkill [name=id]'), '')
    assert.equal(await page.inputValue('#saveSkill textarea'), '/select_csv stock.csv label count<8')
    await page.keyboard.press('Escape')
    assert.equal(await compose.inputValue(), 'An unsent note')
    assert.ok(!requests.slice(first).some(op => ['chat', 'saveSkill', 'skill'].includes(op)))
    await compose.fill('')
    await reuse.click()
    const form = page.locator('#csvQuery')
    assert.equal(await form.locator('output').innerText(), '/select_csv stock.csv label count<8')
    await form.locator('[name=filter]').fill('count<=10')
    await form.locator('[data-act=saveCsvSkill]').click()
    assert.equal(await page.inputValue('#saveSkill textarea'), '/select_csv stock.csv label count<=10')
    await page.keyboard.press('Escape')
    assert.equal(await compose.inputValue(), '')
    await reuse.click()
    await form.locator('.primary').click()
    assert.equal(await compose.inputValue(), '/select_csv stock.csv label count<8')
    await compose.fill('An unsent note')
    await summary.press('Space')
    assert.equal(await receipt.locator('pre').isVisible(), false)
    assert.equal(await compose.inputValue(), 'An unsent note')
  }
  await compose.fill('')
  assert.equal(requests.slice(count).includes('chat'), false)
  await page.setViewportSize({ width: 1280, height: 800 })
  messages.length = 0
  await openEmptyChat(page, click)
  // The new chat fetches state and history before replacing the composer.
  // Do not send the next scenario through the previous chat's textarea.
  await receipt.waitFor({ state: 'detached' })
  await page.locator('.suggestions').waitFor()
  console.log('PASS  visible export receipt, file bytes, filter and keyboard review on desktop and mobile')
}

export async function checkFilters(page, click, composer) {
  const form = page.locator('#csvQuery')
  const text = form.locator('[name=filter]')
  const toggle = form.locator('.filter-toggle')
  const rows = form.locator('.filter-row')
  const add = form.locator('.add-condition')
  const preview = form.locator('output')
  const valid = () => form.evaluate(f => f.checkValidity())
  const before = requests.length
  await composer.fill('')
  await click('[data-act=quickCommands]')
  await click('[data-act=csvQuery][data-id=select_csv]')
  await form.locator('[name=column]').fill('sku')
  await text.fill('tools AND price<=5')
  assert.ok(await toggle.isHidden(), 'bare values stay in text mode')
  assert.ok(await valid())
  await text.fill('type=tools AND price < 6')
  await toggle.press('Enter')
  assert.equal(await rows.count(), 2)
  assert.ok(await rows.first().locator('.filter-key').evaluate(el => el === document.activeElement))
  assert.equal(await rows.last().locator('select').inputValue(), '<')
  assert.equal(await preview.textContent(), '/select_csv inventory.csv sku type=tools AND price < 6')
  await toggle.click()
  assert.equal(await text.inputValue(), 'type=tools AND price < 6')
  await text.fill('tag=<img src=x onerror=alert(1)>')
  await toggle.press('Space')
  assert.equal(await form.locator('img').count(), 0)
  assert.equal(await rows.first().locator('.filter-value').inputValue(), '<img src=x onerror=alert(1)>')
  await rows.first().locator('button').click()
  assert.ok(await text.isVisible())
  assert.equal(await text.inputValue(), '')
  await toggle.click()
  assert.equal(await valid(), false)
  await rows.first().locator('.filter-key').fill('type')
  await rows.first().locator('.filter-value').fill('tools')
  await add.press('Enter')
  await rows.last().locator('.filter-key').fill('qty')
  await rows.last().locator('select').selectOption('<')
  const term = rows.last().locator('.filter-value')
  assert.equal(await term.getAttribute('inputmode'), 'numeric')
  for (const bad of ['-1', '18446744073709551616', '2,extra=4', '1 AND other=4']) {
    await term.fill(bad)
    assert.equal(await valid(), false)
    assert.ok(await form.locator('.filter-error').textContent())
  }
  await click('[data-act=saveCsvSkill]')
  assert.ok(await form.isVisible())
  await click('#csvQuery .primary')
  assert.equal(await composer.inputValue(), '')
  await term.fill('18446744073709551615')
  assert.ok(await valid())
  assert.match(await preview.textContent(), /qty<18446744073709551615$/)
  await term.fill('6')
  const query = '/select_csv inventory.csv sku type=tools,qty<6'
  assert.equal(await preview.textContent(), query)
  for (const width of [1280, 320]) {
    await page.setViewportSize({ width, height: 550 })
    assert.ok(await page.locator('#modal').evaluate(d => d.scrollWidth <= d.clientWidth))
  }
  await toggle.click()
  await text.fill(Array(17).fill('qty>5').join(','))
  assert.equal(await valid(), false)
  await text.fill(Array(16).fill('qty>5').join(','))
  await toggle.click()
  assert.ok(await add.isDisabled())
  await rows.last().locator('button').click()
  assert.equal(await rows.count(), 15)
  assert.ok(await rows.last().locator('.filter-key').evaluate(el => el === document.activeElement))
  assert.ok(await add.isEnabled())
  await toggle.click()
  await text.fill('qty>1.2')
  assert.equal(await valid(), false)
  await text.fill('type=tools,qty<6')
  await toggle.click()
  await form.locator('.primary').press('Enter')
  assert.equal(await composer.inputValue(), query)
  assert.deepEqual(requests.slice(before), [], 'building a query must not read files, save a skill or chat')
  console.log('PASS  keyboard CSV conditions, exact bounds, injection-safe filters and draft-only mobile editing')
}
