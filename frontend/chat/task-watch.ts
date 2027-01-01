import type { Workspace } from '../app/workspace.js'
import type { BackgroundTask } from '../types.js'
import { icon } from '../art.js'
import { h } from '../controls.js'
import { find, required } from '../dom.js'
import { tr } from '../i18n.js'
import { phaseTitles, validTaskStatus } from './mission.js'
import { taskReports } from './task-reports.js'
import { savedPhase, workingPartner } from './task-state.js'

// Thread reconciliation already restores focused summaries and report links.
// Keep the card, review and header controls anchored through both status
// updates and the subsequent message read. Never transfer focus to a new run.
export function holdTaskFocus(active = document.activeElement) {
  const card = active?.closest<HTMLElement>('#feed .task-card')
  const feed = find('#feed')
  if (!(active instanceof HTMLElement) || !feed || feed.closest('[inert]')) return
  if (!card?.dataset.run) {
    // An in-place warning can grow by several lines on a phone. Keep a
    // pinned draft at the end, but never move someone reading earlier text.
    if (feed.matches(':focus-within') || feed.scrollHeight - feed.scrollTop - feed.clientHeight > 1) return
    return () => {
      if (feed.isConnected && !feed.matches(':focus-within')) feed.scrollTop = feed.scrollHeight
    }
  }
  const top = active.getBoundingClientRect().top
  const run = card.dataset.run
  const action = active.dataset.act
  return () => {
    if (!feed.isConnected || feed.closest('[inert]') ||
        (document.activeElement !== active && document.activeElement !== document.body)) return
    const current = feed.querySelector<HTMLElement>('.task-card')
    if (current?.dataset.run !== run) return
    const selector = active.matches('.task-review') ? '.task-review'
      : action === 'taskStop' || action === 'taskResume' ? `[data-act="${action}"]` : ''
    if (!active.isConnected && active !== card && !selector) return
    const target = active.isConnected ? active : (selector && current.querySelector<HTMLElement>(selector)) || current
    if (target.matches('.task-review')) target.tabIndex = -1
    if (document.activeElement !== target) target.focus({ preventScroll: true })
    // Round equal and opposite half-pixel changes symmetrically. Native
    // scroll offsets otherwise drift each time an outage clears.
    const delta = target.getBoundingClientRect().top - top
    feed.scrollTop += Math.sign(delta) * Math.round(Math.abs(delta))
  }
}

function snapshot(app: Workspace) {
  if (app.page !== 'chat' || app.user?.role !== 'admin') return
  const task = app.state?.task
  if (!task || task.id !== app.chatId || task.status === 'completed' || !validTaskStatus(task)) return
  const card = find('#feed .task-card')
  if (card?.dataset.run !== task.runId || card.dataset.status !== task.status) return
  const reports = taskReports(task, app.messages)
  const latest = Math.max(0, ...reports.values())
  const report = latest ? find(`#feed .msg[data-task-report="${latest}"]`) : null
  return { task, card, report, latest }
}

function watchText(task: BackgroundTask, card: HTMLElement) {
  const read = (selector: string) => card.querySelector(selector)?.textContent?.trim()
  const offline = read('.task-offline')
  const status = offline || read('.task-status b') || ''
  const review = task.reviewState && task.reviewState !== 'requested' ? read('.task-review strong') : ''
  const reason = read('.task-budget-warning') || read('.danger') || read('.task-guidance')
  const phase = task.completed + 1
  const plan = phaseTitles(task)
  const partner = workingPartner(task)
  const staged = savedPhase(task)
  const name = (step: number) => plan?.[step - 1] || tr('Phase') + ' ' + step
  const pair = partner && !offline && !card.querySelector('.task-status b span')
  const progress = staged ? staged + ' · ' + tr('Report saved, waiting to publish')
    : name(phase) + (pair ? ' + ' + name(partner) : '')
  const detail = offline ? tr('Not confirmed') + ' · ' + name(phase) : reason || review || progress
  return { status, detail, warning: !!offline || task.status !== 'running' }
}

// Keep the watch row outside the scrollable transcript. It owns no polling
// or task commands. Recheck the live chat and receipt again on each jump.
export function watchTask(app: Workspace) {
  const view = required('#view')
  // Closing a permission prompt can restore the card just before the
  // foreground reply replaces it. Only recover focus lost to that removal.
  view.addEventListener('focusout', event => {
    const target = event.target
    if (!(target instanceof HTMLElement) || !target.matches('#feed .task-card')) return
    const intoPrompt = app.pending && event.relatedTarget instanceof Node && app.modal.contains(event.relatedTarget)
    if (event.relatedTarget && !intoPrompt) return
    const restore = holdTaskFocus(target)
    const recover = () => {
      if (!target.isConnected && !app.modal.open) restore?.()
    }
    // A message refresh can also replace the originating card while the
    // dialog is still open, before native focus restoration gets a turn.
    if (intoPrompt) app.modal.addEventListener('close', recover, { once: true })
    else queueMicrotask(recover)
  })
  const watch = document.createElement('div')
  watch.className = 'task-watch'
  watch.innerHTML = '<button type="button" data-watch="card"></button><button type="button" data-watch="report"></button>'
  const main = required<HTMLButtonElement>('[data-watch=card]', watch)
  const last = required<HTMLButtonElement>('[data-watch=report]', watch)
  function jump(toReport: boolean) {
    if (!watch.isConnected || watch.closest('[inert]') || watch.parentElement !== find('#compose')) return
    const current = snapshot(app)
    if (!current || watch.dataset.run !== current.task.runId) return
    if (toReport && last.dataset.phase !== String(current.latest)) return
    const target = toReport ? current.report : current.card
    if (!target || target.closest('[inert]')) return
    target.focus({ preventScroll: true })
    target.scrollIntoView({ block: 'start' })
  }
  main.onclick = () => jump(false)
  last.onclick = () => jump(true)

  function sync() {
    const compose = find('#compose'), feed = find('#feed')
    const current = compose && feed && snapshot(app)
    if (!current || !feed || !compose) {
      if (watch.matches(':focus-within') && app.page === 'chat' && app.user?.role === 'admin' &&
          app.chatId === app.state?.task?.id && app.state.task.status === 'completed') {
        const card = find('#feed .task-card')
        if (card && card.dataset.run === watch.dataset.run) card.focus({ preventScroll: true })
      }
      watch.remove()
      return
    }
    const { task, card, report, latest } = current
    const resume = card.querySelector<HTMLButtonElement>('[data-act=taskResume]')
    // A foreground request already prevents Resume. Match that boundary
    // without re-enabling a control disabled by a separate Resume request.
    if (resume && app.pending && !resume.disabled) {
      resume.disabled = true
      resume.dataset.foreground = ''
      resume.title = tr('Finish the current task first')
    } else if (resume && !app.pending && resume.dataset.foreground !== undefined) {
      resume.disabled = false
      delete resume.dataset.foreground
      resume.title = tr('Resume')
    }
    const pin = !feed.matches(':focus-within') && feed.scrollHeight - feed.scrollTop - feed.clientHeight < 2
    const { status, detail, warning } = watchText(task, card)
    const count = task.completed + ' / ' + task.phases
    watch.dataset.run = task.runId
    watch.classList.toggle('task-watch-paused', warning)
    const header = [tr('Back to task'), status, tr('Phases completed'), count, detail].join(' · ')
    if (header !== main.title) {
      main.title = main.ariaLabel = header
      main.innerHTML = `${icon(warning ? 'pause' : 'route', 17)}<span><strong>${h(status)}</strong><bdi>${h(detail)}</bdi></span>
        <span class="watch-count">${count}</span>`
    }
    if (!report && document.activeElement === last) main.focus({ preventScroll: true })
    last.hidden = !report
    const title = tr('Open latest report') + ' · ' + latest
    if (last.title !== title) {
      last.dataset.phase = String(latest)
      last.title = last.ariaLabel = title
      last.innerHTML = `${icon('arrow', 15)}<span>${h(tr('Open latest report'))}</span><b>${latest}</b>`
    }
    if (watch.parentElement === compose) return
    compose.prepend(watch)
    if (!pin) return
    feed.scrollTop = feed.scrollHeight
    // On a fresh load the application header can finish mounting after the
    // composer. Follow the bottom only if the reader has not moved away.
    const top = feed.scrollTop
    requestAnimationFrame(() => {
      if (feed.isConnected && watch.parentElement === compose && feed.scrollTop === top &&
          !feed.matches(':focus-within')) feed.scrollTop = feed.scrollHeight
    })
  }

  // Navigation mounts a fresh composer. An in-place poll only touches the
  // card. Ignore the row's own writes, typing and unrelated page updates.
  new MutationObserver(records => {
    if (records.some(({ target }) => target === view || (target instanceof Element &&
        (target.matches('#feed, #feed > .thread') || target.closest('#feed .task-card'))))) sync()
  }).observe(view, { childList: true, subtree: true })
}
