import { checkReportCopy } from '../browser/report-copy.mjs'
import { removeTool } from './remove-tool.mjs'
import assert from 'node:assert/strict'
import { writeFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { openEmptyChat, withChat } from '../composer.mjs'
import { proofTimeout } from '../custom.mjs'

export async function testQuantityUI(url, credentials, root, cfg) {
  const name = 'hours_to_minutes'
  const source = 'WorkDay.txt'
  const path = join(process.env.RATCHET_WORK, source)
  const question = 'Convert the hours in WorkDay.txt to minutes'
  const before = await root('state')
  const baseline = (await root('stats')).usage.count
  assert.ok(!before.custom.includes(name))
  await writeFile(path, '2\n', { flag: 'wx' })
  let job
  try {
    await root('config', { ...cfg, provider: 'offline' })
    await withChat(url, credentials, async (page, click) => {
      await page.setViewportSize({ width: 1280, height: 800 })
      await openEmptyChat(page, click)
      const chat = page.locator('#compose textarea')
      const chats = []
      page.on('request', request => {
        if (!request.url().endsWith('/api')) return
        const data = request.postDataJSON()
        if (data.op === 'chat') chats.push(data)
      })
      const ask = async () => {
        await chat.fill(question)
        await chat.press('Enter')
      }
      await ask()
      const card = page.locator('#toolPlan')
      await card.waitFor({ timeout: proofTimeout })
      const proof = await card.locator('.proof-info code').textContent()
      assert.match(proof, /^[0-9a-f]{64}$/)
      await card.locator('.primary').press('Enter')
      await card.waitFor({ state: 'detached', timeout: proofTimeout })
      await writeFile(path, '3\r\n')
      await page.setViewportSize({ width: 320, height: 680 })
      await ask()
      const receipt = page.locator('.saved-run')
      await receipt.waitFor({ timeout: proofTimeout })
      await page.getByText('180 minutes', { exact: true }).last().waitFor()
      assert.deepEqual(chats.map(req => req.localOnly), [true, true])
      assert.equal(await receipt.locator('.proof-info code').textContent(), proof)
      await page.locator('[data-act=reuseLocal]').last().click()
      assert.equal(await chat.inputValue(), question)
      assert.equal(await chat.evaluate(f => f.value.slice(f.selectionStart, f.selectionEnd)), source)
      await chat.fill('')
      await receipt.locator('[data-act=scheduleAnswer]').click()
      const form = page.locator('dialog[open] .local-report')
      assert.equal(await form.locator('[name=file]').inputValue(), source)
      const review = async expected => {
        await form.locator('.report-preview').press('Enter')
        await form.locator('.report-enable').waitFor({ timeout: proofTimeout })
        assert.equal(await form.locator('.report-review .pre').innerText(), expected)
        assert.equal(await form.locator('.report-quantity').innerText(), expected + ' minutes')
        assert.equal(await form.locator('.proof-info code').textContent(), proof)
        assert.ok(await form.evaluate(f => f.scrollWidth <= f.clientWidth + 1))
      }
      await review('180')
      await writeFile(path, '4')
      await form.locator('.report-enable').click()
      await form.getByText(/expired or changed/).waitFor({ timeout: proofTimeout })
      assert.deepEqual((await root('state')).jobs, before.jobs)
      await review('240')
      let approvals = 0
      let reply
      await page.route('**/api', async route => {
        if (route.request().postDataJSON().op !== 'enableLocalReport') return route.fallback()
        approvals++
        const response = await route.fetch()
        reply = await response.json()
        await route.abort('failed')
      })
      await form.locator('.report-enable').click()
      await form.waitFor({ state: 'detached', timeout: proofTimeout })
      assert.match(reply.data, /^local-[0-9a-f]{32}$/)
      const active = (await root('state')).jobs.filter(j => j.localTool === name)
      assert.equal(approvals, 1)
      assert.equal(active.length, 1)
      job = active[0]
      assert.equal(job.id, reply.data)
      assert.equal(job.executable, proof)
      assert.equal(job.sourceKind, 'file')
      await writeFile(path, '5')
      const guard = (await root('state')).runGuards[job.id]
      await root('runJob', { id: job.id, guard, receipt: 'status' })
      assert.equal((await root('state')).history.at(-1).result, '300')
      const visit = async route => {
        await page.goto(new URL(url).origin + '/#/' + route)
        await page.reload()
      }
      await visit('scripts')
      const last = page.locator('[data-job="' + job.id + '"] .report-quantity')
      await last.waitFor({ state: 'attached' })
      await page.locator('[data-job="' + job.id + '"] details').filter({ has: page.locator('.report-quantity') })
        .first().locator(':scope > summary').press('Enter')
      await last.waitFor()
      assert.equal(await last.innerText(), '300 minutes')
      await page.locator('.hex-history > summary').press('Enter')
      assert.equal(await page.locator('.hex-history .report-quantity').first().innerText(), '300 minutes')
      await page.setViewportSize({ width: 1280, height: 800 })
      await visit('chats/job-' + job.id)
      await page.locator('#feed .report-quantity').waitFor()
      assert.equal(await page.locator('#feed .report-quantity').innerText(), '300 minutes')
      assert.equal(await page.locator('#feed .report-quantity .pre').innerText(), '300')
      await checkReportCopy(page, '300 minutes')
      assert.equal((await root('stats')).usage.count, baseline)
      console.log('PASS  offline file calculation, mobile reuse, stale review refused, report reads latest input')
    })
  } finally {
    if (job) await root('unschedule', { id: job.id })
    if ((await root('state')).custom.includes(name)) await removeTool(root, name)
    await unlink(path)
    await root('config', cfg)
  }
}
