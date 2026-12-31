import assert from 'node:assert/strict'

export async function checkMcpSearch(page, context) {
  const { messages, reload, requests } = context
  const start = messages.length
  const copy = messages.slice(-4).map(row => ({ ...row, time: row.time + 4 }))
  messages.push(...copy)
  try {
    await reload()
    await checkIndependentFilters(page, context)

    // At the discovery limit the search must still be reachable after the
    // feed scrolls to the latest reply. Reset also returns to the first tool.
    const tools = Array.from({ length: 128 }, (_, i) => ({
      name: 'lookup_' + i, description: i === 127 ? 'Café' : '', inputSchema: { type: 'object' },
    }))
    // Recorded catalogs must still respect the engine's schema and byte limits.
    const reply = [tools[0], tools[1]]
    for (const extra of [
      { inputSchema: { type: 'object', properties: [] } },
      { description: '雪'.repeat(1366) },
      { inputSchema: { type: 'object', description: '雪'.repeat(21846) } },
    ]) {
      appendCatalog(messages, [{ ...reply[0], ...extra }, reply[1]])
    }
    appendCatalog(messages, [tools[0]])
    appendCatalog(messages, tools)
    await page.setViewportSize({ width: 320, height: 640 })
    await reload()
    const last = page.locator('#feed .mcp-catalog').last()
    const query = last.getByRole('searchbox')
    const results = last.locator('.mcp-results')
    await query.waitFor()
    assert.equal(await page.locator('#feed .mcp-result').count(), 3)
    assert.equal(await page.locator('#feed .mcp-result :is(input, [data-act=mcpDraft])').count(), 0)
    assert.equal(await page.locator('#feed .mcp-catalog').nth(2).getByRole('searchbox').count(), 0)
    assert.ok(await query.evaluate(input => {
      const feed = input.closest('#feed').getBoundingClientRect()
      const box = input.getBoundingClientRect()
      return box.top >= feed.top && box.bottom <= feed.bottom
    }))
    const before = requests.length
    await results.evaluate(el => { el.scrollTop = el.scrollHeight })
    await query.fill('CAFE\u0301 127')
    assert.equal(await results.locator('.mcp-tool:visible > code').innerText(), 'lookup_127')
    await query.press('Escape')
    assert.equal(await query.inputValue(), '')
    assert.equal(await results.locator('.mcp-tool:visible').count(), 128)
    assert.equal(await results.evaluate(el => el.scrollTop), 0)
    assert.deepEqual(requests.slice(before), [])
  } finally {
    messages.splice(start)
  }
}

function appendCatalog(messages, entries) {
  const data = JSON.stringify(entries)
  const rows = messages.slice(-4).map(row => ({ ...row, time: row.time + 4 }))
  rows[2].content = rows[3].content = data
  messages.push(...rows)
}

// Both replies describe the same server and tools. Each query belongs only
// to the recorded discovery reply where the user typed it.
async function checkIndependentFilters(page, { draft, mode, requests, ru }) {
  const catalogs = page.locator('#feed .mcp-catalog')
  const first = catalogs.first(), second = catalogs.nth(1)
  await second.waitFor()
  const name = ru ? 'Поиск инструментов по названию или описанию' : 'Search tools by name or description'
  const placeholder = ru ? 'Поиск инструментов' : 'Search tools'
  const tools = ru ? 'Инструменты' : 'Tools'
  const empty = ru ? 'Нет совпадений' : 'No matches'
  const search = catalog => catalog.getByRole('searchbox', { name, exact: true })
  const results = async (catalog, expected) => {
    const status = catalog.getByRole('status')
    assert.ok(await status.isVisible())
    assert.equal(await status.textContent(), (expected.length ? tools : empty) + ' · ' + expected.length + ' / 3')
    assert.deepEqual(await catalog.locator('.mcp-tool:visible > code').allTextContents(), expected)
  }
  const all = ['find', 'batch', 'ping']
  const query = search(first)
  const before = requests.length
  await draft.fill('Private draft')
  await mode('read')
  for (const width of [320, 1280]) {
    await page.setViewportSize({ width, height: 640 })
    assert.equal(await query.getAttribute('placeholder'), placeholder)
    assert.ok(await query.evaluate(el => el.getBoundingClientRect().height >= 44))
    await results(first, all)
    await results(second, all)
    await query.fill('IN')
    await results(first, ['find', 'ping'])
    await query.fill('  ＦＩＮＤ    settings ')
    await results(first, ['find'])
    await results(second, all)
    await search(second).fill('connection')
    await results(second, ['ping'])
    await results(first, ['find'])
    assert.equal(await catalogs.locator('.mcp-actions button:visible').count(), 0)

    // Even an expanded schema is outside the searchable name and description.
    const details = first.locator('.mcp-tool:visible details')
    await details.locator('summary').click()
    await query.fill('Do not forward this text')
    await results(first, [])
    await query.fill('"><img src=x>')
    await query.press('Enter')
    await results(first, [])
    assert.ok(await first.evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth))
    await query.fill('<img src=x>')
    await results(first, ['find'])
    assert.equal(await first.locator('img, a').count(), 0)
    assert.ok(await details.locator('pre').isVisible())
    await details.locator('summary').click()
    await query.fill('')
    await results(first, all)
    await results(second, ['ping'])
    await search(second).fill('')
    assert.equal(await draft.inputValue(), 'Private draft')
    assert.equal(await page.locator('dialog[open]').count(), 0)
  }
  await mode('ask')
  await draft.fill('')
  await query.fill('connection')
  await first.locator('.mcp-tool:visible [data-act=mcpDraft]').click()
  assert.equal(await draft.inputValue(), '/mcp docs/ping {}')
  await draft.fill('')
  assert.deepEqual(requests.slice(before), [], 'catalog filtering stays local')
}
