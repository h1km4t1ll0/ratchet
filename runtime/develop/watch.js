'use strict'

// The fragment stays out of HTTP request URLs. The viewer has no write requests.
const key = location.hash.slice(1)
const byId = id => document.getElementById(id)
const text = (element, value) => {
  if (element.textContent !== value) element.textContent = value
}
const set = (id, value) => text(byId(id), value)
const validCount = n => Number.isSafeInteger(n) && n >= 0
const validDraft = id => typeof id === 'string' && /^draft-[A-Za-z0-9_-]{1,64}$/.test(id)
const short = sha => typeof sha === 'string' ? sha.slice(0, 12) : ''
const stages = new Map([
  ['starting', 'Preparing checkout'],
  ['mission', 'Research in progress'],
  ['applying', 'Applying proposed edits'],
  ['verifying', 'Checking the patch'],
  ['ready', 'Ready for review'],
  ['stopped', 'Mission stopped'],
])
const checks = new Map([
  ['setup', 'Rattle inputs'],
  ['interface', 'Interface export'],
  ['proof', 'Rattle proofs and verdict'],
  ['tests', 'Offline engine tests'],
])
const retryNote = byId('retry').querySelector('p')
const verificationNote = retryNote.textContent
const phases = ['Plan the change', 'Locate the edit', 'Check edge cases', 'Propose the patch']
const roles = ['Planner', 'Source researcher', 'Boundary researcher', 'Implementer', 'Reviewer']
const limits = [4, 4, 4, 2, 2]
// A hash link here would replace the viewer credential. Keep navigation local.
const nav = document.querySelector('nav')
const sections = Array.from(nav.children, button => [button, byId(button.getAttribute('aria-controls'))])
function highlight() {
  if (nav.hidden) return
  const top = nav.parentElement.getBoundingClientRect().bottom + 36
  const bottom = scrollY + innerHeight >= document.documentElement.scrollHeight - 1
  const current = sections.findLast(([, target]) =>
    !target.hidden && (target.getBoundingClientRect().top <= top || bottom)) || sections[0]
  for (const [button] of sections) {
    if (button === current[0]) button.setAttribute('aria-current', 'location')
    else button.removeAttribute('aria-current')
  }
}
addEventListener('scroll', highlight, { passive: true })
addEventListener('resize', highlight)
for (const button of [...nav.children, byId('openPatch')]) {
  button.onclick = () => {
    const section = byId(button.getAttribute('aria-controls'))
    section.focus({ preventScroll: true })
    section.scrollIntoView({ block: 'start' })
  }
}
const wrap = byId('wrap')
wrap.onclick = () => wrap.setAttribute('aria-pressed', String(wrap.getAttribute('aria-pressed') !== 'true'))
const rows = phases.map((_, index) => {
  const row = document.createElement('li')
  const node = document.createElement('span')
  node.className = 'node'
  node.setAttribute('aria-hidden', 'true')
  const title = document.createElement('bdi')
  const status = document.createElement('small')
  const action = document.createElement('div')
  action.className = 'phase-actions'
  const report = document.createElement('button')
  report.hidden = true
  report.textContent = 'Report'
  report.setAttribute('aria-label', 'Read ' + roles[index] + ' report')
  report.onclick = () => {
    const details = byId('chatMessages').children[index]?.querySelector('details')
    if (!details) return
    details.open = true
    details.querySelector('summary').focus({ preventScroll: true })
    details.scrollIntoView({ block: 'start' })
  }
  action.append(status, report)
  const content = document.createElement('div')
  const line = document.createElement('div')
  line.className = 'worker-line'
  const [worker, calls, inputs] = ['worker', 'worker-calls', 'inputs'].map(name => {
    const item = document.createElement('span')
    item.className = name
    line.append(item)
    return item
  })
  const tokens = document.createElement('small')
  tokens.className = 'phase-tokens'
  content.append(title, line, tokens)
  row.append(node, content, action)
  byId('plan').append(row)
  return { row, node, title, status, line, worker, calls, inputs, tokens, report }
})
const stamp = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'medium' })

function elapsed(start, end) {
  const seconds = Math.max(0, Math.floor((end - start) / 1000))
  const minutes = Math.floor(seconds / 60)
  return minutes >= 60 ? Math.floor(minutes / 60) + 'h ' + minutes % 60 + 'm' : minutes + 'm ' + seconds % 60 + 's'
}

// A total alone cannot identify who made a call. Ignore partial or inconsistent snapshots.
function workerUsage({ workerCalls, callsUsed }) {
  if (!Array.isArray(workerCalls) || workerCalls.length !== limits.length ||
      !workerCalls.every((n, i) => validCount(n) && n <= limits[i]) ||
      workerCalls.reduce((sum, n) => sum + n, 0) !== callsUsed) return
  return workerCalls.map((n, i) => n + ' / ' + limits[i] + ' calls')
}

function validUsage({ callsUsed, meteredCalls, reportedTokens }) {
  return validCount(callsUsed) && callsUsed <= 16 && validCount(meteredCalls) && meteredCalls <= callsUsed &&
    validCount(reportedTokens) && reportedTokens <= meteredCalls * (2 ** 32 - 1)
}

function phaseTokens(task) {
  const { phaseUsage, workerCalls } = task
  if (!Array.isArray(phaseUsage) || phaseUsage.length !== phases.length || !validUsage(task)) return
  const expected = [...workerCalls.slice(0, 3), workerCalls[3] + workerCalls[4]]
  const fields = ['callsUsed', 'meteredCalls', 'reportedTokens']
  if (!phaseUsage.every((row, i) => row && Object.keys(row).length === fields.length && validUsage(row) &&
      row.callsUsed === expected[i])) return
  if (!fields.every(key => phaseUsage.reduce((sum, row) => sum + row[key], 0) === task[key])) return
  return phaseUsage.map(({ callsUsed, meteredCalls, reportedTokens }, index) => {
    if (!callsUsed) return ''
    const label = index === 3 ? 'Implementation + review · ' : ''
    if (!meteredCalls) return label + 'Tokens unreported'
    const coverage = meteredCalls < callsUsed ? ' · ' + meteredCalls + ' of ' + callsUsed + ' calls metered' : ''
    return label + reportedTokens.toLocaleString('en') + (reportedTokens === 1 ? ' token' : ' tokens') + coverage
  })
}

function reportInputs(graph) {
  if (!Array.isArray(graph) || graph.length !== phases.length) return
  for (const [phase, row] of graph.entries()) {
    if (!Array.isArray(row) || row.length > phase || (phase > 0 && !row.length) ||
        !row.every((n, i) => Number.isInteger(n) && n > (i ? row[i - 1] : 0) && n <= phase)) return
  }
  if (graph.at(-1).length === phases.length - 1) return graph
}

function showPlan(task, live, stopped) {
  const done = task.completed || 0
  const usage = workerUsage(task)
  const totals = usage && phaseTokens(task)
  const dependencies = usage && reportInputs(task.dependencies)
  const review = task.reviewState
  set('progress', done + ' of 4 saved')
  rows.forEach(({ row, node, title, status, line, worker, calls, inputs, tokens }, index) => {
    const number = index + 1
    const saved = number <= done
    const staged = number === task.staged
    const partner = number === task.partner
    const reviewing = usage && number === 4 && (review === 'checking' || review === 'approved')
    const working = live && (partner || number === done + 1) && !saved && !staged && !reviewing
    const state = saved ? 'saved' : staged ? 'staged' : working ? 'active' : 'pending'
    const label = saved ? 'Saved' : staged ? 'Awaiting publication'
      : working ? partner ? 'In parallel' : 'Working'
      : stopped ? 'Unfinished' : live && reviewing ? review === 'approved' ? 'Approved' : 'In review'
      : live ? 'Queued' : 'Pending'
    if (row.dataset.state !== state) row.dataset.state = state
    // Keep report numbers visible beside the dependency references.
    text(node, saved && !dependencies ? '✓' : String(number))
    text(title, task.outline?.[index] || phases[index])
    text(status, label)
    line.hidden = !usage
    text(worker, usage ? roles[index] : '')
    text(calls, usage?.[index] || '')
    tokens.hidden = !totals?.[index]
    text(tokens, totals?.[index] || '')
    const links = dependencies?.[index]
    inputs.hidden = !links?.length
    text(inputs, links?.length ? (links.length === 1 ? 'Uses report ' : 'Uses reports ') + links.join(', ') : '')
  })
  set('reviewTitle', usage ? roles[4] : 'Model review')
  byId('reviewCalls').hidden = !usage
  set('reviewCalls', usage?.[4] || '')
  const corrected = task.repairs > 0
  const result = review === 'approved' ? corrected ? 'Approved after correction' : 'Approved'
    : review === 'rejected' ? 'Rejected'
    : stopped ? 'Incomplete'
    : !live ? 'Pending'
    : review === 'checking' ? corrected ? 'Checking correction' : 'Checking proposal'
    : review === 'repairing' ? 'Correction requested' : 'Pending'
  set('review', result)
  byId('review').toggleAttribute('data-approved', review === 'approved')
}

function showBudget(task, recheckOf) {
  const calls = task.callsUsed
  const limit = task.callLimit || 16
  const metered = task.meteredCalls
  const known = validCount(calls)
  const measured = validUsage(task) && metered > 0
  set('callsTitle', recheckOf ? 'Saved Codex calls' : 'Codex calls')
  set('calls', (known ? calls : '—') + ' / ' + limit)
  const meter = document.querySelector('meter')
  meter.max = limit
  meter.value = known ? calls : 0
  set('tokens', measured ? task.reportedTokens.toLocaleString('en') : '—')
  set('coverage', measured ? metered + ' of ' + calls + ' calls metered'
    : recheckOf ? 'No saved usage reported' : 'No usage reported yet')
}

function retryCommand({ stage, mode, checkStage, retryDraft, recheckOf, branch }) {
  if (!validDraft(retryDraft) || (recheckOf ? retryDraft !== recheckOf : branch !== 'hex/' + retryDraft))
    return ''
  const interrupted = stage === 'stopped' && (checkStage === 'prepare' || checks.has(checkStage))
  const partial = stage === 'ready' && mode === 'interface' && (checkStage == null || checkStage === 'interface')
  return interrupted || partial ? './ratchet develop --recheck ' + retryDraft : ''
}

const proofActivity = new Map([
  ['gate', '1 / 3 · Checking gate contracts'],
  ['theorem', '2 / 3 · Proving the engine'],
  ['verdict', '3 / 3 · Checking the executable'],
])

function showProof({ stage, mode, checkStage, proofStep }, live) {
  const ready = stage === 'ready'
  const full = mode === 'full'
  const verifying = live && stage === 'verifying'
  const message = stage === 'stopped' ? 'Stopped without a verified draft.'
    : verifying && full && checkStage === 'proof' && proofActivity.has(proofStep) ? proofActivity.get(proofStep)
    : verifying && checks.has(checkStage) ? checks.get(checkStage) + ' in progress.'
    : !full ? (ready ? 'Interfaces checked. ' : verifying ? 'Checking interfaces. ' : 'Interface only. ') +
      'Engine proof, verdict and offline tests pending.'
    : ready ? 'Engine proof, verdict and offline tests passed.'
    : verifying ? 'Checking the engine and running offline tests.'
    : 'Engine proof, verdict and offline tests pending.'
  set('proof', message)
  byId('proof').toggleAttribute('data-passed', ready && full)
}

let lastDiff = ''
let lastFiles = ''
function showEvidence(run) {
  const files = run.files || []
  const signature = JSON.stringify(files)
  if (signature !== lastFiles) {
    lastFiles = signature
    byId('files').replaceChildren(...files.map(file => {
      const item = document.createElement('li')
      item.textContent = file
      return item
    }))
  }
  set('note', run.reviewNote || '')
  byId('note').hidden = !run.reviewNote
  set('title', run.title || '')
  set('summary', run.summary || '')
  set('revision', short(run.revision))
  byId('proposal').hidden = byId('openPatch').hidden = !run.diff
  const diff = run.diff || ''
  if (lastDiff === diff) return
  // Leave the selected text and the patch's own scroll position intact on polls.
  const lines = document.createDocumentFragment()
  let hunk = false
  let added = 0, removed = 0
  for (const match of diff.matchAll(/[^\n]*\n|[^\n]+$/g)) {
    const line = match[0]
    if (line.startsWith('diff --git ')) hunk = false
    if (line.startsWith('@@')) hunk = true
    if (hunk && line.startsWith('+')) added++
    if (hunk && line.startsWith('-')) removed++
    // Keep counting after the highlighting limit without building a huge DOM.
    if (lines.childNodes.length === 10000) lines.append(document.createTextNode(diff.slice(match.index)))
    if (lines.childNodes.length > 10000) continue
    const span = document.createElement('span')
    span.className = !hunk ? 'file' : line.startsWith('@@') ? 'hunk'
      : line.startsWith('+') ? 'added' : line.startsWith('-') ? 'removed' : ''
    span.textContent = line
    lines.append(span)
  }
  byId('diff').replaceChildren(lines)
  set('added', diff ? '+' + added : '')
  set('removed', diff ? '−' + removed : '')
  byId('diff').parentElement.hidden = !diff
  lastDiff = diff
}

// Render only literal code and emphasis. Keep delimiters in textContent for
// exact comparisons across polls and a source view without a second copy.
function reportText(article, message) {
  const body = article.querySelector('.report-text')
  let start = 0
  for (const match of message.matchAll(/(```|~~~)([\s\S]*?)\1|(`)([^`\r\n]+)\3|(\*\*)([^*\r\n]+)\5/gu)) {
    if (body.childNodes.length >= 1024) break
    const mark = match[1] || match[3] || match[5]
    const element = document.createElement(match[5] ? 'strong' : 'code')
    if (match[1]) element.className = 'block'
    const delimiter = document.createElement('span')
    delimiter.textContent = mark
    element.append(delimiter, match[0].slice(mark.length, -mark.length), delimiter.cloneNode(true))
    body.append(message.slice(start, match.index), element)
    start = match.index + match[0].length
  }
  article.querySelector('.source').hidden = !start
  body.append(message.slice(start))
}

// Only the first three published reports belong in chat. The fourth
// phase is a patch proposal, displayed separately with host evidence.
function savedReport(message, index) {
  const article = byId('savedReport').content.firstElementChild.cloneNode(true)
  text(article.querySelector('.report-role'), roles[index])
  text(article.querySelector('small'), 'Phase ' + (index + 1))
  const lead = message.split(/```|~~~|\r?\n/u, 1)[0].trim().replace(/[`*]/g, '')
  const sample = Array.from(lead).slice(0, 170).join('')
  text(article.querySelector('.report-preview'), sample + (sample.length < lead.length ? '…' : ''))
  reportText(article, message)
  return article
}

function stageName({ stage, checkStage }) {
  return stage === 'applying' && checkStage === 'prepare' ? 'Preparing the patch locally' : stages.get(stage)
}

function activity(run) {
  if (run.stage !== 'mission') return stageName(run)
  const task = run.task
  if (!task) return 'Waiting for the mission plan'
  if (task.reviewState === 'checking') return 'Reviewer · Checking the patch'
  if (task.reviewState === 'repairing') return 'Implementer · Revising the patch'
  if (task.reviewState === 'approved' || task.completed === 4) return 'Saving the reviewed draft'
  if (task.reviewState === 'rejected') return ''
  // Use the plan's observed worker states, never the number of messages.
  const active = roles.filter((_, i) => rows[i]?.row.dataset.state === 'active')
  if (!active.length) return ''
  return active.join(' + ') + (active.length > 1 ? ' · Working in parallel' : ' · Working')
}

function showChat(run, live) {
  const reports = run?.chat
  const visible = Array.isArray(reports) && reports.length <= 3 &&
    reports.every(report => typeof report === 'string' && report.length <= 65536 && report.trim())
  const list = byId('chatMessages')
  document.body.toggleAttribute('data-chat', visible)
  byId('chat').hidden = !visible
  set('chatGoal', visible ? run.goal : '')
  if (!visible) {
    byId('chatGoal').parentElement.open = false
    if (list.childElementCount) list.replaceChildren()
  } else {
    // Append new reports without disturbing earlier disclosures, focus,
    // selection or scroll. Drop a replaced report and its old dependents.
    let keep = 0
    while (keep < reports.length && list.children[keep]?.querySelector('.report-text').textContent === reports[keep])
      keep++
    while (list.childElementCount > keep) list.lastElementChild.remove()
    for (let i = keep; i < reports.length; i++) list.append(savedReport(reports[i], i))
  }
  const status = visible && live ? activity(run) : ''
  rows.forEach(({ report }, i) => { report.hidden = !visible || i >= list.childElementCount })
  set('chatActivity', status)
  byId('chatActivity').hidden = !status
}

let identity = ''
function changeMission(run) {
  const next = run ? JSON.stringify([run.branch, run.base, run.started, run.recheckOf]) : ''
  if (identity === next) return
  identity = next
  // Hidden DOM also belongs to the old mission. Remove it on loss of
  // authorization, an empty feed, or a switch to another checkout.
  showChat(null, false)
  showEvidence({})
  set('recheckOf', run?.recheckOf || '')
  byId('recheck').hidden = !run?.recheckOf
  byId('request').open = false
  if (run) window.scrollTo(0, 0)
  wrap.setAttribute('aria-pressed', 'false')
  if (run) return
  for (const id of ['branch', 'base', 'goal', 'description', 'warning', 'stage', 'duration', 'updated', 'proof'])
    set(id, '')
  byId('updated').removeAttribute('datetime')
  byId('proof').removeAttribute('data-passed')
  showBudget({})
  showPlan({}, false, false)
}

let snapshot = null
let error = ''
function display() {
  const run = snapshot
  const terminal = run && (run.stage === 'ready' || run.stage === 'stopped')
  const stale = run && !terminal && Date.now() - run.updated > 20000
  const live = !!run && !terminal && !error && !stale
  const alert = error || (stale ? 'No heartbeat' : '')
  window.shareHexProgress?.(run, !!alert)
  changeMission(run)
  const command = run && !alert ? retryCommand(run) : ''
  const retryPreparation = command && run.checkStage === 'prepare'
  text(retryNote, retryPreparation
    ? 'Ratchet saved the approved Codex patch. Local preparation stopped before verification. ' +
      'Retry in your terminal. No new Codex calls.'
    : verificationNote)
  set('retryCommand', command)
  byId('retry').hidden = !command
  document.body.toggleAttribute('data-live', live)
  document.body.toggleAttribute('data-ready', run?.stage === 'ready' && run.mode === 'full')
  document.body.toggleAttribute('data-alert', !!alert)
  set('status', alert || (live ? 'Live' : terminal ? 'Finished' : 'Standing by'))
  byId('empty').hidden = !!run
  byId('mission').hidden = !run
  nav.hidden = !run
  if (!run) {
    set('emptyTitle', error || 'Waiting for a mission')
    set('emptyHelp', error === 'Disconnected' ? 'The local viewer is unavailable. Retrying automatically.'
      : error ? 'Open the private viewer link printed by Ratchet.'
      : 'The next Hex development mission will appear here.')
    return
  }
  const reason = run.stage === 'stopped' && typeof run.stopReason === 'string' ? run.stopReason : ''
  set('warning', alert ? 'Showing the last report. Current progress is unknown.' : reason)
  byId('warning').hidden = !alert && !reason
  set('branch', run.branch)
  set('base', short(run.base))
  const long = run.goal.length > 146 || run.goal.includes('\n')
  const headline = run.goal.match(/^.{1,145}?[.!?](?=\s)/u)?.[0]
  set('goal', long ? run.title ? '' : headline || Array.from(run.goal).slice(0, 110).join('') + '…' : run.goal)
  if (run.title) {
    byId('goal').removeAttribute('role')
    byId('goal').removeAttribute('aria-level')
  } else {
    byId('goal').setAttribute('role', 'heading')
    byId('goal').setAttribute('aria-level', '1')
  }
  set('description', long ? run.goal : '')
  byId('request').hidden = !long
  const task = run.task || {}
  byId('pendingCheck').hidden = terminal && run.mode === 'full'
  const researching = run.stage === 'mission'
  const check = !alert && checks.get(run.checkStage)
  const stage = retryPreparation ? 'Stopped · Local patch preparation'
    : check && run.stage === 'verifying' ? 'Verifying · ' + check
    : check && run.stage === 'stopped' ? 'Stopped · ' + check
    : researching && run.recheckOf ? 'Loading saved reports'
    : researching && task.reviewState === 'checking' ? 'Reviewing the patch'
    : researching && task.reviewState === 'repairing' ? 'Correcting the patch'
    : researching && task.partner ? 'Parallel research'
    : run.stage === 'ready' && run.mode === 'interface' ? 'Unverified draft'
    : stageName(run)
  set('stage', !terminal && alert ? 'Last known progress' : stage)
  set('duration', elapsed(run.started, run.updated) + ' elapsed')
  set('updated', 'Updated ' + stamp.format(run.updated))
  byId('updated').dateTime = new Date(run.updated).toISOString()
  const modelLive = live && !run.recheckOf
  showPlan(task, modelLive && researching && !!run.task, run.stage === 'stopped')
  showBudget(task, run.recheckOf)
  showProof(run, live)
  showEvidence(run)
  showChat(run, modelLive)
  for (const [button, section] of sections) button.hidden = section.hidden
  highlight()
}

let loading = false
async function refresh() {
  if (loading) return
  loading = true
  try {
    const response = await fetch('/progress', {
      headers: { Authorization: 'Bearer ' + key },
      cache: 'no-store', credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(3500),
    })
    if (response.status === 401 || response.status === 403) {
      snapshot = null
      error = 'Access denied'
    } else {
      if (!response.ok) throw Error()
      const run = await response.json()
      if (run !== null && (!stages.has(run?.stage) || !validCount(run.started) || !validCount(run.updated)
          || !Number.isFinite(new Date(run.updated).getTime()) || !['full', 'interface'].includes(run.mode)
          || !Array.isArray(run.files) || typeof run.branch !== 'string' || typeof run.goal !== 'string'
          || (run.recheckOf !== undefined && !validDraft(run.recheckOf))
          || (run.diff != null && typeof run.diff !== 'string'))) throw Error()
      snapshot = run
      error = ''
    }
  } catch {
    error = 'Disconnected'
  } finally {
    loading = false
  }
  display()
}

if (/^[a-zA-Z0-9_-]+$/.test(key)) {
  refresh()
  setInterval(refresh, 2000)
  setInterval(() => {
    if (snapshot && document.body.hasAttribute('data-live') && Date.now() - snapshot.updated > 20000) display()
  }, 1000)
} else {
  error = 'Private link required'
  display()
}
