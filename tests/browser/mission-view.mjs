import assert from 'node:assert/strict'

export const viewerAssets = new Map([
  ['/', 'runtime/develop/watch.html'],
  ['/watch.js', 'runtime/develop/watch.js'],
  ['/watch-usage.js', 'runtime/develop/watch-usage.js'],
  ['/share.js', 'runtime/develop/share.js'],
  ['/watch.css', 'runtime/develop/watch.css'],
  ['/mark.svg', 'web/mark.svg'],
  ['/hex.webp', 'web/hex.webp'],
])

export async function checkMissionView(page, poll, visible, fits, { patch, key }) {
  await checkFocusedView(page, poll, visible, fits, patch)
  const saved = { ...patch, stage: 'ready', mode: 'interface', retryDraft: 'draft-watch',
    goal: 'Confirm the proposed change. ' + 'Long request. '.repeat(88),
    chat: ['**Plan**\n```\n<button>Publish</button>\n```', 'Source evidence.', 'A boundary.\n\n`src/tasks.rt`\n' + 'Long line '.repeat(110)] }
  await page.setViewportSize({ width: 390, height: 760 })
  await poll(saved)
  await visible('#stage', 'Unverified draft')
  await page.evaluate(() => window.scrollTo(0, 0))
  const jump = id => page.locator('nav [aria-controls="' + id + '"]')
  const changes = page.locator('#openPatch')
  await visible('#openPatch', 'View changes')
  assert.ok(await page.locator('#title').evaluate(el => el.getBoundingClientRect().bottom < innerHeight))
  assert.ok(await changes.evaluate(el => el.getBoundingClientRect().bottom < innerHeight))
  assert.equal(await page.textContent('#added'), '+1')
  assert.equal(await page.textContent('#removed'), '−1')
  assert.ok(await page.locator('#description').isHidden())
  assert.ok(await fits())
  await changes.press('Enter')
  assert.ok(await page.locator('#proposal:focus').count())
  assert.ok(await page.locator('#diff').evaluate(el => el.getBoundingClientRect().top < innerHeight))
  const wrap = page.getByRole('button', { name: 'Wrap lines' })
  await wrap.click()
  assert.ok(await page.locator('pre').evaluate(el => el.scrollWidth <= el.clientWidth))
  assert.equal(await page.textContent('#diff'), saved.diff)
  await jump('agents').click()
  assert.equal(await page.locator('#plan button:visible').count(), 3)
  await page.getByRole('button', { name: 'Read Source researcher report' }).press('Enter')
  assert.ok(await page.locator('#chat .report-more[open] summary:focus').count())
  assert.equal(await page.locator('#chat .report-more[open] .report-text').innerText(), saved.chat[1])
  await jump('chat').click()
  assert.ok(await page.locator('#chat:focus').count())
  const plan = page.locator('#chat .report-more').first()
  await plan.locator('summary').press('Enter')
  assert.equal(await plan.locator('.report-text').textContent(), saved.chat[0])
  assert.equal(await plan.locator('strong').innerText(), 'Plan')
  assert.match(await plan.locator('code.block').innerText(), /<button>Publish<\/button>/)
  assert.equal(await plan.locator('button').count(), 0)
  const evidence = page.locator('#chat .report-more').last()
  await evidence.locator('summary').press('Enter')
  const body = evidence.locator('.report-text')
  assert.equal(await body.textContent(), saved.chat[2])
  assert.equal(await body.locator('code').innerText(), 'src/tasks.rt')
  assert.ok(!(await body.innerText()).includes('`'))
  await evidence.getByLabel('Show source').check()
  assert.equal(await body.innerText(), saved.chat[2])
  await poll({ ...saved, updated: saved.updated + 1000 })
  assert.ok(await body.isVisible())
  assert.equal(await body.innerText(), saved.chat[2])
  assert.equal(new URL(page.url()).hash, '#' + key)
  await jump('overview').click()
  assert.ok(await page.locator('#overview:focus').count())
  await page.setViewportSize({ width: 320, height: 640 })
  assert.ok(await fits())
  await poll({ ...saved, diff: '', title: '', summary: '', chat: undefined, stage: 'stopped' })
  await visible('#stage', 'Mission stopped')
  assert.ok(await changes.isHidden())
  assert.ok(await jump('chat').isHidden())
  assert.equal(await page.locator('#plan button:visible').count(), 0)
  assert.ok(await jump('proposal').isHidden())
  await poll(null, 403)
  await visible('#status', 'Access denied')
  assert.ok(await page.locator('nav').isHidden())
  assert.equal(await page.textContent('#added'), '')
  assert.ok(!(await page.textContent('body')).includes(saved.title))
  console.log('PASS  mission outcomes, exact patch counts, report navigation and private link retention on phones')
}

async function checkFocusedView(page, poll, visible, fits, patch) {
  const run = { ...patch, focused: true, stage: 'starting', task: undefined, branch: 'hex/draft-focused',
    chat: ['This is a proposal, never a planner report.'], diff: '', title: '', summary: '' }
  const workers = page.locator('#plan li:visible')
  const row = workers.first()
  await poll(run)
  await visible('#branch', run.branch)
  assert.equal(await page.innerText('#calls'), '— / 4')
  assert.equal(await workers.count(), 1)
  assert.ok(await page.locator('#chat').isHidden())
  assert.equal(await page.textContent('#chatMessages'), '')
  assert.equal(await page.locator('meter').getAttribute('max'), '4')
  const task = { phases: 1, completed: 0, callsUsed: 1, callLimit: 4, workerCalls: [0, 0, 0, 1, 0] }
  const update = async (label, extra) => {
    await poll({ ...run, stage: 'mission', updated: await page.evaluate(() => Date.now()), task: { ...task, ...extra } })
    await visible('#stage', label)
    assert.doesNotMatch(await page.innerText('#agents'), /Planner|researcher|of 4 saved/i)
  }
  await update('Writing the patch', { reviewState: 'requested' })
  assert.equal(await row.getAttribute('data-state'), 'active')
  assert.match(await row.innerText(), /Implementer[\s\S]*1 \/ 2 calls/)
  await update('Checking the proposed edit', { reviewState: 'checking' })
  assert.equal(await page.innerText('#review'), 'Pending')
  await update('Reviewing the patch', { reviewState: 'checking', callsUsed: 2, workerCalls: [0, 0, 0, 1, 1] })
  assert.equal(await page.innerText('#review'), 'Checking proposal')
  await update('Correcting the patch', { reviewState: 'repairing', callsUsed: 2, workerCalls: [0, 0, 0, 1, 1] })
  assert.equal(await row.getAttribute('data-state'), 'active')
  for (const [reviews, status] of ['Source check failed', 'Not confirmed', 'Rejected'].entries()) {
    await poll({ ...run, stage: 'stopped', goal: 'Rejected ' + reviews, task: { ...task, reviewState: 'rejected',
      workerCalls: [0, 0, 0, 2, reviews], callsUsed: 2 + reviews } })
    await visible('#goal', 'Rejected ' + reviews)
    assert.equal(await page.innerText('#review'), reviews ? status : 'Not confirmed')
    if (!reviews) assert.match(await row.innerText(), /Source check failed/)
  }
  await update('Saving the reviewed draft', { reviewState: 'approved', callsUsed: 2, workerCalls: [0, 0, 0, 1, 1] })
  const usage = { callsUsed: 2, meteredCalls: 2, reportedTokens: 4184 }
  const approved = { ...task, ...usage, reviewState: 'approved', completed: 1, workerCalls: [0, 0, 0, 1, 1],
    phaseUsage: [usage] }
  const done = { ...run, stage: 'ready', task: approved, diff: patch.diff, recheckOf: 'draft-prior' }
  await poll(done)
  await visible('#stage', 'Ready for review')
  assert.equal(await page.innerText('#progress'), '1 of 1 saved')
  assert.equal(await page.innerText('#reviewCalls'), '1 / 2 calls')
  assert.equal(await page.innerText('#review'), 'Approved')
  assert.equal(await page.innerText('#calls'), '2 / 4')
  assert.equal(await row.locator('.phase-tokens').innerText(), 'Implementation + review · 4,184 tokens')
  assert.equal(await page.textContent('#diff'), patch.diff)
  const empty = { callsUsed: 0, meteredCalls: 0, reportedTokens: 0 }
  const one = { callsUsed: 1, meteredCalls: 1, reportedTokens: 2118 }
  const split = [empty, empty, empty, one, { ...one, reportedTokens: 2066 }]
  await poll({ ...done, task: { ...approved, workerUsage: split } })
  await visible('#reviewTokens', '2,066 tokens')
  assert.equal(await row.locator('.phase-tokens').innerText(), '2,118 tokens')
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 780 })
    assert.ok(await fits())
  }
  await poll({ ...done, task: { ...approved, workerUsage: [...split.slice(0, 4), one] }, goal: 'Wrong split' })
  await visible('#goal', 'Wrong split')
  assert.equal(await page.textContent('#reviewTokens'), '')
  assert.equal(await row.locator('.phase-tokens').innerText(), 'Implementation + review · 4,184 tokens')
  await poll({ ...done, task: { ...approved, workerCalls: [1, 0, 0, 1, 0] }, goal: 'Wrong role' })
  await visible('#goal', 'Wrong role')
  assert.ok(await row.locator('.worker-line').isHidden())
  assert.equal(await page.textContent('#reviewCalls'), '')
  await poll(patch)
  await visible('#branch', patch.branch)
  assert.equal(await workers.count(), 4)
  assert.equal(await page.locator('meter').getAttribute('max'), '16')
  assert.equal(await page.textContent('#reviewTokens'), '')
}
