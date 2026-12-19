// Exercise the real Ratchet handler with a deterministic llama.cpp stand-in.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'

const delta = (delta, finish_reason = null) => ({ choices: [{ delta, finish_reason }] })
const fragment = (args, name, index = 0) => delta({ tool_calls: [{
  index, ...(name && { id: 'one', type: 'function' }), function: { name, arguments: args },
}] })
const finish = delta({}, 'tool_calls')
const final = delta({ content: 'done' }, 'stop')

export async function testMuse(root) {
  const requests = []
  const replies = []
  const server = createServer(async (req, res) => {
    let body = ''
    req.setEncoding('utf8')
    for await (const chunk of req) body += chunk
    requests.push(JSON.parse(body))
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    for (const event of replies.shift() || []) {
      res.write('data: ')
      res.write(JSON.stringify(event) + '\n\n')
    }
    res.end('data: [DONE]\n\n')
  })
  server.listen(Number(new URL(process.env.RATCHET_URL).port), '127.0.0.1')
  await once(server, 'listening')
  try {
    await root('config', { provider: 'local', model: 'Muse-Glimmer-1.5-30B', tools: 'read,list', steps: '5', token: '' })
    const chat = id => root('chat', { id, input: 'Read text.txt', stream: 'reasoning', effort: 'xhigh', access: 'read' })
    const trace = id => root('messages', { id })
    replies.push([
      delta({ reasoning_content: 'transient' }), delta({ content: 'Let me see.' }),
      fragment('{"path":"te', 'read'), fragment('xt.txt"}'), finish, { choices: [], usage: { total_tokens: 31 } },
    ], [final])
    assert.equal(await chat('muse'), 'done')
    const [start, followup] = requests
    assert.equal(start.stream, true)
    assert.equal(start.reasoning_effort, 'xhigh')
    assert.deepEqual(start.tools.map(t => t.function.name), ['list', 'read'])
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
    assert.equal(requests.at(-1).messages.at(-2).tool_call_id, 'one')
    replies.push([fragment('{}', 'list'), finish], [fragment('{}', 'list'), finish])
    assert.match(await chat('no-more-tools'), /not executed/)
    assert.equal((await trace('no-more-tools')).filter(m => m.role === 'action').length, 1)
    assert.equal(replies.length, 0)
    console.log('PASS  Muse SSE tool calls, observations, permissions, malformed calls and provider errors')
  } finally {
    server.close()
  }
}
