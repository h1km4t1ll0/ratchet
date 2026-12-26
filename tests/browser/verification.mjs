import assert from 'node:assert/strict'
import { readdirSync } from 'node:fs'
import { base, proof, draft, messages, requests, snippet } from './fixture.mjs'

async function checkWelcome(page) {
  const gear = page.locator('.hex-play picture img')
  await gear.waitFor()
  // The verifier and other shortcuts must stay clickable below the
  // centered composer, even while the artwork changes.
  await page.waitForFunction(() => !document.querySelector('#feed').getAnimations().length)
  let top
  for (const [motion, source] of [['no-preference', '/ratchet-turn.webp'], ['reduce', '/ratchet-3d.webp']]) {
    await page.emulateMedia({ reducedMotion: motion })
    await page.waitForFunction(src => {
      const img = document.querySelector('.hex-play picture img')
      return img?.currentSrc.endsWith(src) && img.complete && img.naturalWidth > 0
    }, source)
    const position = await page.locator('#compose').evaluate(box => {
      const bounds = box.getBoundingClientRect()
      const shortcuts = [...document.querySelectorAll('.suggestions button')]
      return {
        top: bounds.top,
        reachable: shortcuts.length > 0 && shortcuts.every(button => {
          const r = button.getBoundingClientRect()
          return r.top >= bounds.bottom && button.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
        }),
      }
    })
    top ??= position.top
    assert.equal(position.top, top, 'loading the static gear must not move the composer')
    assert.ok(position.reachable)
  }
  await page.emulateMedia({ reducedMotion: null })
  console.log('PASS  desktop shortcuts stay reachable with animated and static artwork')
}

async function checkDismissedProof(page, click) {
  const size = page.viewportSize()
  for (const [width, action, op] of [[1280, 'verifyJob', 'verifyScript'], [320, 'testJob', 'previewScript']]) {
    await page.setViewportSize({ width, height: 680 })
    const open = '.suggestions [data-act=writeScript]'
    await click(open)
    const previous = await page.locator('#jobPlan').elementHandle()
    let release
    const held = new Promise(resolve => { release = resolve })
    const failure = async route => {
      if (route.request().postDataJSON().op !== op) return route.fallback()
      await held
      await route.fulfill({ json: { error: 'Error from the previous editor' } })
    }
    await page.route(base + '/api', failure)
    try {
      const request = page.waitForRequest(r => r.url() === base + '/api' && r.postDataJSON().op === op)
      await click('[data-act=' + action + ']')
      await request
      await page.keyboard.press('Escape')
      await click(open)
      await page.fill('#codeSource', 'fn run() {}')
      release()
      // Wait until the old form has processed the error, not just the HTTP response.
      await page.waitForFunction(form => form.ariaBusy === 'false', previous)
      assert.doesNotMatch(await page.innerText('#toast'), /previous editor/)
      assert.equal(await page.textContent('#jobPlan .hex-error'), '')
      assert.equal(await page.inputValue('#codeSource'), 'fn run() {}')
      await page.keyboard.press('Escape')
    } finally {
      release()
      await page.unroute(base + '/api', failure)
      await previous.dispose()
    }
  }
  await page.setViewportSize(size)
  console.log('PASS  closing a proof or preview keeps its late errors out of the next editor')
}

export async function checkVerification(page, click) {
  await checkDismissedProof(page, click)
  await click('.suggestions [data-act=writeScript]')
  const code = page.locator('#jobPlan [name=script]')
  const badge = page.locator('#jobPlan .build-ok')
  const output = page.locator('#jobPlan .dry-run')
  assert.match(await code.inputValue(), /ensures \{ result ≡ eqb n 0 \}/)
  const initial = await code.inputValue()
  await click('[data-act=toggleExample]')
  assert.equal(await code.inputValue(), initial.replace('n == 0', 'n == 0 || n == 7'))
  assert.match(await page.innerText('.example-guide'), /violating the contract/)
  const brokenSource = await code.inputValue()
  const checkRepairs = page.locator('[data-act=compareFixes]')
  const comparison = page.locator('#repairChanges')
  // An old reply must not apply to a new edit, even after undo.
  let calls = 0
  const stale = async route => {
    if (route.request().postDataJSON().op !== 'compareRepair') return route.fallback()
    calls++
    await code.fill('fn run() {}')
    await code.fill(brokenSource)
    return route.fulfill({ json: { data: 'body' } })
  }
  await page.route(base + '/api', stale)
  const pending = page.waitForResponse(response => response.url() === base + '/api' &&
    response.request().postDataJSON().op === 'compareRepair')
  await checkRepairs.click()
  await (await pending).finished()
  await page.unroute(base + '/api', stale)
  assert.equal(calls, 1)
  assert.equal(await comparison.isVisible(), false)
  assert.equal(await checkRepairs.getAttribute('aria-expanded'), 'false')
  // A malformed second result must not leave the first card behind.
  const malformed = async route => {
    const req = route.request().postDataJSON()
    if (req.op !== 'compareRepair') return route.fallback()
    return route.fulfill({ json: { data: req.script.includes('result ≡ result') ? { proof } : 'body' } })
  }
  await page.route(base + '/api', malformed)
  await checkRepairs.click()
  await comparison.filter({ hasText: 'Ratchet server unavailable' }).waitFor()
  await page.unroute(base + '/api', malformed)
  assert.equal(await comparison.locator('.repair-change').count(), 0)
  assert.equal(await badge.count(), 0)
  const baseline = requests.length
  await checkRepairs.click()
  await comparison.locator('.blocked').waitFor()
  assert.equal(await checkRepairs.getAttribute('aria-expanded'), 'true')
  assert.equal(await code.inputValue(), brokenSource)
  assert.equal(await comparison.locator('.eligible del').textContent(), '− { n == 0 || n == 7 }')
  assert.equal(await comparison.locator('.eligible ins').textContent(), '+ { n == 0 }')
  assert.match(await comparison.locator('.blocked ins').textContent(), /result ≡ result/)
  assert.equal(await badge.count(), 0)
  assert.equal(await output.isVisible(), false)
  assert.ok(await comparison.evaluate(el => el.scrollWidth <= el.clientWidth))
  await checkRepairs.click()
  assert.equal(await comparison.isVisible(), false)
  await checkRepairs.click()
  assert.equal(await comparison.isVisible(), true)
  assert.deepEqual(requests.slice(baseline).filter(op => /Repair|Script|Job|plan|chat/.test(op)), ['compareRepair', 'compareRepair'])
  console.log('PASS  repair comparison sends only two read-only requests and preserves the editor')
  await click('[data-act=verifyJob]')
  const error = page.locator('#jobPlan .hex-error')
  await error.locator('.proof-failure').waitFor()
  assert.match(await error.innerText(), /Contract not proved/)
  assert.match(await error.innerText(), /Not executed/)
  assert.equal(await error.locator('code').innerText(), 'empty')
  await click('.proof-failure summary')
  assert.match(await error.innerText(), /has goals <img src=x>/)
  assert.equal(await error.locator('img').count(), 0)
  assert.equal(await badge.count(), 0)
  await click('[data-act=toggleExample]')
  assert.equal(await code.inputValue(), initial)
  assert.equal(await comparison.count(), 0)
  assert.equal(await error.textContent(), '')
  await click('[data-act=verifyJob]')
  await badge.waitFor()
  assert.match(await badge.innerText(), /Not executed/)
  await code.fill('timeout')
  await click('[data-act=verifyJob]')
  await error.locator('.proof-failure').waitFor()
  assert.match(await error.innerText(), /Verification failed/)
  assert.doesNotMatch(await error.innerText(), /Contract not proved/)
  assert.equal(await badge.count(), 0)
  for (const [script, action] of [['unexpected-output', 'verifyJob'], ['no-output-field', 'testJob']]) {
    await code.fill(script)
    await click('[data-act=' + action + ']')
    await page.locator('#jobPlan .hex-error:not(:empty)').waitFor()
    assert.equal(await badge.count(), 0)
    assert.equal(await output.isVisible(), false)
  }
  await code.fill('invalid')
  assert.equal(await page.locator('[data-act=toggleExample]').count(), 0)
  await click('[data-act=verifyJob]')
  await page.locator('#jobPlan .hex-error:not(:empty)').waitFor()
  assert.equal(await page.locator('#jobPlan .hex-error script').count(), 0)
  assert.equal(await badge.count(), 0)
  await code.fill('malformed')
  await click('[data-act=testJob]')
  await page.locator('#jobPlan .hex-error:not(:empty)').waitFor()
  assert.equal(await badge.count(), 0)
  assert.equal(await output.isVisible(), false)
  await code.fill(draft.script)
  const before = requests.length
  await click('[data-act=verifyJob]')
  await badge.waitFor()
  assert.deepEqual(requests.slice(before).filter(op => op.endsWith('Script')), ['verifyScript'])
  assert.equal(await output.isVisible(), false)
  await click('#jobPlan .build-ok')
  assert.equal(await page.innerText('.proof-info code'), proof)
  await click('[data-act=testJob]')
  await output.waitFor()
  assert.match(await badge.innerText(), /Test run/)
  assert.equal(await output.innerText(), '<em>preview</em>')
  assert.equal(await output.locator('em').count(), 0)
  await code.fill('changed')
  assert.equal(await badge.count(), 0)
  assert.equal(await output.isVisible(), false)
  await click('[data-act=scheduleCode]')
  await page.waitForSelector('#nextDates')
  assert.equal(await code.inputValue(), 'changed')
  assert.equal(await badge.count(), 0)
  await page.keyboard.press('Escape')
  console.log('PASS  settings, roles, stats, skills, proof, separate preview, safe diagnostics and edits')

  // Opening the schedule must retain the exact verified source and digest.
  await click('.suggestions [data-act=writeScript]')
  const original = '\n' + draft.script
  await code.fill(original)
  await click('[data-act=verifyJob]')
  await badge.waitFor()
  const afterProof = requests.length
  await click('[data-act=scheduleCode]')
  await page.waitForSelector('#nextDates')
  assert.equal(await code.inputValue(), original)
  assert.equal(await badge.count(), 1)
  await page.fill('#jobPlan [name=title]', 'Daily reminder')
  assert.equal(await page.textContent('#jobPlan .proof-info code'), proof)
  assert.equal(await output.isVisible(), false)
  assert.deepEqual(requests.slice(afterProof).filter(op => op.endsWith('Script')), [])
  await code.fill(original + ' ')
  assert.equal(await badge.count(), 0)
  await page.keyboard.press('Escape')
  console.log('PASS  scheduling retains the verified script and digest until a source edit')
  const compose = page.locator('#compose textarea')
  await compose.fill('Give me some code')
  await compose.press('Enter')
  const shortcut = page.locator('.snippet .check-snippet')
  await shortcut.waitFor()
  await page.waitForSelector('#compose .send[type=submit]')
  assert.equal(await shortcut.count(), 1)
  const previous = requests.length
  await page.setViewportSize({ width: 320, height: 550 })
  await click('.edit-trace > summary')
  assert.deepEqual(await page.locator('.edit-preview mark').allTextContents(), ['2', '5'])
  assert.equal(await page.locator('.edit-preview old').count(), 0)
  await click('.edit-preview summary')
  assert.deepEqual(JSON.parse(await page.innerText('.edit-preview details pre')), {
    old: '[api]\nretries=2\n<old>', input: '[api]\nretries=5\n<old>',
  })
  assert.match(await page.innerText('.edit-trace .danger'), /rejected/)
  assert.ok(await page.locator('.edit-trace').evaluate(d => d.scrollWidth <= d.clientWidth))
  await click('.edit-trace > summary')
  console.log('PASS  mobile edit trace, focused change, complete escaped strings and refusal')
  const receipt = page.locator('.ini-trace')
  const heading = receipt.locator('summary')
  await heading.focus()
  await heading.press('Enter')
  assert.deepEqual(await receipt.locator('dd').allTextContents(), ['[payments]', 'timeout'])
  assert.deepEqual(await receipt.locator('code').allTextContents(), ['20', '45'])
  assert.equal(await receipt.locator('.proof').count(), 0)
  assert.ok(await receipt.evaluate(d => d.scrollWidth <= d.clientWidth))
  assert.equal(requests.slice(previous).includes('chat'), false)
  await heading.press('Enter')
  console.log('PASS  keyboard inspection of a scoped INI edit on mobile')
  await click('.csv-trace summary')
  assert.equal(await page.textContent('.csv-receipt bdi'), 'total.txt')
  assert.ok(await page.locator('.csv-trace').evaluate(d => d.scrollWidth <= d.clientWidth))
  await click('[data-act=editCsv]')
  assert.equal(await page.inputValue('#csvQuery [name=filter]'), 'price=10')
  await page.fill('#csvQuery [name=filter]', 'type=tools')
  await click('#csvQuery .primary')
  assert.equal(await compose.inputValue(), '/sum_csv inventory.csv price type=tools')
  assert.equal(requests.slice(previous).includes('chat'), false)
  await compose.fill('Keep this draft')
  const beforeSnippet = requests.length
  for (const width of [1280, 320]) {
    await page.setViewportSize({ width, height: 680 })
    const saveSkill = page.locator('.user [data-act=skillFromMessage]').last()
    await saveSkill.click()
    assert.equal(await page.inputValue('#saveSkill textarea'), 'Give me some code')
    assert.equal(await page.inputValue('#saveSkill [name=id]'), '')
    await page.fill('#saveSkill [name=id]', 'sample')
    await click('#saveSkill .primary')
    assert.match(await page.textContent('#toast'), /Name is already taken/)
    await page.fill('#saveSkill [name=id]', 'another')
    await page.fill('#saveSkill textarea', 'Ж'.repeat(4100))
    await click('#saveSkill .primary')
    assert.match(await page.textContent('#toast'), /Instruction exceeds/)
    assert.equal(requests.slice(beforeSnippet).includes('saveSkill'), false)
    await page.keyboard.press('Escape')
    assert.equal(await compose.inputValue(), 'Keep this draft')
    await shortcut.click()
    assert.equal(await code.inputValue(), snippet)
    assert.equal(await badge.count(), 0)
    assert.equal(await page.locator('dialog img').count(), 0)
    await page.keyboard.press('Escape')
    assert.equal(await compose.inputValue(), 'Keep this draft')
    assert.ok(await shortcut.evaluate(el => el.getBoundingClientRect().right <= innerWidth))
  }
  await page.locator('.user [data-act=skillFromMessage]').last().click()
  await page.fill('#saveSkill [name=id]', 'repeat')
  await page.fill('#saveSkill textarea', 'Analyze the file')
  await click('#saveSkill .primary')
  await page.waitForSelector('#modal', { state: 'hidden' })
  await click('[data-act=quickCommands]')
  await click('.saved-commands [data-act=applySkill][data-id=repeat]')
  await page.waitForFunction(() => document.querySelector('#compose textarea').value.includes('Analyze the file'))
  assert.equal(await compose.inputValue(), 'Skill · repeat\nAnalyze the file\n\nKeep this draft')
  await compose.fill('Keep this draft')
  assert.equal(requests.slice(beforeSnippet).filter(op => op === 'saveSkill').length, 1)
  console.log('PASS  save a chat request as a skill, reject collisions and reuse without sending')
  assert.deepEqual(requests.slice(beforeSnippet).filter(op => op.endsWith('Script')), [])
  await shortcut.click()
  const checkRequest = page.waitForRequest(r => r.method() === 'POST' && r.postDataJSON().op === 'verifyScript')
  await click('[data-act=verifyJob]')
  assert.equal((await checkRequest).postDataJSON().script, snippet)
  await badge.waitFor()
  assert.equal(await output.isVisible(), false)
  await page.keyboard.press('Escape')
  assert.deepEqual(requests.slice(beforeSnippet).filter(op => op.endsWith('Script')), ['verifyScript'])
  console.log('PASS  Rattle snippets open in one step without executing or losing the chat draft')
  await page.setViewportSize({ width: 1280, height: 800 })
  await compose.fill('')
  messages.length = 0
  await click('#rail [data-act=new]')
  await checkWelcome(page)
  await page.setViewportSize({ width: 320, height: 680 })
  // Check all shipped languages and leave Russian selected for the repair flow.
  const locales = readdirSync('web/locales').filter(file => file.endsWith('.json')).map(file => file.slice(0, -5))
  for (const lang of ['en', ...locales.filter(code => code !== 'ru'), 'ru']) {
    if (lang !== 'en') {
      await click('#top .language')
      await click('[data-language=' + lang + ']')
      await page.waitForSelector('html[lang=' + lang + ']')
    }
    await page.locator('.suggestions .verify-link').waitFor()
    for (const height of [550, 680]) {
      await page.setViewportSize({ width: 320, height })
      const visible = await page.locator('.suggestions').evaluate(group => {
        const feed = document.querySelector('#feed').getBoundingClientRect()
        return [...group.querySelectorAll('button')].every(button => {
          const rect = button.getBoundingClientRect()
          return rect.left >= 0 && rect.right <= innerWidth && rect.top >= feed.top && rect.bottom <= feed.bottom
        })
      })
      assert.ok(visible, lang + ' new chat actions must fit above the composer at 320x' + height)
    }
  }
  console.log('PASS  new chat actions fit at 320x550 and 320x680 in every language')
  await click('.suggestions [data-act=writeScript]')
  await click('[data-act=toggleExample]')
  await checkRepairs.click()
  await comparison.locator('.blocked').waitFor()
  assert.match(await comparison.innerText(), /допускает любой результат/)
  assert.ok(await comparison.locator('code').evaluateAll(nodes => nodes.length === 2 &&
    nodes.every(node => node.scrollWidth <= node.clientWidth)))
  await click('[data-act=verifyJob]')
  await error.locator('.proof-failure').waitFor()
  assert.match(await error.innerText(), /Контракт не доказан/)
  await click('.proof-failure summary')
  assert.equal(await badge.count(), 0)
  assert.ok(await page.locator('#jobPlan').evaluate(el => el.scrollWidth <= el.clientWidth))
  await click('[data-act=toggleExample]')
  await click('[data-act=verifyJob]')
  await badge.waitFor()
  assert.match(await badge.innerText(), /Без запуска/)
  assert.ok(await badge.evaluate(el => el.scrollWidth <= el.clientWidth))
  await page.keyboard.press('Escape')
  console.log('PASS  contract failure, recovery, diagnostics and valid receipts at 320px')
}
