import assert from 'node:assert/strict'
import { withChat } from '../composer.mjs'
import { proofTimeout } from '../custom.mjs'

export async function testSkillReports(url, credentials, root, other, operator, cfg) {
  const skill = 'morning-shift'
  const command = 'manual-command'
  const question = 'Convert 3 hours to minutes'
  const name = 'hours_to_minutes'
  const before = await root('state')
  assert.ok(!before.custom.includes(name))
  assert.ok(!before.skills.includes(skill) && !before.skills.includes(command))
  const baseline = (await root('stats')).usage.count
  const inspect = (client = root) => client('inspectReportSkill', { id: skill })
  let job
  await root('config', { ...cfg, provider: 'offline' })
  try {
    await root('saveSkill', { id: skill, input: question })
    await root('saveSkill', { id: command, input: '/read private.txt' })
    assert.equal(await inspect(), null)
    await withChat(url, credentials, async (page, click) => {
      await page.waitForSelector('#rail')
      const library = async () => {
        await page.evaluate(() => { location.hash = '#/skills' })
        await page.locator(`[data-act=skillForm][data-id="${skill}"]`).waitFor()
      }
      const apply = id => click(`[data-act=applySkill][data-id="${id}"]`)
      const edit = id => click(`[data-act=skillForm][data-id="${id}"]`)
      const sent = []
      page.on('request', request => {
        if (!request.url().endsWith('/api')) return
        const data = request.postDataJSON()
        if (['chat', 'enableLocalReport', 'previewLocalReport'].includes(data.op)) sent.push(data)
      })
      await library()
      await apply(command)
      const chat = page.locator('#compose textarea')
      await page.waitForFunction(() => document.querySelector('#compose textarea')?.value.includes('private.txt'))
      assert.ok(!(await chat.inputValue()).trimStart().startsWith('/'))
      await chat.fill('')
      await library()
      await apply(skill)
      await page.waitForFunction(q => document.querySelector('#compose textarea')?.value === q, question)
      assert.deepEqual(sent, [])
      await chat.press('Enter')
      const card = page.locator('#toolPlan')
      await card.waitFor({ timeout: proofTimeout })
      const proof = await card.locator('.proof-info code').textContent()
      assert.equal(sent[0].localOnly, true)
      await card.locator('.primary').click()
      await card.waitFor({ state: 'detached', timeout: proofTimeout })
      await assert.rejects(inspect(other))
      await assert.rejects(inspect(operator))
      const inspected = await inspect()
      assert.equal(inspected.instruction, question)
      assert.equal(inspected.proof, proof)
      assert.equal(inspected.file, false)
      await page.setViewportSize({ width: 320, height: 680 })
      await library()
      await edit(skill)
      const shortcut = page.locator('[data-act=scheduleSkill]')
      await shortcut.waitFor()
      await page.fill('#saveSkill textarea', 'Changed')
      assert.equal(await shortcut.count(), 0)
      await page.keyboard.press('Escape')
      await edit(skill)
      await shortcut.press('Enter')
      const form = page.locator('dialog[open] .local-report')
      assert.ok((await form.innerText()).includes(question))
      assert.equal(await form.locator('[name=source]').count(), 0)
      assert.equal(await form.locator('[name=file]').isVisible(), false)
      await form.locator('.report-preview').press('Enter')
      await form.locator('.report-enable').waitFor({ timeout: proofTimeout })
      assert.equal(await form.locator('.report-review .pre').innerText(), '180 minutes')
      assert.deepEqual((await root('state')).jobs, before.jobs)
      assert.equal(sent[1].skillVersion, inspected.version)
      assert.equal(sent[1].input, skill)
      assert.doesNotMatch(JSON.stringify(sent[1]), /Convert 3/)
      assert.ok(await form.evaluate(f => f.scrollWidth <= f.clientWidth + 1))
      await form.locator('.report-enable').press('Enter')
      await form.waitFor({ state: 'detached', timeout: proofTimeout })
      job = (await root('state')).jobs.find(j => j.localTool === name)
      assert.equal(job.executable, proof)
      assert.equal(job.sourceKind, 'skill')
      await root('deleteSkill', { id: skill, base: question })
      await root('saveSkill', { id: skill, input: question })
      await assert.rejects(root('runJob', { id: job.id, receipt: 'status' }), /revoked/)
      await page.evaluate(() => { location.hash = '#/scripts' })
      await page.locator(`[data-job="${job.id}"]`).getByText('Report revoked').waitFor()
      assert.equal((await root('stats')).usage.count, baseline)
      console.log('PASS  supported skill stays an editable offline question, command stays quoted, mobile report and revocation')
    })
  } finally {
    if (job) await root('unschedule', { id: job.id })
    if ((await root('state')).custom.includes(name)) await root('deleteTool', { id: name })
    for (const id of [skill, command]) {
      if ((await root('state')).skills.includes(id)) {
        await root('deleteSkill', { id, base: await root('skill', { id }) })
      }
    }
    await root('config', cfg)
  }
}
