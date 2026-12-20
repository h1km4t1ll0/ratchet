import assert from 'node:assert/strict'

const delta = (delta, finish_reason = null) => ({ choices: [{ delta, finish_reason }] })
const fragment = (args, name, index = 0) => delta({ tool_calls: [{
  index, ...(name && { id: 'one', type: 'function' }), function: { name, arguments: args },
}] })
const finish = delta({}, 'tool_calls')
const final = delta({ content: 'done' }, 'stop')

export async function testStreaming({ root, drive, replies, requests, chat, trace }) {
  await root('config', { provider: 'local', model: 'Muse-Glimmer-1.5-30B', tools: 'read,list', steps: '5', token: '' })
  replies.push([
    delta({ reasoning_content: 'transient' }), delta({ content: 'Let me see.' }),
    fragment('{"path":"te', 'read'), fragment('xt.txt"}'), finish, { choices: [], usage: { total_tokens: 31 } },
  ], [final])
  assert.equal(await chat('muse'), 'done')
  const [start, followup] = requests
  assert.equal(start.stream, true)
  assert.equal(start.reasoning_effort, 'xhigh')
  assert.deepEqual(start.tools.map(t => t.function.name), ['list', 'read', 'sum_csv', 'select_csv'])
  assert.equal(start.parallel_tool_calls, false)
  const [call, result] = followup.messages.slice(-2)
  assert.equal(call.role, 'assistant')
  assert.equal(call.tool_calls[0].id, 'one')
  assert.equal(result.role, 'tool')
  assert.equal(result.tool_call_id, 'one')
  assert.match(result.content, /HELLO/)
  assert.doesNotMatch(JSON.stringify(followup), /transient|Let me see/)
  assert.deepEqual((await trace('muse')).map(m => m.role), ['user', 'action', 'observation', 'assistant'])
  replies.push([delta({ reasoning_content: 'transient' }), { error: { message: 'private server output' } }])
  await assert.rejects(chat('sse-error'), /^Error: The model server interrupted generation\. Please try again\.$/)
  for (const [id, stream] of [
    ['truncated', [fragment('{}', 'list')]],
    ['parallel', [fragment('{}', 'list'), fragment('{}', 'list', 1), finish]],
    ['forbidden', [fragment('{"path":"foo","input":"bar"}', 'write'), finish]],
    ['missing', [fragment('{}', 'read'), finish]],
    ['wrong', [fragment('{"input":"foo"}', 'list'), finish]],
  ]) {
    replies.push(stream)
    await assert.rejects(chat(id), /invalid tool call/)
    assert.deepEqual((await trace(id)).map(m => m.role), ['user', 'error'])
  }
  replies.push([delta({ content: 'Checking.{"tool":"list","path":"."}' }, 'stop')], [final])
  assert.equal(await chat('inline'), 'done')
  assert.deepEqual((await trace('inline')).map(m => m.role), ['user', 'assistant'])
  await root('limits', { steps: '2' })
  replies.push([fragment('{}', 'list'), finish], [final])
  assert.equal(await chat('last-step'), 'done')
  assert.equal(requests.at(-1).tools, undefined)
  const lastMessages = requests.at(-1).messages
  assert.match(lastMessages[0].content, /Last step/)
  assert.equal(lastMessages.filter(m => m.role === 'system').length, 1)
  assert.equal(lastMessages.at(-2).tool_calls[0].id, 'one')
  assert.equal(lastMessages.at(-1).tool_call_id, 'one')
  replies.push([fragment('{}', 'list'), finish], [fragment('{}', 'list'), finish])
  assert.match(await chat('no-more-tools'), /not executed/)
  assert.equal((await trace('no-more-tools')).filter(m => m.role === 'action').length, 1)
  await root('permissions', { tools: 'read,propose' })
  await root('limits', { steps: '3' })
  assert.match(await root('chat', { input: '/help' }), /propose/)
  await assert.rejects(root('chat', { input: '/propose auth change' }), /supported module/)
  for (const allow of [false, true]) {
    const start = requests.length
    const count = (await root('patches')).length
    const id = 'local-proposal-' + allow
    replies.push([fragment('{"path":"memory","input":"Clarify the comment"}', 'propose'), finish], [final])
    assert.equal(await drive('chat', { id, input: 'Review memory', access: 'full', effort: 'high',
      stream: 'reasoning' }, () => assert.fail('Unexpected relay'), allow, 'propose'), 'done')
    const sent = requests.slice(start)
    assert.ok(sent[0].tools.some(t => t.function.name === 'propose'))
    assert.equal(sent.filter(r => JSON.stringify(r).includes('File memory.rt')).length, Number(allow))
    assert.equal((await root('patches')).length, count + Number(allow))
    if (allow) assert.equal(sent.at(-1).tools, undefined)
  }
  console.log('PASS  local source proposals require approval before disclosing a module')
  assert.equal(replies.length, 0)
}
