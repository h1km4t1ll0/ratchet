// An impression belongs to the actual suggestion. A badge, toast or
// conversation preview never enters this observer. Require one continuous
// interval in a focused, unobscured page and recheck at the deadline.
export function observeInbox(root: HTMLElement, expose: (id: string) => void) {
  const scroller = root.querySelector<HTMLElement>('.scroll')!
  const timers = new Map<HTMLElement, number>()
  const eligible = new Set<HTMLElement>()
  const unobstructed = () => root.isConnected && document.visibilityState === 'visible' &&
    document.hasFocus() && !root.closest('[inert]') && !document.body.matches('.open,.locked') &&
    !document.querySelector('dialog[open], :popover-open') && location.hash === '#/inbox'
  function visible(row: HTMLElement) {
    if (!row.isConnected || !unobstructed()) return false
    const box = row.getBoundingClientRect(), clip = scroller.getBoundingClientRect()
    const viewport = window.visualViewport
    const x = viewport?.offsetLeft || 0, y = viewport?.offsetTop || 0
    const left = Math.max(box.left, clip.left, x), top = Math.max(box.top, clip.top, y)
    const right = Math.min(box.right, clip.right, x + (viewport?.width ?? innerWidth))
    const bottom = Math.min(box.bottom, clip.bottom, y + (viewport?.height ?? innerHeight))
    if (bottom <= top || right <= left || 2 * (bottom - top) * (right - left) < box.width * box.height) return false
    return row.contains(document.elementFromPoint((left + right) / 2, (top + bottom) / 2))
  }
  function stop(row: HTMLElement) {
    clearTimeout(timers.get(row))
    timers.delete(row)
  }
  function cancel() {
    for (const row of timers.keys()) stop(row)
  }
  function check() {
    for (const row of eligible) {
      if (!visible(row)) { stop(row); continue }
      if (timers.has(row)) continue
      const start = performance.now()
      timers.set(row, window.setTimeout(() => {
        stop(row)
        if (!eligible.has(row) || !visible(row) || performance.now() - start < 4000) return
        observer.unobserve(row)
        eligible.delete(row)
        expose(row.dataset.exposure!)
      }, 4010))
    }
  }
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      const row = entry.target as HTMLElement
      if (entry.isIntersecting && entry.intersectionRatio >= .5) eligible.add(row)
      else { eligible.delete(row); stop(row) }
    }
    check()
  }, { threshold: .5 })
  for (const row of root.querySelectorAll('[data-exposure]')) observer.observe(row)
  const overlay = new MutationObserver(check)
  overlay.observe(document.body, { attributeFilter: ['class'] })
  for (const host of document.querySelectorAll('dialog, main, #view'))
    overlay.observe(host, { attributeFilter: ['open', 'inert'] })
  const controller = new AbortController()
  const options = { signal: controller.signal }
  window.addEventListener('blur', cancel, options)
  window.addEventListener('focus', check, options)
  document.addEventListener('visibilitychange', check, options)
  document.addEventListener('toggle', check, { ...options, capture: true })
  window.visualViewport?.addEventListener('resize', check, options)
  window.visualViewport?.addEventListener('scroll', check, options)
  return () => {
    controller.abort()
    observer.disconnect()
    overlay.disconnect()
    cancel()
    eligible.clear()
  }
}
