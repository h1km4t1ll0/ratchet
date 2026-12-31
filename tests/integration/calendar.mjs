import assert from 'node:assert/strict'
import { withChat } from '../composer.mjs'
import { proofTimeout } from '../custom.mjs'

export async function testWeeklyEditor(url, credentials, root) {
  const id = 'weekly-clock'
  const shift = 330
  const cron = '45 7 * * 2,4,6'
  const script = 'fn run() { hex::post("Weekly reminder"); }'
  const saved = async () => (await root('state')).jobs.find(j => j.id === id)
  const local = ms => new Date(ms + shift * 60000)
  await root('createJob', { id, title: 'Calendar', cron: '0 9 * * 1-5', offset: String(shift), script })
  try {
    await root('pauseJob', { id })
    const before = await saved()
    await withChat(url, credentials, async (page, click) => {
      if (!await page.isVisible('#rail .agent-nav[open]')) await click('#rail .agent-nav summary')
      await click('#rail [data-id=clock]')
      await page.setViewportSize({ width: 320, height: 680 })
      await click('[data-job="weekly-clock"] [data-act=editJob]')
      await click('#jobPlan > details:has([name=cron]) > summary')
      await page.fill('#localTime', '07:45')
      const pending = page.waitForResponse(r => r.url().endsWith('/api') &&
        r.request().postDataJSON().op === 'cronPreview' && r.request().postDataJSON().cron === cron)
      for (const day of [1, 3, 5, 6]) await click('.week-picks [data-id="' + day + '"]')
      const response = await pending
      assert.equal(response.request().postDataJSON().offset, '330')
      const { data } = await response.json()
      assert.equal(data.length, 3)
      assert.deepEqual(data.map(ms => local(ms).getUTCDay()).sort(), [2, 4, 6])
      for (const ms of data) assert.equal(local(ms).toISOString().slice(11, 19), '07:45:00')
      assert.ok(data[0] < data[1] && data[1] < data[2])
      assert.equal(await page.innerText('#freq'), 'Tue, Thu, Sat · 07:45')
      assert.match(await page.innerText('.plan-time small'), /UTC\+05:30/)
      await page.locator('#nextDates').getByText(/Upcoming runs/).waitFor()
      assert.deepEqual(await saved(), before)
      await click('#jobPlan .primary')
      await page.waitForSelector('#jobPlan', { state: 'hidden', timeout: proofTimeout })
      assert.deepEqual(await saved(), { ...before, cron })
      await root('resumeJob', { id })
      const active = await saved()
      assert.ok(data.includes(active.next))
      assert.equal(active.executable, before.executable)
    })
  } finally {
    await root('unschedule', { id })
  }
  console.log('PASS  mobile weekday selection, real previews, paused save and resume at UTC+05:30')
}

// Exercise the real preview endpoint without creating a job, verifying
// code or relying on a particular year or browser time zone.
export async function testLeapPreview(url, credentials, root) {
  const before = (await root('state')).jobs
  await withChat(url, credentials, async (page, click) => {
    if (!await page.isVisible('#rail .agent-nav[open]')) await click('#rail .agent-nav summary')
    await click('#rail [data-id=clock]')
    if (before.length) await click('[data-act=makeJob]')
    await click('.hex-request [data-act=writeScript]')
    await page.setViewportSize({ width: 320, height: 680 })
    await click('#jobPlan > details:has([name=cron]) > summary')
    await click('#jobPlan details details > summary')
    const cron = '0 0 29 2 *'
    const pending = page.waitForResponse(r => r.url().endsWith('/api') &&
      r.request().postDataJSON().op === 'cronPreview' && r.request().postDataJSON().cron === cron)
    await page.fill('#jobPlan [name=cron]', cron)
    const response = await pending
    const { data } = await response.json()
    const offset = Number(response.request().postDataJSON().offset)
    const runs = page.locator('#nextDates time')
    await page.locator('#nextDates').getByText(/Upcoming runs/).waitFor()
    assert.equal(await runs.count(), 3)
    const years = new Set()
    for (let i = 0; i < 3; i++) {
      const row = runs.nth(i)
      const local = new Date(data[i] + offset * 60000)
      assert.equal(local.toISOString().slice(5, 16), '02-29T00:00')
      assert.equal(await row.getAttribute('datetime'), new Date(data[i]).toISOString())
      assert.ok((await row.innerText()).includes(String(local.getUTCFullYear())))
      assert.equal(await row.locator('strong').innerText(), '00:00')
      years.add(local.getUTCFullYear())
    }
    assert.equal(years.size, 3)
    assert.deepEqual((await root('state')).jobs, before)
  })
  console.log('PASS  three real leap-day runs with local years and UTC instants, no task created')
}
