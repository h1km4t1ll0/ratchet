import assert from 'node:assert/strict'

// Reuse the open Radar, its account-bound route and the saved mobile digest.
// Interactions below use real buttons, including an untrusted click and an
// injected lookalike which must have no authority over the selected topic.
export async function checkRadarPause({ panel, button, fits, calls, expected, auto, daily, held, paused, noticed, reply }) {
  const confirm = panel.locator('.radar-confirm')
  const hold = panel.locator('.radar-hold')
  const review = button('reviewPause')
  const local = button('resumeLocal')
  const online = button('resumeInterest')
  const sibling = { ...noticed, status: 'watching', web: false, scout: false, nextRun: 0, intentPaused: true }
  const profile = (n, item, other = sibling) => auto(n, [item, other])
  const active = { ...daily, intentPaused: false }
  const offline = { ...paused, intentPaused: false }
  const start = calls.length
  const read = async data => {
    reply(data)
    await button('refresh').click()
    await review.waitFor()
    assert.deepEqual(calls.at(-1), { op: 'radar', expected: expected.expected, action: 'read' })
    assert.equal(await panel.locator('[data-radar=resumeInterest],[data-radar=resumeLocal],[data-radar=resumeScout]').count(), 0)
  }
  const verifyEvidence = async item => {
    assert.equal(await hold.locator('blockquote').textContent(), item.intentSource)
    assert.equal(await hold.locator('.radar-source').getAttribute('href'), '#/chats/' + item.intentChat)
    assert.ok(await hold.locator('time').innerText())
    assert.equal(await panel.locator('[data-probe],blockquote button').count(), 0)
  }
  const decide = async (before, after, action, accepted) => {
    const count = calls.length
    reply(after)
    await button(action).click()
    if (accepted) await button(accepted).waitFor()
    else {
      await panel.locator('[role=alert]').waitFor()
      assert.equal(await panel.locator('.radar-map,.radar-confirm,blockquote').count(), 0)
    }
    assert.deepEqual(calls.slice(count), [{ ...expected, action, revision: before.revision }])
  }

  const original = profile(281, held)
  await read(original)
  assert.ok((await panel.innerText()).includes('Purchase postponed'))
  await verifyEvidence(held)
  await fits()
  await review.click()
  assert.equal(await confirm.locator('h3 bdi').textContent(), held.topic)
  assert.equal(await confirm.locator('.radar-query').textContent(), held.query)
  await verifyEvidence(held)
  assert.equal(await online.locator('strong').innerText(), 'Resume web searches')
  assert.equal(await local.locator('strong').innerText(), 'Resume locally')
  assert.equal(await confirm.getByRole('button', { name: 'Resume locally', exact: true }).count(), 1)
  assert.match(await local.locator('small').innerText(), /Web searches stay off/)
  assert.match(await online.locator('small').innerText(), /original query/)
  assert.equal(await button('cancel').innerText(), 'Keep paused')
  assert.ok(await button('cancel').evaluate(node => node === document.activeElement))
  await fits()
  await online.evaluate(node => node.click())
  await local.evaluate(node => {
    const copy = node.cloneNode(true)
    copy.dataset.copy = 'true'
    node.after(copy)
  })
  const copy = confirm.locator('[data-copy]')
  await copy.click()
  assert.ok(await confirm.isVisible())
  await button('cancel').click()
  assert.ok(await review.evaluate(node => node === document.activeElement))
  assert.equal(await confirm.count(), 0)
  assert.deepEqual(calls.slice(start).map(c => c.action), ['read'])
  await review.click()
  await decide(original, profile(282, held), 'resumeInterest')

  // Re-read after each rejection. An unchanged revision, an edited query,
  // an expanded permission or changing another topic all invalidate a receipt.
  const newer = { ...held, intentReason: 'budget', intentChat: 'budget', intentAt: held.intentAt + 1,
    intentSource: 'My budget for Camry changed to 2 million.' }
  const invalid = [
    profile(283, offline),
    profile(286, { ...offline, query: 'A new query' }),
    profile(288, active),
    profile(290, offline, { ...sibling, intentPaused: false }),
    profile(302, { ...offline, source: 'Replaced original evidence' }),
    profile(304, offline, { ...sibling, intentReason: 'changed', intentChat: 'later', intentSource: 'My goal for Fish changed.' }),
  ]
  for (const [i, receipt] of invalid.entries()) {
    const before = profile(283 + i * 2, newer)
    await read(before)
    await review.click()
    assert.ok((await confirm.innerText()).includes('Budget changed'))
    assert.ok(!(await confirm.innerText()).includes(held.intentSource))
    await verifyEvidence(newer)
    assert.equal(await confirm.locator('.radar-query').textContent(), held.query)
    await decide(before, receipt, 'resumeLocal')
  }

  const webGrant = profile(291, { ...newer, topic: newer.query })
  await read(webGrant)
  await review.click()
  assert.equal(await confirm.locator('h3 bdi').count(), 0)
  assert.equal(await confirm.locator('.radar-query').innerText(), newer.query)
  await decide(webGrant, profile(292, { ...active, topic: newer.query }), 'resumeInterest', 'web')
  assert.equal(await hold.count(), 0)
  assert.equal(await button('web').innerText(), 'Stop web searches')
  assert.equal(await panel.locator('.radar-result').count(), 3)

  // Choosing local on a web-enabled topic must also turn off its old web grant.
  const granted = profile(293, newer)
  await read(granted)
  await review.click()
  await decide(granted, profile(294, offline), 'resumeLocal', 'resumeScout')
  assert.equal(await button('web').count(), 0)

  // A grant without server capability, or capability without a grant,
  // must never offer a web resume. Missing evidence cannot undo the hold.
  await read({ ...profile(295, held), webAvailable: false })
  await review.click()
  assert.equal(await online.count(), 0)
  await button('cancel').click()
  const missing = profile(296, { ...paused, intentPaused: true })
  reply(missing)
  await button('refresh').click()
  await hold.getByText('Source no longer available').waitFor()
  assert.equal(await panel.locator('.radar-hold .radar-source,[data-radar=web],[data-radar=resumeScout]').count(), 0)
  await review.click()
  assert.equal(await online.count(), 0)
  assert.equal(await confirm.locator('a,blockquote').count(), 0)
  await decide(missing, profile(297, offline), 'resumeLocal', 'resumeScout')
  assert.equal(await panel.locator('.radar-hold,[data-radar=web]').count(), 0)
  assert.equal(await panel.locator('[data-item="' + sibling.id + '"] small').innerText(), 'Paused')
  assert.equal(await panel.locator('.radar-result').count(), 3, 'Local resume retains saved results')
}
