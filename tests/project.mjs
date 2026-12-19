import assert from 'node:assert/strict'
import { readFile, writeFile, access } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'

export async function testProject(root, other, operator, tools) {
  const path = process.env.RATCHET_PROJECT
  assert.ok(path.includes('/build/test_') && path.endsWith('/project'))
  const ask = (input, mode = 'ask', client = root) => client('chat', { id: 'organize', input, access: mode })
  const prompt = 'Can you organize the files in ' + path + '?'
  const inventory = await ask('/list ' + path)
  assert.match(inventory, /Project guide.md/)
  assert.equal(await ask('Show files in the project root'), inventory)
  await assert.rejects(ask('Organize files in ' + path + '.old'), /not connected/)
  await assert.rejects(ask('Organize files in ' + path + '/docs'), /not connected/)
  assert.doesNotMatch(inventory, /\.env|link.md/)
  assert.equal((await other('state')).project, '')
  await assert.rejects(ask('/project', 'ask', operator))
  await assert.rejects(ask('/project', 'ask', other))
  await assert.rejects(ask('/list ' + path + '-other'))
  await assert.rejects(ask('/list ' + path + '/.env'))
  assert.match(await ask(prompt), /Nothing moved/)
  await root('permissions', { tools: tools + ',organize,mkdir,move' })
  assert.match(await ask(prompt, 'read'), /Nothing moved/)
  const approval = async (choice, change = false) => {
    const reply = ask(prompt).then(value => ({ value }), error => ({ error }))
    for (let i = 0; i < 80; i++) {
      const item = await root('approval')
      if (item) {
        assert.equal(item.tool, 'organize')
        assert.equal(item.path, path)
        assert.equal(item.input, 'Project guide.md → docs/Project guide.md')
        if (change) await writeFile(path + '/Project guide.md', 'updated')
        await root(choice, { id: item.id })
        const result = await reply
        if (result.error) throw result.error
        return result.value
      }
      await delay(50)
    }
    throw Error('No organization preview')
  }
  await assert.rejects(approval('deny'), /rejected/)
  await assert.rejects(approval('approve', true), /changed/)
  await assert.rejects(access(path + '/docs/Project guide.md'))
  assert.match(await approval('approve'), /Moved/)
  assert.equal(await readFile(path + '/docs/Project guide.md', 'utf8'), 'updated')
  await assert.rejects(access(path + '/Project guide.md'))
  assert.equal(await readFile(path + '/docs/dupe.pdf', 'utf8'), 'original')
  for (const name of ['dupe.pdf', 'photo.jpg', 'README.md', '.env']) await access(path + '/' + name)
  assert.match(await ask('Organize the project root'), /No files to sort/)
  await ask('/mkdir notes')
  await ask('/write temporary.txt sample')
  await assert.rejects(ask('/move temporary.txt -> text.txt'))
  await assert.rejects(ask('/move temporary.txt -> notes/../moved.txt'))
  await assert.rejects(ask('/move temporary.txt -> notes/test.txt', 'read'))
  await assert.rejects(ask('/move temporary.txt -> notes/test.txt', 'ask', operator))
  await ask('/move temporary.txt -> notes/test.txt')
  assert.equal(await ask('/read notes/test.txt'), 'sample')
  await assert.rejects(ask('/read temporary.txt'))
  await root('permissions', { tools })
  console.log('PASS  project path, consent, stale plan, conflicts, symlinks, tenant and workspace moves')
}
