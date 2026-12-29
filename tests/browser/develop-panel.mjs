import assert from 'node:assert/strict'
import { base } from './fixture.mjs'

export async function openFromChat(page) {
  const entry = page.locator('#feed [data-act=develop]')
  assert.ok(await entry.isVisible(), 'admins can open development from a new chat')
  assert.match(await entry.innerText(), /Develop with Hex/)
  await entry.focus()
  await page.keyboard.press('Enter')
}

// A viewport resize can fire the media-query change after Playwright
// returns. Measure the settled layout, never a sheet still sliding in.
export async function checkFit(page, dialog) {
  const { width, height } = page.viewportSize()
  const mode = width < 1100 ? ':modal' : ':not(:modal)'
  await page.locator('#modal[open], #developPanel[open]' + mode).waitFor()
  const overflow = await dialog.evaluate(async el => {
    await Promise.all(el.getAnimations().map(animation => animation.finished))
    const box = el.getBoundingClientRect()
    const { scrollWidth, clientWidth } = el
    const content = el.querySelector('#develop').scrollWidth
    if (box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight &&
        scrollWidth <= clientWidth && content <= clientWidth) return null
    return { box: box.toJSON(), scrollWidth, clientWidth, content }
  })
  assert.equal(overflow, null, 'development view should fit at ' + width + '×' + height)
}

// Check the visible plan without opening a disclosure or invoking an agent.
export async function checkResearchers(page, { info, result, dialog, stop, fits }) {
  const task = { completed: 1, partner: 3, callsUsed: 3, callLimit: 16, meteredCalls: 2,
    reportedTokens: 12345, workerCalls: [1, 1, 1, 0, 0], dependencies: [[], [1], [1], [1, 2, 3]] }
  const sample = { run: result.run, goal: result.goal, base: result.base, files: result.files, stage: 'mission', task }
  info.current = sample
  await dialog.getByText(/3 \/ 16/).first().waitFor()
  const roles = dialog.locator('.hex-roles')
  const rows = roles.locator('li')
  const working = roles.locator('li[data-state=working]')
  const labels = () => working.locator('small:first-of-type').allInnerTexts()
  const states = () => rows.evaluateAll(items => items.map(el => el.dataset.state))
  assert.ok(await roles.evaluate(el => el.open), 'show both researchers without an extra click')
  assert.deepEqual(await states(), ['saved', 'working', 'working', 'queued', 'queued'])
  assert.deepEqual(await labels(), ['Working', 'Working'])
  assert.deepEqual(await working.locator('.hex-input').allInnerTexts(), ['Input · Planner', 'Input · Planner'])
  assert.deepEqual(await rows.locator('b').allInnerTexts(), ['1 / 4', '1 / 4', '1 / 4', '0 / 2', '0 / 2'])
  assert.ok(await working.first().isVisible() && await working.last().isVisible())
  await fits()
  const goal = dialog.locator('.develop-goal')
  assert.ok(await roles.evaluate(el => el.nextElementSibling?.classList.contains('hex-usage')),
    'show the active roles before the token breakdown')
  assert.ok(await goal.evaluate(el => {
    const pane = el.closest('#develop')
    return el.getBoundingClientRect().top >= pane.getBoundingClientRect().top &&
      el.getBoundingClientRect().bottom <= pane.querySelector('[role=status]').getBoundingClientRect().top
  }), 'show the mission goal before the live steps without scrolling')
  const scope = dialog.locator('details.develop-scope')
  assert.equal(await goal.textContent(), result.goal)
  assert.ok(await scope.evaluate(el => !el.open))
  const toggle = scope.locator('summary')
  await toggle.press('Enter')
  assert.deepEqual(await scope.locator('.develop-files code').allTextContents(), result.files)
  assert.equal(await scope.locator('.develop-pin code').innerText(), result.base)
  assert.equal(await scope.locator('[data-fake]').count(), 0)
  await fits()
  info.current = { ...sample, workerDelayed: true }
  await dialog.getByRole('heading', { name: 'Waiting for an update', exact: true }).waitFor()
  assert.ok(await toggle.evaluate(el => el.parentElement.open && document.activeElement === el))
  await toggle.press('Space')
  assert.ok(await scope.evaluate(el => !el.open))
  assert.deepEqual(await states(), ['saved', 'unknown', 'unknown', 'queued', 'queued'])
  assert.deepEqual(await rows.locator('b').allInnerTexts(), ['1 / 4', '1 / 4', '1 / 4', '0 / 2', '0 / 2'])
  assert.ok(await stop.isEnabled())
  info.current = { ...sample, task: { ...task, partner: undefined, staged: 3 } }
  await roles.getByText('Report saved, waiting to publish').waitFor()
  assert.deepEqual(await states(), ['saved', 'working', 'staged', 'queued', 'queued'])
  await roles.locator('summary').click()
  info.current = { ...sample, task: { ...task, partner: undefined, completed: 2,
    dependencies: [[], [1], [2], [1, 2, '<b data-fake>']] } }
  await dialog.getByRole('heading', { name: 'Boundary researcher', exact: true }).waitFor()
  assert.ok(await roles.evaluate(el => !el.open))
  assert.equal(await roles.locator('.hex-input,[data-fake]').count(), 0)
  await roles.locator('summary').press('Enter')
  assert.deepEqual(await states(), ['saved', 'saved', 'working', 'queued', 'queued'])
  const outage = route => route.request().postDataJSON().op === 'developStatus'
    ? route.fulfill({ status: 503, json: {} }) : route.fallback()
  await page.route(base + '/api', outage)
  try {
    await dialog.getByText(/Task updates unavailable/).waitFor()
    assert.equal(await working.count(), 0)
    await dialog.getByText(/Live updates paused/).waitFor()
    assert.deepEqual(await states(), ['saved', 'saved', 'unknown', 'queued', 'queued'])
  } finally { await page.unroute(base + '/api', outage) }
  info.current.task.dependencies = task.dependencies
  await dialog.getByRole('button', { name: 'Check status', exact: true }).click()
  await stop.waitFor()
  assert.deepEqual(await labels(), ['Working'])
  assert.deepEqual(await working.locator('.hex-input').allInnerTexts(), ['Input · Planner'])
}

// Keep a real status request pending while crossing the layout breakpoint.
// The same mission and composer must survive each move without a new lookup.
export async function checkPanel(page, fixture) {
  const { id, info, reads, changes, startRequest, delayStatus, draft, open, choose, submit, fits } = fixture
  const size = page.viewportSize()
  const panel = page.locator('#view dialog#developPanel[open]')
  const stop = panel.getByRole('button', { name: 'Stop', exact: true })
  const modal = page.locator('#modal[open]')
  const typed = 'Leave this question in the composer'
  const before = reads.length
  const lookup = { op: 'developInfo', id }
  const status = { op: 'developStatus', id, run: info.token }
  const polling = req => req.url() === base + '/api' && req.postDataJSON().op === 'developStatus'
  const heading = page.locator('#feed .greeting h1')
  const resume = page.locator('#feed .suggestions [data-act=showDevelopment]')
  const usage = page.locator('#feed button[data-jump=usage]')
  const spend = panel.locator('.hex-usage')
  const tiles = () => page.locator('#feed .suggestions > button:visible, #feed .suggestions .verify-link:visible')
    .evaluateAll(nodes => nodes.map(button => button.dataset.act))
  const welcome = await tiles()
  assert.ok(welcome.length > 1 && welcome.includes('writeScript'))
  const restored = async () => {
    assert.deepEqual(await tiles(), welcome, 'closing the panel must restore the normal welcome actions')
    assert.ok(await usage.isHidden())
    assert.ok(await resume.isVisible())
  }
  const missionControls = async () => {
    assert.deepEqual(await tiles(), [], 'unrelated welcome tiles must stay hidden beside a mission')
    assert.ok(await heading.isVisible() && await resume.isVisible())
    const items = page.locator('#feed .greeting h1:visible, #feed .suggestions button:visible')
    const { width, height } = page.viewportSize()
    assert.ok(await items.evaluateAll(nodes => {
      const bounds = document.querySelector('#feed').getBoundingClientRect()
      return nodes.length > 1 && nodes.every(item => {
        const box = item.getBoundingClientRect()
        return box.width > 0 && box.left >= bounds.left - 1 && box.right <= bounds.right + 1
      })
    }), 'the welcome headline and shortcuts must fit horizontally within the chat at ' + width + '×' + height)
  }

  await open()
  await choose()
  assert.ok(await modal.evaluate(el => el.matches(':modal')))
  assert.equal(await panel.count(), 0)
  const content = await modal.locator('#develop').elementHandle()
  const layout = async (width, height = 680) => {
    await page.setViewportSize({ width, height })
    await fits()
    assert.equal(await modal.count(), 0)
    assert.equal(await page.locator('#develop').count(), 1)
    assert.ok(await content.evaluate(el => el.isConnected && el.closest('#developPanel') !== null))
    await stop.waitFor()
    if (width >= 1100) {
      assert.ok(await panel.evaluate(el => {
        const bounds = el.getBoundingClientRect()
        return ['#feed', '#compose'].every(selector => {
          const item = document.querySelector(selector)
          const box = item.getBoundingClientRect()
          return !item.closest('[inert]') && box.width > 0 && box.height > 0 && box.right <= bounds.left + 1
        })
      }), 'the panel must sit to the right of both the feed and composer')
      await missionControls()
      assert.ok(await draft.isEditable())
      await draft.click()
    }
  }

  const release = delayStatus()
  let original
  try {
    const [request] = await Promise.all([page.waitForRequest(polling), submit.click()])
    original = info.current
    assert.equal(await heading.textContent(), 'Preparing the mission')
    assert.equal(await page.locator('#feed [data-fake]').count(), 0)
    assert.ok(await resume.isVisible())
    assert.ok(await usage.isHidden(), 'usage is unavailable before the first receipt')
    await resume.click()
    assert.ok(await panel.locator('[data-dismiss]').evaluate(b => b === document.activeElement))
    assert.equal(await panel.count(), 1, 'a live mission should dock in the chat after approval')
    await layout(size.width, size.height)
    await draft.fill(typed)
    await draft.press('Escape')
    assert.ok(await panel.isVisible(), 'Escape in the composer must leave the panel open')
    for (const [width, height] of [[1099], [320], [1100, 800], [390], [1100], [size.width]]) {
      await layout(width, height)
      assert.equal(await draft.inputValue(), typed)
    }
    // This exceeds the normal 1.2 s poll interval. A second loop would
    // contact the host even though the first request is still in flight.
    await assert.rejects(page.waitForRequest(polling, { timeout: 1500 }), { name: 'TimeoutError' })
    assert.deepEqual(reads.slice(before), [lookup, status])
    assert.deepEqual(changes, [startRequest()])
    // Two review passes share the final phase with implementation. Zero
    // reported tokens and an unmetered attempt must be distinguishable.
    const row = (callsUsed, meteredCalls, reportedTokens) => ({ callsUsed, meteredCalls, reportedTokens })
    const research = [row(1, 1, 0), row(2, 1, 125), row(1, 0, 0)]
    info.current = { ...original, stage: 'verifying', checkStage: 'proof',
      task: { completed: 4, callLimit: 16, reviewState: 'approved', ...row(8, 5, 9125),
        workerCalls: [1, 2, 1, 2, 2], phaseUsage: [...research, row(4, 3, 9000)],
        workerUsage: [...research, row(2, 2, 7654), row(2, 1, 1346)] } }
    release()
    await (await request.response()).finished()
    await panel.getByText('Rattle proof and verdict', { exact: true }).first().waitFor()
    assert.equal(await heading.textContent(), 'Rattle proof and verdict')
    assert.deepEqual(reads.slice(before), [lookup, status, status])
    // Hold the next scheduled read so a slow machine cannot mistake a
    // regular poll for a request triggered by the local usage shortcut.
    const releaseUsage = delayStatus()
    try {
      await page.waitForRequest(polling)
      await missionControls()
      assert.ok(await usage.isVisible())
      assert.ok(await spend.evaluate(el => !el.open))
      await usage.click()
      assert.ok(await spend.evaluate(el => el.open))
      assert.ok(await spend.locator('summary').evaluate(el => el === document.activeElement))
      assert.ok(await spend.getByText('7,654', { exact: true }).isVisible())
      assert.deepEqual(reads.slice(before), [lookup, status, status, status])
      assert.deepEqual(changes, [startRequest()])
    } finally {
      releaseUsage()
    }
    assert.equal(await draft.inputValue(), typed)
    await stop.press('Escape')
    await panel.waitFor({ state: 'hidden' })
    assert.equal(await modal.count(), 0)
    assert.equal(await heading.textContent(), 'What can Hex do for you?')
    await restored()
    await draft.click()
    assert.equal(await draft.inputValue(), typed)

    await page.setViewportSize({ width: 320, height: 640 })
    const count = reads.length
    await resume.click()
    await page.locator('#developPanel:modal').waitFor()
    await stop.waitFor()
    assert.deepEqual(reads.slice(count), [lookup])
    await spend.locator('summary').click()
    assert.match(await spend.locator('summary').innerText(), /Reported tokens/)
    assert.deepEqual(await spend.locator('.hex-cost > span').allInnerTexts(),
      ['Planner', 'Source researcher', 'Boundary researcher', 'Implementer', 'Reviewer'])
    assert.deepEqual(await spend.locator('.hex-cost b').allInnerTexts(), ['0', '125', '—', '7,654', '1,346'])
    assert.deepEqual(await spend.locator('.hex-cost small').allInnerTexts(), ['(1 / 2)', '(0 / 1)', '(1 / 2)'])
    assert.match(await spend.innerText(), /Fractions show how many attempts reported tokens/)
    assert.deepEqual(await spend.locator('.hex-cost progress').evaluateAll(nodes =>
      nodes.map(el => [el.value, el.max])), [[0, 9125], [125, 9125], [7654, 9125], [1346, 9125]])
    assert.match(await panel.locator('.develop-head').innerText(), /8 \/ 16.*9,125.*5 \/ 8/s)
    await fits()
    await panel.getByRole('button', { name: 'Close', exact: true }).click()
    await panel.waitFor({ state: 'hidden' })
    await restored()
    await draft.click()
    assert.equal(await draft.inputValue(), typed)
    await draft.fill('')
    assert.deepEqual(changes, [startRequest()])
    console.log('PASS  live Hex panel docks beside chat, keeps one poller on resize and preserves unsent drafts')
  } finally {
    release()
    if (original) info.current = original
    await page.setViewportSize(size)
  }
}
