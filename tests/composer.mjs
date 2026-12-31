import { staticPath } from './assets.mjs'
import { checkDeviceSetup } from './browser/device-setup.mjs'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

// The isolated engine serves only /api. Fulfil static requests from this checkout.
export async function withChat(url, credentials, test, setup) {
  const require = createRequire(new URL('../.toolchain/ui/package.json', import.meta.url))
  const { chromium } = require('playwright')
  const executablePath = process.env.RATCHET_TEST_CHROME
  const browser = await chromium.launch(executablePath ? { executablePath } : { channel: 'chrome' })
  try {
    const base = new URL(url).origin
    const page = await browser.newPage()
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.route(base + '/**', (route) => {
      const path = new URL(route.request().url()).pathname
      if (path === '/api') return route.continue()
      const file = staticPath(path)
      if (!file) return route.abort()
      return route.fulfill({ path: fileURLToPath(new URL('../web' + file, import.meta.url)) })
    })
    if (setup) await setup(page)
    page.setDefaultTimeout(7500)
    await page.goto(base)
    const click = (selector) => page.locator(selector).click()
    await page.fill('#login [name=username]', credentials.username)
    await page.fill('#login [name=password]', credentials.password)
    await click('#login .primary')
    await test(page, click)
    assert.deepEqual(errors, [])
  } catch (e) {
    const page = browser.contexts()[0]?.pages()[0]
    if (page) console.error(new URL(page.url()).hash, await page.locator('.hex-error:visible,#toast').allTextContents())
    throw e
  } finally {
    await browser.close()
  }
}

// A previous empty chat can show the same suggestions while the new chat
// is loading. Do not send keyboard events to the inert outgoing view.
export async function openEmptyChat(page, click) {
  const previous = new URL(page.url()).hash
  await click('#rail [data-act=new]')
  await page.waitForFunction(hash => location.hash !== hash && location.hash.startsWith('#/chats/') &&
    document.querySelector('#view:not([inert]) #compose textarea') !== null, previous)
}

// Replay a poll with a newly arrived tool call ahead of the one being read.
// Keep the fixture's actual conversation and composer intact.
async function checkDisclosures(page) {
  const size = page.viewportSize()
  await page.setViewportSize({ width: 320, height: 600 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const sample = await page.evaluateHandle(async () => {
    const { workspaceView } = await import('/app/view.js')
    const feed = document.querySelector('#feed')
    const saved = [...feed.childNodes]
    feed.replaceChildren()
    const action = time => ({
      role: 'action', time, content: JSON.stringify({ tool: 'read', path: 'example/'.repeat(6) + '<img>.txt' }),
    })
    const reply = { role: 'observation', time: 23, content: '<svg onload=alert(1)>\n' + 'output\n'.repeat(50) }
    const app = {
      state: { config: { tools: 'read' } }, user: { role: 'admin' }, chatId: 'trace',
      messages: [{ role: 'user', content: 'Request\n'.repeat(15), time: 1 }, action(22), reply],
    }
    const { thread } = workspaceView(app, { isChecking: () => false, bind() {}, repaint() {} })
    thread()
    return {
      refresh() {
        app.messages.splice(1, 0, action(12), { ...reply, time: 13 })
        thread()
      },
      send() {
        app.messages.push({ role: 'user', time: 24, content: 'Next message' })
        thread(true)
      },
      switchChat() {
        app.chatId = 'different-chat'
        thread()
      },
      finish() { feed.replaceChildren(...saved) },
    }
  })
  const header = page.locator('#feed .tool-trace > summary')
  await header.press('Enter')
  const position = await header.evaluate(el => {
    el.scrollIntoView({ block: 'center' })
    return el.getBoundingClientRect().top
  })
  assert.equal(await header.evaluate(el => getComputedStyle(el).listStyleType), 'none')
  assert.equal(await header.evaluate(el => getComputedStyle(el, '::after').transitionDuration), '0s')
  assert.equal(await page.locator('#feed .tool-trace img, #feed .tool-trace pre svg').count(), 0)
  assert.match(await page.locator('.tool-trace pre').last().innerText(), /<svg onload=alert\(1\)>/)
  assert.ok(await page.locator('#feed').evaluate(el => el.scrollWidth <= el.clientWidth))
  await sample.evaluate(sample => sample.refresh())
  assert.deepEqual(await header.evaluateAll(rows => rows.map(el => el.parentNode.open)), [false, true])
  assert.ok(await header.last().evaluate(el => el === document.activeElement))
  assert.ok(Math.abs((await header.last().boundingBox()).y - position) < 2)
  await sample.evaluate(sample => sample.send())
  assert.deepEqual(await header.evaluateAll(rows => rows.map(el => el.parentNode.open)), [false, true])
  await header.last().press('Space')
  assert.equal(await page.locator('.tool-trace[open]').count(), 0)
  await header.last().press('Enter')
  await sample.evaluate(sample => sample.switchChat())
  assert.equal(await page.locator('.tool-trace[open]').count(), 0)
  await sample.evaluate(sample => sample.finish())
  await sample.dispose()
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.setViewportSize(size)
}

export async function testComposer(url, credentials, fixture) {
  await withChat(url, credentials, async (page, click) => {
    const text = page.locator('#compose textarea')
    await text.fill('Draft')
    await click('.provider')
    await page.locator('#quick input[type=range]').press('End')
    await page.keyboard.press('Escape')
    for (const [lang, effort] of [
      ['ru', 'Высокий'],
      ['en', 'High'],
    ]) {
      await click('#top .language')
      await click(`[data-language="${lang}"]`)
      await page.waitForSelector(`html[lang="${lang}"]`)
      assert.equal(await page.innerText('.depth-label'), effort)
      assert.equal(await text.inputValue(), 'Draft')
    }
    for (const width of [320, 375, 510, 1360]) {
      await page.setViewportSize({ width, height: width === 320 ? 550 : 740 })
      const position = await text.boundingBox()
      await click('.mode-btn')
      assert.deepEqual(await text.boundingBox(), position)
      await click('#quick [data-act=quickTools]')
      await click('#quick [data-act=quickBack]')
      await click('#quick [data-id=read]')
      await text.press('Control+/')
      await page.fill('#commandSearch', '/use ')
      assert.equal(await page.locator('#quick [data-id^="use "]').count(), 0, 'read-only hides custom tools')
      await page.keyboard.press('Escape')
      await page.keyboard.press('Escape')
      assert.equal(await page.locator('#quick:visible').count(), 0)
      assert.equal(await text.inputValue(), 'Draft')
      await click('.provider')
      await page.locator('#quick input[type=range]').press('End')
      assert.equal(await page.innerText('#levelName'), 'High')
      await click('#quick [data-act=catalog]')
      await page.waitForSelector('#quick #picker .primary:enabled')
      const provider = '#quick .choice-field[data-choice=provider]'
      await click(provider)
      const choices = page.locator('#quick .choice-menu:popover-open')
      await choices.waitFor()
      assert.equal(await choices.locator('[aria-selected=true]').innerText(), 'MLX on this Mac')
      const bounds = await choices.boundingBox()
      assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width && bounds.y >= 0)
      assert.ok(bounds.y + bounds.height <= page.viewportSize().height)
      await page.keyboard.press('ArrowDown')
      await page.keyboard.press('Escape')
      assert.equal(await page.inputValue('#quick select[name=provider]'), 'mlx')
      assert.equal(await page.getAttribute(provider, 'aria-expanded'), 'false')
      assert.equal(
        await page.evaluate(
          () =>
            document.documentElement.scrollWidth > innerWidth ||
            ['#quick', '.bar'].some((s) => {
              const el = document.querySelector(s)
              return el.scrollWidth > el.clientWidth + 1
            }),
        ),
        false,
      )
      await page.keyboard.press('Escape')
      assert.equal(await text.inputValue(), 'Draft')
    }
    await click('.mode-btn')
    await click('#quick [data-id=full]')
    await click('.provider')
    await page.locator('#quick input[type=range]').press('Home')
    await page.locator('#quick input[type=range]').press('ArrowRight')
    await page.keyboard.press('Escape')
    const sent = page.waitForRequest((r) => r.method() === 'POST' && r.postDataJSON().op === 'chat')
    await text.fill('Reply with only the word OK.')
    await text.press('Enter')
    const payload = (await sent).postDataJSON()
    assert.equal(payload.effort, 'low')
    assert.equal(payload.stream, 'reasoning')
    assert.equal(payload.access, 'full')
    await page.waitForSelector('.author', { timeout: 45000 })
    const thought = page.locator('.thought-toggle')
    if (fixture) assert.equal(await thought.count(), 1)
    if (await thought.count()) {
      await page.waitForSelector('.thought:not(.is-thinking)')
      assert.equal(await thought.getAttribute('aria-expanded'), 'false')
      await thought.click()
      assert.ok((await page.innerText('.thought-body')).trim())
      assert.equal(await page.locator('.thought-body img, .msg .pre b').count(), 0)
      await thought.press('Enter')
      assert.equal(await thought.getAttribute('aria-expanded'), 'false')
    }
    if (fixture) await checkDisclosures(page)
    assert.equal(await page.locator('.mode-btn').getAttribute('data-mode'), 'ask')
    await text.fill('Second draft')
    if (!await page.isVisible('#rail .agent-nav[open]')) await click('#rail .agent-nav summary')
    await click('#rail [data-id=settings]')
    await page.waitForSelector('#probeResult.live')
    await click('[data-act=backChat]')
    assert.equal(await text.inputValue(), 'Second draft')
    await click('[data-act=feedback]')
    assert.equal(await page.locator('dialog textarea').count(), 1)
    await page.fill('dialog textarea', 'Be concise. Skip the introduction.')
    await click('dialog .primary')
    await page.waitForSelector('#rulePlan', { timeout: 60000 })
    assert.ok(await page.innerText('#rulePlan .trial .pre'))
    const rule = await page.inputValue('#rulePlan textarea')
    assert.ok(rule.trim())
    await click('#rulePlan .primary')
    await page.waitForSelector('dialog', { state: 'hidden' })
    assert.equal(await text.inputValue(), 'Second draft')
    await click('#rail [data-id=evolve]')
    assert.equal(await page.innerText('.hex-rules .pre'), rule.trim())
    page.once('dialog', (d) => d.accept())
    await click('[data-act=rollback]')
    await page.getByText('Base instruction', { exact: true }).waitFor()
    await click('[data-act=backChat]')
    await page.setViewportSize({ width: 375, height: 720 })
    await text.fill('Every weekday at 9 remind me to check email')
    await text.press('Enter')
    const originalChat = page.url()
    await page.waitForSelector('#chatPlan', { timeout: 60000 })
    assert.equal(await page.locator('dialog[open]').count(), 0)
    await fixture?.checkpoint(page)
    await page.reload()
    await page.getByText(/Upcoming runs/).waitFor()
    await click('#chatPlan .primary')
    await page.waitForSelector('.live-job')
    await click('.live-job [data-act=pauseJob]')
    await page.waitForSelector('.live-job [data-act=resumeJob]')
    await fixture?.checkManualRun(page, click)
    await click('.live-job [data-act=editInThread]')
    await fixture?.checkInlineRetention(page, click)
    await fixture?.checkCalendar(page, click, '#chatEdit', 320)
    await fixture?.checkStaleEditor(page, click, '#chatEdit')
    if (fixture) {
      await fixture.checkRecovery(page, click, '#chatEdit')
      await click('#chatEdit [data-act=cancelEdit]')
      await click('.live-job [data-act=editInThread]')
    }
    await page.fill('#chatEdit [name=title]', 'Morning task')
    await click('#chatEdit .primary')
    await page.locator('.live-job').getByText('Morning task', { exact: true }).waitFor()
    assert.equal(await page.locator('#chatEdit').count(), 0)
    await page.waitForSelector('.live-job [data-act=resumeJob]')
    await click('.deep-link[href^="#/scripts/"]')
    await page.waitForSelector('#jobPlan [name=script]:visible')
    await fixture?.checkCalendar(page, click, '#jobPlan', 1280)
    await fixture?.checkStaleEditor(page, click, '#jobPlan')
    await fixture?.checkRecovery(page, click, '#jobPlan')
    await page.setViewportSize({ width: 375, height: 720 })
    await page.goBack()
    await page.waitForSelector('#compose')
    assert.equal(page.url(), originalChat)
    await text.fill('Give me a link to the knowledge base')
    await text.press('Enter')
    await page.waitForSelector('.deep-link[href="#/knowledge"]')
    await click('.deep-link[href="#/knowledge"]')
    await page.waitForSelector('#memory')
    await page.goBack()
    await page.waitForSelector('#compose')
    if (fixture) await text.fill('Keep this draft')
    await click('[data-act=quickCommands]')
    await click('[data-act=computer]')
    await page.waitForSelector('.devices')
    if (fixture) await checkDeviceSetup(page)
    await page.keyboard.press('Escape')
    if (fixture) await text.fill('')
    await fixture?.checkpoint(page)
    await testKnowledge(page)
    console.log('PASS  links, browser history, inline jobs and opt-in device picker')
    console.log('PASS  chat feedback, preview, adoption, rollback, mobile schedule and paused edits')
    console.log('PASS  composer, responsive layout, in-chat controls, draft')
    if (fixture) await fixture.check(page, click)
  }, fixture?.setup)
}

// Requires an authenticated chat with at least one assistant message.
export async function testKnowledge(page) {
  const click = (selector) => page.locator(selector).first().click()
  await page.setViewportSize({ width: 320, height: 720 })
  await click('[data-act=noteDraft]')
  await page.fill('#saveNote textarea', 'é'.repeat(2049))
  assert.ok(await page.locator('#saveNote .primary').isDisabled())
  await page.fill('#saveNote textarea', 'Build <b>test</b>\n   and verification')
  await click('#saveNote .primary')
  await page.waitForSelector('dialog[open]', { state: 'hidden' })
  assert.ok(await page.locator('#compose textarea').isVisible())
  await page.goto(new URL('/#/knowledge', page.url()).href)
  await page.waitForFunction(() => document.querySelector('#memory textarea')?.value.includes('Build <b>test</b> and verification'))
  await page.fill('#memory textarea', 'new version')
  await click('#memory .primary')
  await page.waitForFunction(() => document.querySelector('#memory textarea')?.defaultValue === 'new version')
  await click('[data-act=memoryHistory]')
  await click('.versions summary')
  assert.match(await page.locator('.versions .pre').first().innerText(), /Build <b>test<\/b> and verification/)
  assert.equal(await page.locator('.versions b').count(), 0)
  for (const width of [320, 375, 1280]) {
    await page.setViewportSize({ width, height: 720 })
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width)
    assert.ok(await page.locator('dialog').evaluate(el => el.scrollWidth === el.clientWidth))
  }
  await click('[data-act=restoreMemory]')
  await page.waitForFunction(() => document.querySelector('#memory textarea')?.value.includes('Build'))
  await click('[data-act=memoryHistory]')
  page.once('dialog', d => d.accept())
  await click('[data-act=clearMemoryHistory]')
  await page.waitForSelector('dialog[open]', { state: 'hidden' })
  await click('[data-act=memoryHistory]')
  await page.getByText('No previous versions.').waitFor()
  console.log('PASS  chat note, byte limit, escaped preview, restore, clear history and narrow layout')
}
