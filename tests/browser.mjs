import { compiled, modules } from './assets.mjs'
// Exercise the shipped application with deterministic responses, including offline CI.
// The separate integration suite runs the actual Rattle engine and isolated runner.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { testComposer } from './composer.mjs'
import { account, base, checkpoint, coverage, setup } from './browser/fixture.mjs'
import { checkLocalReports } from './browser/local-reports.mjs'
import { checkToolRemoval } from './browser/tool-removal.mjs'
import { checkChatRemoval } from './browser/chat-removal.mjs'
import { checkCalendarTools } from './browser/calendar-tools.mjs'
import { checkLocalDraft, checkReuseDrafts } from './browser/local-drafts.mjs'
import { checkCommands } from './browser/commands.mjs'
import { checkDevelopWatch } from './browser/develop-watch.mjs'
import { checkComputerView } from './browser/computer-view.mjs'
import { checkDevelop } from './browser/develop.mjs'
import { checkHexViewer } from './browser/hex-viewer.mjs'
import { checkInlineRetention } from './browser/draft-retention.mjs'
import { checkCalendar } from './browser/calendar.mjs'
import { checkRecovery } from './browser/schedule-edit.mjs'
import { checkManualRun, checkRunRecovery, checkStaleEditor } from './browser/jobs.mjs'
import { checkTools } from './browser/tools.mjs'
import { checkExportApproval, checkReceipt } from './browser/tables.mjs'
import {
  checkExampleReplay, checkChangedPreview, checkLinePreview, checkRejectedPlans, checkFailedCount, checkChatSwitch,
} from './browser/preview.mjs'
import { checkVerification } from './browser/verification.mjs'
import { checkBackgroundTask } from './browser/tasks.mjs'
import { checkTaskBudget } from './browser/task-budget.mjs'
import { checkTaskDependencies } from './browser/task-dependencies.mjs'
import { checkTaskDraft } from './browser/task-drafts.mjs'
import { checkTaskOutage } from './browser/task-outage.mjs'
import { checkTaskPanel } from './browser/task-panel.mjs'
import { checkTaskSetup } from './browser/task-setup.mjs'
import { checkMcp } from './browser/mcp.mjs'
import { checkPersonal } from './browser/personal.mjs'
import { checkInbox } from './browser/inbox.mjs'
import { checkAgenda } from './browser/agenda.mjs'
import { checkBrain } from './browser/brain.mjs'
import { checkDesk } from './browser/desk.mjs'
import { checkBrowserAgent } from './computer-agent.mjs'
import { checkMail } from './browser/mail.mjs'
import { checkRadar } from './browser/radar.mjs'

async function check(page, click) {
  await checkBrowserAgent(page.context().browser())
  await checkComputerView(page.context().browser())
  await checkDevelopWatch(page.context().browser())
  await checkHexViewer(page.context().browser())
  await checkCommands(page, click)
  await checkTools(page, click)
  await checkExportApproval(page, click)
  await checkReceipt(page, click)
  await checkExampleReplay(page, click)
  await checkChangedPreview(page, click)
  await checkLinePreview(page, click)
  await checkRejectedPlans(page, click)
  await checkFailedCount(page, click)
  await checkChatSwitch(page, click)
  await checkLocalDraft(page, click)
  await checkRunRecovery(page)
  await checkVerification(page, click)
  await checkLocalReports(page)
  await checkToolRemoval(page)
  await checkChatRemoval(page)
  await checkReuseDrafts(page)
  await checkCalendarTools(page)
  await checkTaskSetup(page)
  await checkTaskDraft(page)
  await checkBackgroundTask(page)
  await checkTaskBudget(page)
  await checkTaskDependencies(page)
  await checkTaskOutage(page)
  await checkTaskPanel(page)
  await checkMcp(page)
  await checkPersonal(page)
  await checkRadar(page)
  await checkInbox(page)
  await checkMail(page)
  await checkAgenda(page)
  await checkBrain(page)
  await checkDesk(page)
  await checkDevelop(page)
  report([...coverage, ...await page.coverage.stopJSCoverage()])
}

// V8 gives offsets in UTF-16 code units. Count the union across navigations,
// including application modules that did not load at all in the denominator.
function report(entries) {
  let total = 0, used = 0
  for (const file of modules) {
    const name = compiled(file)
    const source = readFileSync('web/' + name, 'utf8')
    const hits = new Uint8Array(source.length)
    for (const entry of entries.filter(e => e.url === base + '/' + name)) {
      assert.equal(entry.source, source)
      // A loaded module covers the outer range. Nested functions and untaken
      // branches override that range, including when their count is zero.
      const runs = new Uint8Array(source.length)
      const ranges = entry.functions.flatMap(f => f.ranges)
        .sort((a, b) => a.startOffset - b.startOffset || b.endOffset - a.endOffset)
      for (const { startOffset, endOffset, count } of ranges)
        runs.fill(Number(count > 0), startOffset, endOffset)
      for (let i = 0; i < runs.length; ++i) hits[i] |= runs[i]
    }
    const covered = hits.reduce((n, hit) => n + hit, 0)
    total += hits.length
    used += covered
    console.log(file.padEnd(16), (100 * covered / hits.length).toFixed(1) + '%')
  }
  console.log('Browser coverage', (100 * used / total).toFixed(1) + '%')
  assert.ok(used / total >= 0.85, 'Browser coverage must reach 85%')
}

await testComposer(base, account, { setup, check, checkpoint, checkManualRun, checkStaleEditor, checkRecovery, checkCalendar, checkInlineRetention })
