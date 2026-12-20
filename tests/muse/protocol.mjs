import assert from 'node:assert/strict'
import { writeFileSync, unlinkSync } from 'node:fs'

export async function testProtocol({ root, requests, local, chat, trace, qwen, invoke, change }) {
  await root('config', qwen)
  local.push(invoke('read', { path: 'text.txt' }), { content: 'HELLO' })
  assert.equal(await chat('qwen'), 'HELLO')
  const [question, answer] = requests.slice(-2)
  assert.equal(question.stream, false)
  assert.deepEqual(question.tools.map(t => t.function.name), ['read', 'sum_csv', 'select_csv'])
  assert.equal(answer.messages.at(-1).role, 'tool')
  assert.match(answer.messages.at(-1).content, /HELLO/)
  // A new comparison hint must not change unrelated document prompts.
  // Both schemas continue to expose the same permitted table tools.
  for (const [id, input, detailed] of [
    ['ordinary', 'Read a document and correct it in place.', false],
    ['embedded', 'Open csvnotes.txt and report the first paragraph.', false],
    ['named-table', 'List overdue items in the attached file.CSV.', true],
    ['table-request', 'Find all orders with a comma-separated list of tags.', true],
  ]) {
    local.push({ content: 'Ready.' })
    assert.equal(await change(id, input), 'Ready.')
    const { messages, tools } = requests.at(-1)
    assert.equal(messages[0].content.includes('<, <=, > and >='), detailed)
    const filters = tools.filter(t => t.function.parameters.properties.filter)
    assert.equal(filters.length, 2)
    for (const t of filters) {
      const description = t.function.parameters.properties.filter.description
      assert.equal(description.includes('<, <=, > and >='), detailed)
      assert.match(description, /Empty string matches all rows/)
    }
  }
  console.log('PASS  explicit table requests get detailed numeric guidance without changing unrelated document prompts')
  const path = 'stock.csv'
  const stock = process.env.RATCHET_WORK + '/' + path
  assert.match(stock, /\/build\/test_[0-9a-f]{16}\/workspace\/stock.csv$/)
  writeFileSync(stock, 'item,units,area\nbox,0,rack\ntape,15,dock\n', { flag: 'wx' })
  try {
    const sum = filter => invoke('sum_csv', { path, column: 'units', filter })
    local.push(invoke('read', { path }), sum('units=dock'), sum('area=dock'), { content: '15' })
    assert.equal(await root('chat', { id: 'fix-filter', input: 'Sum units in dock. Exclude racks.', access: 'read' }), '15')
    const last = requests.slice(-3).map(q => q.messages.findLast(m => m.role === 'tool').content)
    assert.match(last[0], /item: text, units: integer, area: text/)
    assert.match(last[0], /Exact cell matches in the request .+area=dock\.$/)
    assert.doesNotMatch(last[0], /area=rack/)
    assert.match(last[1], /0 rows matched.*"dock" occurs in "area"/)
    assert.match(last[2], /data\): 15/)
    writeFileSync(stock, 'item,units,area\nbox,0,rack\nrack,10,dock\n')
    local.push(invoke('read', { path }), { content: 'ok' })
    await root('chat', { id: 'ambiguous', input: 'Find rack.', access: 'read' })
    assert.doesNotMatch(requests.at(-1).messages.at(-1).content, /Exact cell matches/)
    local.push(sum('area=rack'), { content: '0' })
    await chat('zero-total')
    assert.doesNotMatch(requests.at(-1).messages.at(-1).content, /0 rows matched/)
  } finally {
    unlinkSync(stock)
  }
  local.push(invoke('write', { path: 'hidden.txt', input: 'no' }))
  await assert.rejects(chat('unavailable'), /invalid tool call/)
  assert.equal((await trace('unavailable')).some(m => m.role === 'action'), false)
  local.push({ content: '{"tool":"read","path":"text.txt"}' }, { content: 'nothing ran' })
  assert.equal(await chat('printed'), 'nothing ran')
  assert.equal((await trace('printed')).some(m => m.role === 'action'), false)
  const strictTemplate = request => {
    assert.equal(request.messages[0].role, 'system')
    assert.equal(request.messages.filter(m => m.role === 'system').length, 1)
    assert.doesNotMatch(request.messages[0].content, /HELLO/)
  }
  strictTemplate(requests.at(-1))
  assert.match(requests.at(-1).messages[0].content, /previous response printed/)
  const readText = invoke('read', { path: 'text.txt' })
  local.push(readText, readText, readText, { content: 'final' })
  assert.equal(await chat('bounded-retry'), 'final')
  const retry = requests.slice(-4)
  for (const request of retry) strictTemplate(request)
  assert.match(retry[2].messages[0].content, /Duplicate lookup skipped/)
  assert.ok(retry[2].tools.length)
  assert.equal(retry[2].messages.at(-1).role, 'tool')
  assert.match(retry[2].messages.at(-1).content, /HELLO/)
  assert.equal(retry[3].tools, undefined)
  assert.match(retry[3].messages[0].content, /Tools are unavailable/)
  assert.equal((await trace('bounded-retry')).filter(m => m.role === 'action').length, 1)
  await root('limits', { steps: '3' })
  local.push(readText, readText, { content: 'final' })
  assert.equal(await chat('no-retry-budget'), 'final')
  strictTemplate(requests.at(-1))
  assert.equal(requests.at(-1).tools, undefined)
  await root('limits', { steps: '6' })
  local.push(readText, readText, invoke('read', { path: 'once.txt' }), { content: 'both files read' })
  assert.equal(await chat('retry-another'), 'both files read')
  strictTemplate(requests.at(-1))
  assert.doesNotMatch(requests.at(-1).messages[0].content, /Duplicate lookup skipped/)
  const actions = (await trace('retry-another')).filter(m => m.role === 'action')
  assert.deepEqual(actions.map(m => JSON.parse(m.content).path), ['text.txt', 'once.txt'])
  console.log('PASS  single leading system role, bounded native recovery and tool-free final turn')
  const markup = 'I will update it.\n\n<tool_call>\n<function=write>\n<parameter=path>\nno.txt\n</parameter>\n</function>\n</tool_call>'
  const printed = { content: markup }
  local.push(printed, { content: 'No action taken' })
  assert.equal(await chat('printed-xml'), 'No action taken')
  assert.match(requests.at(-1).messages[0].content, /previous response printed/)
  assert.equal((await trace('printed-xml')).some(m => m.role === 'action'), false)
  local.push(printed, printed)
  await assert.rejects(chat('repeated-xml'), /invalid tool call/)
  const fenced = '```xml\n' + markup + '\n```'
  local.push({ content: fenced })
  assert.equal(await chat('xml-example'), fenced)
  await root('limits', { steps: '2' })
  local.push(readText, printed)
  assert.match(await chat('finishing-xml'), /not executed/)
  assert.equal(requests.at(-1).tools, undefined)
  assert.equal((await trace('finishing-xml')).filter(m => m.role === 'action').length, 1)
  assert.equal((await root('state')).files.includes('no.txt'), false)
  console.log('PASS  leaked native markup is inert, retried once and suppressed on the final turn')
  await root('connection', { ...qwen, toolProtocol: 'json' })
  await root('limits', { steps: '5' })
  assert.equal((await root('state')).config.toolProtocol, 'json')
  local.push({ content: '{"tool":"read","path":"text.txt"}' }, { content: 'ok' })
  assert.equal(await chat('legacy'), 'ok')
  assert.equal(requests.at(-2).tools, undefined)
  assert.match(requests.at(-1).messages.at(-1).content, /HELLO/)
  await root('connection', { ...qwen, model: 'custom-server', toolProtocol: 'native' })
  local.push({ content: 'ok' })
  await chat('explicit')
  assert.equal(requests.at(-1).tools[0].function.name, 'read')
  await assert.rejects(root('connection', { ...qwen, toolProtocol: 'unknown' }), /protocol/)
  assert.equal(local.length, 0)
  console.log('PASS  local function calls, permission filtering, printed requests and protocol selection')
  console.log('PASS  Muse SSE tool calls, observations, permissions, malformed calls and provider errors')
}
