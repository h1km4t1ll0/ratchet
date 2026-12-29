import { required } from '../dom.js'
import { locationFor, copyLink } from '../inside.js'
import { tr } from '../i18n.js'
import { mountReasoning } from '../chat/reasoning.js'
import { icon } from '../art.js'
import { button } from '../controls.js'
import { feed as renderFeed } from '../chat/feed.js'
import { missionGoal, missionSessions, shortGoal } from '../chat/mission.js'
import { taskActive, taskLink, taskResultLoaded } from '../chat/tasks.js'
import { refreshEditLabels } from '../hex/schedule-edit.js'
import type { Workspace } from './workspace.js'
import * as ui from '../ui.js'
import { find as $ } from '../dom.js'
import { taskPanel } from './task-panel.js'

interface View {
  drafts: ReadonlyMap<string, string>
  isChecking: () => boolean
  bind: (form: HTMLFormElement | null) => void
  repaint: () => void
}

// Only an editable card in this thread can host the original form. Its
// comparison state, pending callbacks and verified source belong to the node.
function placeEditor(thread: Element, editor: HTMLFormElement) {
  const anchor = [...thread.querySelectorAll(':scope > .live-job')].find(row =>
    row.querySelector<HTMLButtonElement>('[data-act=editInThread]')?.dataset.id === editor.dataset.job)
  if (!anchor) editor.remove()
  else if (editor.previousElementSibling !== anchor) anchor.after(editor)
}

// A single report can occur in several phase rows and the footer. Preserve
// the reader's exact place while a poll inserts replies above the card.
function holdReportLink(feed: HTMLElement) {
  const active = feed.querySelector<HTMLButtonElement>('.task-card [data-act=taskReport]:focus')
  const card = active?.closest<HTMLElement>('.task-card')
  if (!active || !card?.dataset.run || feed.closest('[inert]')) return
  const run = card.dataset.run, report = active.dataset.id
  const row = active.closest('li')
  const position = row ? [...card.querySelectorAll('.task-outline li')].indexOf(row) : -1
  const top = active.getBoundingClientRect().top
  return () => {
    const current = feed.querySelector<HTMLElement>('.task-card')
    if (current?.dataset.run !== run || feed.closest('[inert]') ||
        (document.activeElement !== document.body && document.activeElement !== active)) return
    const group = position < 0 ? current.querySelector('.task-reports')
      : current.querySelectorAll('.task-outline[open] li')[position]
    if (!group) return
    const link = [...group.querySelectorAll<HTMLButtonElement>('[data-act=taskReport]')]
      .find(button => button.dataset.id === report)
    if (!link) return
    link.focus({ preventScroll: true })
    feed.scrollTop += link.getBoundingClientRect().top - top
  }
}

// A poll can insert earlier steps, replace a task card or change a tool's
// output. Match the request, never just the position or the visible title.
function disclosureKey(row: HTMLDetailsElement) {
  if (row.matches('.task-outline, .phase-usage'))
    return row.className + ':' + row.closest<HTMLElement>('.task-card')?.dataset.run
  if (row.dataset.trace) return 'trace:' + row.dataset.trace + ':' + row.querySelector('pre')?.textContent
  const plan = row.closest<HTMLElement>('[data-token]')?.dataset.token
  const label = row.querySelector('summary')?.textContent
  return JSON.stringify([row.className, plan, plan ? label : row.textContent])
}

function keepDisclosures(current: Element, next: Element, feed: HTMLElement) {
  const previous = new Map<string, HTMLDetailsElement[]>()
  for (const row of current.querySelectorAll('details')) {
    if (row.closest('#chatEdit')) continue
    const key = disclosureKey(row)
    if (!previous.has(key)) previous.set(key, [])
    previous.get(key)!.push(row)
  }
  let restore: (() => void) | undefined
  for (const row of next.querySelectorAll('details')) {
    const original = previous.get(disclosureKey(row))?.shift()
    if (!original) continue
    // Set before the DOM comparison. An open child alone should never
    // cause a parent to be replaced or reset a scrolled tool result.
    row.open = original.open
    const active = original.querySelector<HTMLElement>(':scope > summary:focus')
    if (!active || feed.closest('[inert]')) continue
    const top = active.getBoundingClientRect().top
    restore = () => {
      if (feed.closest('[inert]') || (document.activeElement !== active && document.activeElement !== document.body)) return
      const target = active.isConnected ? active : row.querySelector<HTMLElement>(':scope > summary')
      if (!target?.isConnected) return
      target.focus({ preventScroll: true })
      feed.scrollTop += target.getBoundingClientRect().top - top
    }
  }
  return restore
}

export function workspaceView(app: Workspace, { drafts, isChecking, bind, repaint }: View) {
  const { togglePanel, syncPanel, closeTaskPanel } = taskPanel(app)
  // Only announce a run observed in this tab under this login. Keep no chat content.
  let watched: { user: Workspace['user']; id: string; runId: string } | undefined
  let rendered: { user: Workspace['user']; id: string } | undefined

  function holdEditor() {
    const editor = $<HTMLFormElement>('#feed .thread > #chatEdit')
    if (!editor) return
    const chat = app.chatId
    editor.remove()
    return () => {
      const thread = $('#feed .thread')
      if (thread && app.page === 'chat' && app.chatId === chat && app.user.role === 'admin') {
        placeEditor(thread, editor)
        if (editor.isConnected) refreshEditLabels(editor)
      }
    }
  }

  function chrome() {
    const { state: s, user: me, page, chatId: id, pending } = app
    const top = $('.recent')?.scrollTop || 0
    const railTop = required('#rail').scrollTop
    const task = me.role === 'admin' ? s.task : null
    const goal = missionGoal(task)
    const sessions = task && !s.sessions.some(c => c.id === task.id)
      ? [{ id: task.id, title: goal ? shortGoal(goal) : task.prompt.slice(0, 64) }, ...s.sessions]
      : missionSessions(s.sessions, task)
    const unsent = [...drafts]
      .filter(([key]) => !sessions.some((c) => c.id === key))
      .map(([key, text]) => ({ id: key, title: `${tr('Draft')} · ` + text.trim().slice(0, 64) }))
    required('#rail').innerHTML = ui.rail({ ...s, sessions: [...unsent, ...sessions] }, page, id, me)
    required('.recent').scrollTop = top
    required('#rail').scrollTop = railTop
    required('#top').innerHTML = ui.top({ ...s, sessions }, page, id)
    if (page !== 'chat' || sessions.some((x) => x.id === id))
      $('#top .online')?.insertAdjacentHTML('beforebegin', copyLink(locationFor(page, id)))
    if (me.role !== 'admin') $('#top [data-act="operator"]')?.remove()
    if (task && taskActive(task)) watched = { user: me, id: task.id, runId: task.runId }
    else if (!task || watched?.user !== me || watched.id !== task.id || watched.runId !== task.runId)
      watched = undefined
    if (task && watched && !pending && (page !== 'chat' || task.id !== id))
      $('#top .online')?.insertAdjacentHTML('beforebegin', taskLink(task))
    if ((pending || (s.busy && !taskActive(s.task))) && page !== 'chat' && me.role !== 'viewer')
      required('#top').insertAdjacentHTML('beforeend', button('stop', 'stop', tr('Stop task')))
    syncPanel()
  }
  function thread(force = false) {
    const { state: s, user: me, chatId: id, pending, messages } = app
    const feed = $('#feed')
    if (!feed) return
    // Sending a new question forces a scroll to the end of the same chat.
    // Only an actual change of chat or user resets its disclosures.
    const current = rendered?.user === me && rendered.id === id ? feed.querySelector('.thread') : null
    rendered = { user: me, id }
    const restoreLink = current && !force ? holdReportLink(feed) : undefined
    const reviewing = restoreLink || feed.querySelector('[data-task-report]:focus-within, details:focus-within, .thought:focus-within')
    const pin = !reviewing && feed.scrollHeight - feed.scrollTop - feed.clientHeight < 140
    const previousY = feed.scrollTop
    const fragment = document.createElement('template')
    fragment.innerHTML = renderFeed(s, messages, pending, me.role === 'admin', id, isChecking(), me.tenant)
    const next = fragment.content.querySelector('.thread')
    const restoreSummary = current && next ? keepDisclosures(current, next, feed) : undefined
    if (current && next) {
      // A schedule editor is local to this thread, not a message. Keep the
      // original node (including focus, base and pending comparisons) only
      // while the same editable task is still present in the new feed.
      const editor = current.querySelector<HTMLFormElement>(':scope > #chatEdit')
      const from = Array.from(current.children).filter(row => row !== editor)
      const to = Array.from(next.children)
      for (let i = 0; i < Math.max(from.length, to.length); i++) {
        if (!to[i]) from[i].remove()
        else if (!from[i]) current.append(to[i])
        else if (from[i].getAttribute('data-thought') && from[i].getAttribute('data-thought') === to[i].getAttribute('data-thought')) continue
        else if (!from[i].isEqualNode(to[i])) from[i].replaceWith(to[i])
      }
      if (editor) placeEditor(current, editor)
    } else feed.replaceChildren(fragment.content)
    syncPanel()
    // A click can fail to load the chat. Only dismiss a result we rendered.
    const task = s.task
    if (watched && task && watched.user === me && watched.id === id && task.runId === watched.runId &&
        task.id === id && !feed.closest('[inert]') && feed.querySelector('.task-card') && taskResultLoaded(task, messages))
      watched = undefined
    mountReasoning(feed, id)
    bind($<HTMLFormElement>('#chatPlan'))
    repaint()
    restrict()
    feed.scrollTop = pin || force ? feed.scrollHeight : previousY
    if (!force) restoreSummary?.()
    restoreLink?.()
    const send = $<HTMLButtonElement>('.send')
    if (!send) return
    const running = pending || (s.busy && !taskActive(s.task))
    send.innerHTML = icon(running ? 'stop' : 'arrow', 21)
    send.type = running ? 'button' : 'submit'
    send.ariaLabel = running ? tr('Stop') : tr('Send')
    if (running) send.dataset.act = 'stop'
    else delete send.dataset.act
  }
  function restrict() {
    const { user: me } = app
    if (me.role === 'admin') return
    for (const x of document.querySelectorAll(
      '[data-act="chatSchedule"],[data-act="makeJob"],[data-act="picker"],[data-act="rename"],[data-act="deleteChat"],[data-act="feedback"],[data-id="settings"],[data-id="memory"],[data-id="tool"],[data-act="operator"]',
    ))
      x.remove()
    if (me.role === 'viewer') {
      $<HTMLFormElement>('#compose')?.remove()
      document.querySelectorAll('[data-act="commands"]').forEach((x) => x.remove())
      document.querySelectorAll('[data-act="run"],[data-act="new"]').forEach((x) => x.remove())
    }
  }
  return { thread, chrome, restrict, holdEditor, togglePanel, syncPanel, closeTaskPanel }
}

export function enterPage() {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return
  $('#view .scroll')?.animate(
    [
      { opacity: 0.3, transform: 'translateY(6px)' },
      { opacity: 1, transform: 'none' },
    ],
    { duration: 180, easing: 'ease-out' },
  )
}
