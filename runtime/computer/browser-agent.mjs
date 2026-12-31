// Broker input is a bounded command and the last snapshot ID. Only the local
// terminal can request a checkpoint on an explicitly enabled origin.
// Keep node identity inside Chromium. Text or selectors supplied by the page
// cannot create a reference, and replacing a node never retargets an action.
const stale = 'Stale browser snapshot or element. Use inspect before deciding what to do next.'
const unavailable = 'Action unavailable. Inspect again and check the allowed site, action and element.'

function capture({ previous, target, verb, argument, serial }) {
  const clean = (text, limit) => (text || '').replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ').trim().slice(0, limit).toWellFormed()
  const hidden = '[hidden],[inert],[aria-hidden=true],script,style,noscript,template,iframe,object,embed'
  const fields = 'input,textarea,select,[contenteditable],[role=textbox],[role=searchbox]'
  const protectedField = 'input[type=password],input[type=file],input[type=hidden],' +
    '[autocomplete*=password i],[autocomplete*=one-time-code i],[autocomplete*=cc- i]'
  const controls = 'a[href],button,input,textarea,select,summary,[role=button],[role=link],' +
    '[role=checkbox],[role=radio],[role=switch],[role=tab],[role=menuitem]'
  const visible = el => !el.closest(hidden) && el.checkVisibility({
    checkOpacity: true, checkVisibilityCSS: true,
  }) && el.getClientRects().length > 0
  const onScreen = el => {
    const box = el.getBoundingClientRect()
    return box.bottom > 0 && box.top < innerHeight && box.right > 0 && box.left < innerWidth
  }
  // Body.innerText also exposes textarea defaults and contenteditable text.
  function excerpt(root, limit, viewport = false) {
    if (!root || root.matches(fields)) return ''
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    let text = ''
    for (let count = 0; count < 6000 && text.length < limit; count++) {
      const node = walker.nextNode()
      if (!node) break
      const el = node.parentElement
      const part = clean(node.data, limit)
      if (!part || !el || el.closest(fields) || !visible(el) || (viewport && !onScreen(el))) continue
      text += part + ' '
    }
    return clean(text, limit)
  }
  function describe(el) {
    if (!el?.isConnected || !visible(el) || !onScreen(el) || el.closest(protectedField)) return null
    const tag = el.tagName
    const type = el.type || ''
    const text = tag === 'TEXTAREA' || (tag === 'INPUT' &&
      ['text', 'search', 'email', 'tel', 'url', 'number'].includes(type))
    const toggle = tag === 'INPUT' && ['checkbox', 'radio'].includes(type)
    const select = tag === 'SELECT' && !el.multiple
    const implicit = text ? 'textbox' : toggle ? type : tag === 'SELECT' ? 'combobox' :
      tag === 'A' ? 'link' : 'button'
    const role = clean(el.getAttribute('role') || implicit, 30)
    const labelled = (el.getAttribute('aria-labelledby') || '').split(/\s+/).slice(0, 4)
      .map(id => id ? excerpt(document.getElementById(id), 90) : '').join(' ').trim()
    const name = clean(labelled || el.getAttribute('aria-label') || excerpt(el.labels?.[0], 90) ||
      excerpt(el, 90) || el.placeholder || el.title || type || role, 90)
    const disabled = !!el.closest(':disabled,[aria-disabled=true]')
    const readOnly = !!el.readOnly || el.getAttribute('aria-readonly') === 'true'
    const state = []
    const actions = []
    if (disabled) state.push('disabled')
    else {
      actions.push('click')
      if (text && !readOnly) actions.push('fill')
      if (toggle) actions.push('check')
      if (toggle && type === 'checkbox') actions.push('uncheck')
      if (select) actions.push('select')
    }
    if (readOnly) state.push('readonly')
    if (toggle) state.push(el.indeterminate ? 'mixed' : el.checked ? 'checked' : 'unchecked')
    for (const key of ['checked', 'expanded', 'pressed', 'selected']) {
      const value = el.getAttribute('aria-' + key)
      if (['true', 'false', 'mixed'].includes(value)) state.push(key + '=' + value)
    }
    const options = []
    if (select) {
      const selected = el.selectedOptions[0]
      if (selected && !selected.closest('[hidden]')) state.push('selected ' + JSON.stringify(clean(selected.label, 64)))
      for (let i = 0; i < el.options.length && i < 200 && options.length < 12; i++) {
        const option = el.options[i]
        if (option.closest(':disabled,[hidden]') || option.label.length > 64) continue
        options.push({ label: clean(option.label, 64), index: i, value: option.value })
      }
    }
    // Never return field values, destination URLs or option values to the broker.
    const identity = JSON.stringify([tag, type, role, name, el.name, el.href, el.formAction, el.form?.action])
    const signature = JSON.stringify([identity, state, actions, options, el.selectedIndex, el.value])
    const item = { tag, role, name, state, actions, labels: options.map(o => o.label), focused: el === document.activeElement }
    return { el, identity, signature, item, options }
  }

  const same = previous && previous.doc === document && previous.url === location.href
  if (verb) {
    if (!same) return { error: 'stale' }
    if (verb === 'press') {
      const focus = document.activeElement
      if (focus !== previous.focus) return { error: 'stale' }
      if (!focus || focus.closest(protectedField) || focus.matches('iframe,frame,embed,object,[contenteditable]'))
        return { error: 'blocked' }
      if (focus === document.body) return { element: focus }
    }
    if (verb === 'scroll') return { element: document.body }
    const prior = previous.entries[target]
    if (!prior) return { error: 'stale' }
    const now = describe(prior.el)
    if (!now || prior.signature !== now.signature) return { error: 'stale' }
    if (!now.item.actions.length || (verb !== 'press' && !now.item.actions.includes(verb))) return { error: 'blocked' }
    if (verb === 'select') {
      const choices = now.options.filter(o => o.label === argument)
      if (choices.length !== 1) return { error: 'blocked' }
      const option = now.el.options[choices[0].index]
      for (const other of now.el.options) {
        if (other !== option && clean(other.label, 64) === argument) return { error: 'blocked' }
      }
      return { element: now.el, option }
    }
    return { element: now.el }
  }

  const entries = []
  const candidates = document.querySelectorAll(controls)
  // Weak keys preserve a ref across scrolling without retaining detached nodes.
  const refs = same ? previous.refs : new WeakMap()
  for (let i = 0; i < candidates.length && i < 2000; i++) {
    const el = candidates[i]
    if (!onScreen(el)) continue
    const row = describe(el)
    if (!row) continue
    const old = refs.get(el)
    row.item.id = old?.identity === row.identity ? old.id : ++serial
    refs.set(el, { identity: row.identity, id: row.item.id })
    entries.push(row)
    if (entries.length >= 100) break
  }
  const info = {
    title: clean(document.title, 100), text: excerpt(document.body, 1800, true),
    top: Math.round(scrollY), bottom: Math.max(0, document.documentElement.scrollHeight - innerHeight),
    rows: entries.map(row => row.item), serial,
  }
  return { doc: document, url: location.href, focus: document.activeElement, entries, refs, info }
}

function rowText(id, row) {
  const parts = [id, row.tag, '@e' + id, row.role, JSON.stringify(row.name), ...row.state]
  if (row.focused) parts.push('focused')
  if (row.actions.length) parts.push('[' + row.actions.join(', ') + ']')
  if (row.labels.length) parts.push('options ' + row.labels.map(label => JSON.stringify(label)).join(', '))
  return parts.join(' ')
}

const checkpointError = 'Browser checkpoint unavailable. Inspect the paired page and try again.'

function validTarget(url, origin, allowed) {
  if (typeof url !== 'string' || url.length > 1024 || !origin.startsWith('https://') ||
    !url.startsWith(origin + '/') || !allowed(url)) return false
  const path = url.slice(origin.length + 1)
  if (!path) return true
  const parts = path.split('/')
  if (parts.at(-1) === '') parts.pop()
  return parts.every(part => /^[A-Za-z0-9._~-]+$/.test(part) && part !== '.' && part !== '..')
}

const validTop = top => Number.isInteger(top) && top >= 0 && top <= 10_000_000

// Existing tool callers receive plain text and cannot enable the local protocol.
export function browserAgent(page, allowed) {
  const send = browserProtocol(page, allowed)
  return async (request, permitted) => (await send(request, permitted)).text
}

export function browserProtocol(page, allowed, checkpointOrigin = '') {
  let current
  let inspection = 0
  let sequence = 0
  let serial = 0
  let generation = 0
  let epoch = 0
  page.on('framenavigated', frame => {
    if (frame === page.mainFrame()) generation++
  })
  const live = () => current?.generation === generation
  async function inspect(guard, position) {
    guard()
    const prior = current
    const previous = live() ? prior.view : null
    // Retire the old snapshot before reading. A failed read can leave even
    // the in-page reference map partially updated, so never reuse it on error.
    current = undefined
    const version = generation
    const reading = ++inspection
    const superseded = () => reading !== inspection || version !== generation
    let view
    try {
      view = await page.evaluateHandle(capture, { previous, serial })
      guard()
      if (superseded()) return stale
      const info = await view.evaluate(v => v.info)
      guard()
      if (superseded()) return stale
      serial = info.serial
      if (position && (page.url() !== position.url || info.top !== position.top)) return checkpointError
      const snapshot = 's' + ++sequence
      const lines = [`Snapshot ${snapshot} · scroll ${info.top}/${info.bottom}`,
        'Page ' + JSON.stringify(info.title), 'Visible text ' + JSON.stringify(info.text)]
      const ids = []
      let focused
      let remaining = 4300
      for (const row of info.rows) {
        const id = row.id
        if (!Number.isSafeInteger(id) || id < 1 || ids.includes(id)) return unavailable
        const line = rowText(id, row)
        remaining -= line.length + 1
        if (remaining < 0) {
          lines.push('More controls omitted. Scroll to inspect another area.')
          break
        }
        lines.push(line)
        if (row.focused) focused = ids.length
        ids.push(id)
      }
      current = { view, generation, snapshot, ids, focused }
      return lines.join('\n')
    } finally {
      if (view && current?.view !== view) await view.dispose().catch(() => {})
      await prior?.view.dispose().catch(() => {})
    }
  }

  async function checkpoint(request, guard) {
    const failure = { text: checkpointError }
    const size = Object.keys(request).length
    if (!checkpointOrigin) return failure
    if (request.checkpoint === 'capture' && size === 1) {
      const version = generation
      const url = page.url()
      if (!validTarget(url, checkpointOrigin, allowed)) return failure
      guard()
      const offset = await page.evaluate(() => window.scrollY)
      guard()
      const top = typeof offset === 'number' ? Math.round(offset) : NaN
      if (!validTop(top) || version !== generation || page.url() !== url) return failure
      return { url, top }
    }
    const { url, top } = request
    if (request.checkpoint !== 'restore' || size !== 3 ||
      !validTarget(url, checkpointOrigin, allowed) || !validTop(top)) return failure
    // Do not reuse a pre-restore snapshot, even if navigation fails.
    guard()
    generation++
    const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 12000 })
    guard()
    if (!response?.ok() || response.request().redirectedFrom() ||
      response.url() !== url || page.url() !== url) return failure
    const version = generation
    guard()
    await page.evaluate(top => window.scrollTo({ top, behavior: 'instant' }), top)
    guard()
    if (version !== generation || page.url() !== url) return failure
    const text = await inspect(guard, { url, top })
    guard()
    if (!text.startsWith('Snapshot ') || version !== generation || page.url() !== url) return failure
    return { text }
  }

  async function act({ input, snapshot }, guard, remaining) {
    function budget(limit = 5000) {
      guard()
      if (!remaining) return limit
      const time = Math.floor(remaining())
      // Playwright treats zero as "no timeout".
      if (!Number.isSafeInteger(time) || time < 1) throw Error()
      return Math.min(limit, time)
    }
    if (typeof input !== 'string' || Buffer.byteLength(input) > 2048 || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(input))
      return unavailable
    if (input === 'inspect' || input === 'observe') return inspect(guard)
    if (!live() || !snapshot || snapshot !== current.snapshot) return stale
    // An action may have taken effect even when Playwright rejects it.
    // Consume this ID before any await, preserving node identity for inspect.
    const source = current
    source.snapshot = ''
    const unchanged = () => live() && current === source
    const [, verb, ref, argument] = input.match(/^(open|click|fill|check|uncheck|select|press|scroll) (\S+)(?: (.+))?$/u) || []
    if (!verb || Boolean(argument) !== ['fill', 'select'].includes(verb)) return unavailable
    if (verb === 'open') {
      if (!allowed(ref)) return unavailable
      guard()
      await page.goto(ref, { waitUntil: 'domcontentloaded', timeout: budget(12000) })
      return inspect(guard)
    }
    let target
    if (verb === 'press') {
      if (!['Enter', 'Tab', 'Escape'].includes(ref)) return unavailable
      target = current.focused
    } else if (verb === 'scroll') {
      if (!['up', 'down'].includes(ref)) return unavailable
    } else {
      const id = ref.match(/^(?:@e)?([1-9]\d*)$/)?.[1]
      target = current.ids.indexOf(Number(id))
      if (target < 0) return stale
    }
    guard()
    const checked = await page.evaluateHandle(capture, { previous: current.view, target, verb, argument })
    let element
    let option
    try {
      guard()
      const error = await checked.evaluate(v => v.error)
      guard()
      if (error || !unchanged()) return error === 'blocked' ? unavailable : stale
      element = (await checked.getProperty('element')).asElement()
      guard()
      if (!element || !unchanged()) return stale
      // Wait for actionability without committing the operation. In
      // particular an overlay may disappear long after local takeover.
      if (remaining && verb !== 'scroll') {
        if (['click', 'check', 'uncheck'].includes(verb)) await element[verb]({ trial: true, timeout: budget() })
        else await element.waitForElementState(verb === 'fill' ? 'editable' : 'visible', { timeout: budget() })
        guard()
        if (!unchanged()) return stale
        // A newly enabled or relabeled control is no longer the action
        // the administrator approved, even without a navigation event.
        const fresh = await page.evaluateHandle(capture, { previous: current.view, target, verb, argument })
        try {
          guard()
          if (await fresh.evaluate(v => v.error)) return stale
        } finally {
          await fresh.dispose().catch(() => {})
        }
        guard()
        if (!unchanged()) return stale
      }
      if (verb === 'click') await element.click({ timeout: budget() })
      if (verb === 'fill') await element.fill(argument, { timeout: budget() })
      if (verb === 'check') await element.check({ timeout: budget() })
      if (verb === 'uncheck') await element.uncheck({ timeout: budget() })
      if (verb === 'select') {
        option = (await checked.getProperty('option')).asElement()
        guard()
        if (!option || !unchanged()) return stale
        await element.selectOption(option, { timeout: budget() })
      }
      if (verb === 'press') await element.press(ref, { timeout: budget() })
      if (verb === 'scroll') await page.evaluate(top => window.scrollBy({ top, behavior: 'instant' }), ref === 'down' ? 600 : -600)
      guard()
    } finally {
      await option?.dispose().catch(() => {})
      await element?.dispose().catch(() => {})
      await checked.dispose().catch(() => {})
    }
    return inspect(guard)
  }
  // The trusted host supplies a synchronous check bound to this request.
  // Never read authority from page content or fields of the broker payload.
  return async (request, permitted = () => true, remaining) => {
    const started = epoch
    let discarded
    function guard() {
      try {
        if (started === epoch && permitted() === true) return
      } catch {}
      // Invalidate immediately, before any asynchronous cleanup. A delayed
      // request from an older grant must not discard a newer local view.
      if (started === epoch) {
        epoch++
        discarded = current
        current = undefined
      }
      throw Error('Browser control revoked')
    }
    const local = request && Object.hasOwn(request, 'checkpoint')
    let result
    try {
      guard()
      result = local ? await checkpoint(request, guard) : { text: await act(request, guard, remaining) }
    } catch {
      result = { text: local ? checkpointError : live() ? unavailable : stale }
    }
    // Cover late successes and exceptions alike, including expiry during
    // handle cleanup.
    try {
      guard()
      return result
    } catch {
      await discarded?.view.dispose().catch(() => {})
      return { text: '@handoff' }
    }
  }
}
