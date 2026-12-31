# Background tasks in chat

Use a background task when Hex needs several passes over a question. For example, ask it to compare two release checklists, find unresolved items and verify each finding against the original files.

1. Connect a model. As a workspace administrator, open **Background task** from the chat tools or type `/task` followed by your goal.
2. Choose **2 to 12 phases** and a **Model attempt limit**. Open **Task options** for timed observations, parallel work on supported models, final review or restart recovery. Select **Start task** when ready. The goal can contain up to 8,192 UTF-8 bytes.
3. Keep the tab open to watch progress or return to the same chat later. The Rattle engine keeps working after the browser disconnects. The server and model provider must stay available.

Already typed a goal in chat? Open **Background task** and choose **Insert draft**. Review the text before starting. Copying is local. **Start task** sends the goal to the configured model. If you cancel, change the goal or hit an error, the original stays in the composer.

If the start reply is slow or lost, Ratchet checks for a new task in the same chat with the submitted goal and settings. Select **Open** to see its saved reports or stop it. A match can come from another tab, so Ratchet keeps your draft and never submits the goal again automatically. If the task differs, close the form and check the current task before trying again.

The shortcut is available for plain messages with no active schedule or device. Hex skips slash commands and possible local tool inputs, including drafts with a colon after the first character. You can always type a goal directly in the form.

## Track a task in chat

In the original chat, workspace administrators see a progress row just above the message input while a task is running or stopping. The row stays visible if the task stops, fails or is interrupted.

**Back to task** jumps to the task card. **Open latest report** appears only when Hex can match a published phase to a reply loaded in this chat. Press Tab to reach a button and Enter to jump within the same chat. Neither button sends your draft or resumes work.

If work is blocked, check the card for an error, a review decision or a warning about remaining attempts. If the card offers **Resume**, read the last reply before continuing.

Open **Task details** in the chat header to see the plan, remaining phases, model attempts and reported tokens. Two phases marked **Working** are running in parallel. Select a linked phase to read its report. A saved report has no link until Hex publishes it in chat. For a Hex development mission, select a file under **Draft** to inspect the proposed edit.

On wide screens the panel stays beside the conversation. On smaller screens it closes when you follow a link. Select **Background task** to return to the full task card. Opening the panel keeps your draft and uses the existing status updates without calling the model.

If you switch chats, the header shows how many phases have finished. A check mark means the final answer is ready. A pause icon means the task stopped, failed or was interrupted. Select the count to open the chat and review the result. This shortcut stays in the current tab until you view the result, reload the page or replace the task. Opening it never resumes a task.

If a phase shows **Pending**, check the task card for the reason or the next scheduled time.

**Not confirmed** means a status update failed. The chat keeps the last confirmed progress and shows **Task updates unavailable. Retrying…**. In another chat the shortcut shows **Retrying…**. You can still request **Stop**. The browser retries status checks while the tab is visible and clears the warning when it receives a valid update. It never repeats a command on your behalf.

If a phase finishes while you open the chat, Hex checks that the saved reply accompanies the phase count. It can fetch the messages again without calling the model. If progress keeps changing during recovery, Hex keeps your original chat open. Select the updated count to try again. The chat view includes the latest 256 records, so older reports can fall outside this window.

The first phase gathers evidence. Intermediate phases investigate open questions. The last phase summarizes the findings and unresolved issues.

## Check progress in Missions

As a workspace administrator, open **Missions** to see the current task's latest checkpoint and update time. The phase count includes only published reports. A parallel report marked **Report saved, waiting to publish** will count once it appears in chat. Token totals cover only the attempts that reported usage.

**Open chat** focuses the task card for that run. Use **Last report** or, for a completed task, **View result** to find the matching reply in chat. **Review details** opens the current model review when available.

Use the [chat controls](#track-a-task-in-chat) to start, stop or resume a task.

Under **Mission reports**, choose a chat and select **Load reports**. Hex checks only that chat's last 256 records and lists the latest report it can match to each run. Use **Search missions** to filter locally by goal or run ID. **Final reports only** shows runs with a final reply in those records. **Open report** checks the run, phase and attempt again before jumping to the reply in chat.

## Compare observations over time

For example, type `/task Compare the error counts in logs/worker.log over the next hour. Report what changed between checks.` Choose **4 phases** and set **Time between observations** to **30 minutes**. Hex reads the first sample now. It waits at least 30 minutes after each saved report before checking again. After the third observation, it summarizes the results immediately. Final review and corrections add no scheduled delay.

The default is **No delay**. For a timed task, choose 3 to 12 phases, one at a time, and an interval from 1 to 1,440 minutes. A 12-phase task can take 11 observations over 10 days. Hex only sees evidence available at each check. It cannot observe events that leave no trace between checks.

**Minimum total wait** shows the sum of the scheduled gaps before you submit the goal. Four phases at 17 minutes have two gaps, so the minimum wait is 34 minutes. Model calls, tools and waiting for the workspace add time.

While waiting, the task card shows the earliest next observation in your local time. The workspace is free for other work. The wait spends no model attempts, but the task still occupies the tenant's background task slot. Each report sets the next deadline, so missed checks do not trigger a burst of calls.

**Stop** and **Resume** preserve the original deadline. Enable **Auto-resume after an engine restart** separately if you want Hex to return to a saved wait without your intervention. An interrupted provider call still needs review before you resume.

If the next observation is due tomorrow and the engine restarts today, Hex can restore the timer while you use the workspace. Its one-hour limit for waiting on a busy workspace starts only when the worker needs the workspace. An observation that is already due must wait for access before it can restart. Both paths check the saved connection and your restart permission.

### Recover from a temporary provider failure

For a daily observation, select a one-day interval and turn on **Auto-resume after an engine restart**. Then enable **Retry temporary provider failures** if you want Hex to wait for capacity overnight. Both switches are off by default. Allow spare attempts within the existing task limit.

After a saved report, the first model request of the next observation can fail to connect or return HTTP 429 or 503. Hex can retry after 1 minute, then 5 minutes, then 15 minutes. **Next provider retry** shows the retry number and the earliest time in your local zone. Every failed request and retry uses a model attempt. Hex preserves the attempts reserved for later phases and review. A successful report resets the retry count and sets the next observation deadline from its actual publication time.

Hex releases the workspace between attempts. **Stop**, **Resume** and an engine restart preserve a saved HTTP retry deadline. Changing the model connection requires manual review. Hex never automatically retries the first observation, synthesis, a phase that already used a tool, a read timeout or a lost acknowledgement.

With Codex, Hex can wait for the same paired host to return before dispatch. Checking the host consumes no model attempt. A replacement host or an engine restart during this wait needs your explicit **Resume** after checking the connection. Hex also requires **Resume** if a saved Codex retry is missing the marker that identifies a host wait. Hex never resends a dispatched Codex request automatically. Relay tasks do not support this option.

## Set a limit for the whole task

Select **Minimum** for a question Hex can answer from the conversation alone. This allows one attempt per phase, plus one for review and one for a file check if you enable them. With three phases and review, the minimum is four attempts. There is no spare attempt for a tool call or correction.

**Minimum** and **Default limit** track changes to the task. You can also type a cap or use the plus and minus buttons beside it. Hex keeps that number even if you change the plan. If the cap falls outside the displayed range, adjust it before starting.

The suggested limit is the number of phases times the workspace step limit. For three phases with six steps each, Hex suggests 18 attempts. Set it to five and the first phase can use at most three. Hex keeps at least one attempt for each later phase. Each phase still follows the workspace step limit and reserves its final turn for an answer. With only one attempt left for a phase, Hex must answer without tools.

The **Model attempts** counter includes delegated calls, operator requests, failed requests and cancellations. Hex saves each reservation in the tenant database before contacting the provider. A crash immediately after that write can consume a slot even if the request never leaves the engine. A failed reservation prevents dispatch.

**Resume** keeps the original limit and the attempts already spent. Raising the workspace step limit cannot raise an existing task's budget. If the remaining attempts cannot cover every unfinished phase, start a new task after reviewing the reports. For tasks saved before this feature, accounting starts on the first explicit resume and covers only the unfinished phases.

When the provider supplies token counts, the card shows their sum. For example, **760 (2 / 4)** means two of four attempts reported a combined 760 tokens. Missing usage stays unknown. The attempt limit does not cap tokens or the provider's bill.

Open **Usage by phase** to see where the attempts went. Each row appears as soon as the worker reserves its first call. A parallel worker can spend attempts before its report appears in chat. Retries stay with the original phase. The last row includes drafting, review and any correction.

If some calls report usage, a dash marks a phase with no measurements. A zero means the provider explicitly reported zero. If no calls report usage, the table shows attempts only. Older tasks keep their original totals without an estimated breakdown.

## Follow the plan

For tasks with at least three phases, Hex asks the model to include a plan in its first report. The card shows the current phase title while working and the next title when paused. Expand the title to see the full list. After completion, open **Phases** to review it. A check mark means Hex published a report for that phase. Review the report to judge the result.

You supply the goal. Hex can plan separate investigations and decide which findings to combine. For example, a release review might start with this plan.

```text
1. Identify the release criteria
2. Check the implementation [after 1]
3. Check the documentation [after 1]
4. Compare the code and documentation [after 2,3]
5. Verify the findings and summarize open questions
```

Here the documentation check gets the release criteria without seeing the implementation report. Phase four gets excerpts from phases two and three. The final review always gets an excerpt from every earlier report.

Expand **Phases** to see these dependencies. Select the linked title of phase four to read its own report, or select **2** or **3** beneath it to read the reports it used. A title or number stays plain until Hex can match it to a published reply in the loaded chat.

Hex saves the plan and findings in the tenant database. After a restart, the next phase can still use the required findings even if the original replies no longer fit in chat history. Planning uses the first model call that produces a report. A plan cannot change the phase count, enable tools or grant permission.

Hex recognizes one numbered line per phase, followed by a blank line and the first findings. Each title can use up to 160 UTF-8 bytes. A middle phase with no `[after …]` annotation uses the previous report. References must list earlier phase numbers in increasing order without duplicates. If the plan is missing, incomplete or has a malformed reference, all middle phases use the previous report. The final review still gets all earlier findings.

## Run independent phases in pairs

Choose at least four phases and enable **Run independent phases in pairs** before starting. This option is off by default. It works with [Codex](CODEX.md#run-independent-phases-together), OpenAI, OpenRouter, DeepSeek and local OpenAI-compatible servers. The server must support simultaneous requests for a speedup. MLX, relay and older Codex bridges run one phase at a time.

In the release example, Hex can check the implementation and documentation at the same time. Each worker gets its own conversation and tool results. The engine can also look past a blocked phase to find an independent one. If every phase needs the preceding report, the task stays sequential. The first and last phases always run alone.

Hex sets aside one attempt for every other unfinished phase, then splits the available attempts between the two workers. An odd extra attempt goes to the earlier phase. Each worker still follows the workspace step limit. Unused attempts stay in the shared budget for later phases. Two requests can reach your provider at once.

If the documentation check finishes first, the card shows **Report saved, waiting to publish**. The report and its tool history are already in the tenant database. Hex publishes them in phase order without asking the provider again. The progress bar counts published checkpoints. Hex waits for both workers before starting the next phase and keeps at most one unpublished report. Its tool history can use up to 768 KiB encoded as JSON. Exceeding that limit fails the phase.

## Review the final answer

Open `/task` and turn on **Review the final answer**. This option is off by default. It requires a workspace step limit of at least two. The task card shows the review stage and the model's reason for accepting or questioning the answer.

Suppose the first report says seven cases are open, but the draft says six. Hex sends the goal, the saved findings and the full draft to the configured model in a fresh context. If the reviewer flags the count, Hex can correct the draft once. A second check sees the revised answer and the evidence, without the original draft or earlier verdict.

| Attempts in a two-phase example | Result |
| --- | --- |
| 1 | Gather the evidence. |
| 2 | Save the draft privately in the tenant database. |
| 3 | Check the draft. If approved, post it and finish. |
| 4 and 5, if needed | Correct the draft and check the new version before posting. |

Review reserves one extra attempt beyond the phase count. A correction requires two attempts left **after** the first check. Earlier research and tools can consume spare attempts. If the reviewer requests a change without enough budget, or objects again, Hex stops and shows the reason. You can start a new task after reading it. The rejected draft stays out of the conversation.

If a request fails or the reviewer returns an unreadable decision, **Resume** retries that step when enough attempts remain. It reuses any saved draft. If a restart interrupts publication after approval, **Resume** can post the saved answer without another model call.

Review uses the same model in a fresh context. By default it sees only the goal, the draft and [saved excerpts](#what-hex-can-access). The [Rattle contracts](../gate/src/tasks.rt) check when the engine can inspect a source, correct a draft or publish an answer. They cannot establish whether the model's conclusion is true.

### Check against a workspace file

Suppose Hex reports that a parser accepts an invalid task. The first report names the parser, but its saved excerpt ends before the validation code. Enable **Check against a workspace file** under **Review the final answer** to let the reviewer ask for one page before deciding. The task card shows the file and page it used.

This option is off by default and requires the workspace **read** tool. The engine can send the configured model one page of up to 8,192 characters from a workspace text file of at most 64 KiB. It saves the page privately in the tenant database for the verdict, any correction and the final check. The model may cite the source in its answer. The engine discards the saved page on approval or rejection.

Allow at least two attempts beyond the phase count. If the reviewer asks for a page, the follow-up verdict uses one additional attempt within that limit. Earlier phases can spend that spare attempt. A two-phase task with one call per phase needs four calls to check a file and approve the draft, or six to also correct and recheck it.

After an interruption, **Resume** uses the saved page even if the file changed. A missing page, an invalid request or a second inspection request stops the check. If the original model connection or read permission changes, start a new task to authorize the new settings.

## What Hex can access

Background tasks run with a read-only role in the originating tenant. Hex can use enabled workspace lookups and relevant saved memory. It cannot change files, create tools, publish schedules, operate a computer or use the administrator's connected project root. The configured model may receive information retrieved by the agent.

The first phase can use the conversation. Later phases get the original goal, their focus and their required excerpts. Hex leaves unrelated chat messages out of those requests. If you add information in chat while a task is paused, start a new task to incorporate it. Tasks that already had progress before this feature keep their original history and last checkpoint.

The chat keeps the full reports. For each phase, Hex saves the first 1,024 characters of findings after any initial plan. The required excerpts share 6 KiB. Short excerpts leave more room for longer ones. For example, if one excerpt uses 1 KiB, two longer ones can each use up to 2.5 KiB. Hex keeps whole Unicode characters. Check the full reports for details outside the saved excerpts.

Select a number under **Reports** to jump to that phase's answer. Select **Background task** below the answer to return to the controls. Both shortcuts stay in the chat and preserve your draft. Numbers appear only for completed phases whose replies are loaded. If a phase ran twice after an interruption, the shortcut leads to the latest attempt.

Only one background task can run per tenant. A phase or pair holds the workspace lock during execution and releases it before the next phase. Other tenants can run independently. If another operation is using the workspace, the task card shows **Waiting for the workspace**. Hex checks again every second without spending a model attempt. You can still stop the task. By default, Hex pauses after about a minute. Selecting **Auto-resume after an engine restart** also allows up to an hour of waiting between phases.

## Continue after an engine restart

Select **Auto-resume after an engine restart** when starting a task. This choice applies to that task only and is off by default. Once a phase has finished and its checkpoint is saved, Hex can continue with the next step after an engine restart, even with the chat closed. It keeps the original plan, evidence, attempt limit and usage.

For example, the first phase of a two-phase investigation has saved its report. If the engine restarts before asking the model for the second report, Hex can make that request. If the second request might already have reached the provider, Hex leaves the task **Interrupted**. Check the last reply and remaining budget before choosing **Resume**.

Suppose Hex has saved the first observation at 09:00 and the engine stops before it updates the counter. With automatic restart enabled and an interval of one hour, Hex can recover the observation at 09:45 and still schedule the next check for 10:00. It matches the original request and answer before it saves progress. If either is missing or ambiguous, check the chat before continuing manually.

For parallel work, suppose one researcher checks the code and another reads the manual. Both reports have reached the database, but the engine stops before updating the progress counter. With auto-resume enabled, Hex can match both reports to the same attempt, publish them in order and move to synthesis without asking either researcher again.

If only one answer reached storage, the other call may still have cost an attempt. Check the saved result and remaining budget before choosing **Resume**. Older records without the matching attempt ID also need manual confirmation. **Stop** stays available during startup. A stale **Start** or **Resume** from another tab cannot interrupt the check.

If the database is still starting, Hex retries loading the tenant list. For each tenant, a temporary HTTP 503 on the first read of the saved task allows one more read. A second failure leaves the task for manual recovery. Once Hex has read the checkpoint, it never restarts discovery to retry a failed claim.

With automatic recovery enabled, a running worker can also ride out a short database outage between phases. If reading the idle task returns HTTP 503, Hex waits 250 ms, 500 ms, 1 s, 2 s and 4 s before up to five more reads. The workspace stays available during each delay. The worker continues only from the exact revision it last saved. A stop request takes priority. A longer outage leaves the checkpoint available for manual recovery.

These retries apply only to the idle task read. They never resend a model request, repeat a write or change an observation deadline. The [idle recovery tests](../tests/task_idle.py) cover review steps, parallel reports, cancellation and lost write acknowledgements.

If another operation holds the workspace, Hex waits for it to finish and checks the same saved revision again. You can still select **Stop**. Other tenants can continue. [Startup tests](../tests/task_boot.py) cover both cases.

If you start or resume a task during discovery, your action takes priority for that tenant. If the database saves the launch but its reply never arrives, the task appears as **Interrupted**. Check the last reply before using **Resume**. The current startup scan cannot launch it a second time. A later engine restart can still recover an eligible checkpoint with automatic restart enabled.

After about an hour of contention, check the task and choose **Resume** if needed. A missing or changed checkpoint, an unfinished call, a stop request, a failed database write or a change to the saved connection or permissions prevents automatic continuation. After a settings change, manually resuming uses the current settings and clears the previous opt-in.

For Codex, restart `./ratchet codex` on the host. A resumed task can wait for pairing without spending an attempt. **Stop** works while waiting. A final answer that already has a saved approval can publish without waiting for Codex or spending another call.

While a task runs, Hex keeps the same model settings and Codex session. If the connection changes, Hex stops before sending the next request. Check the new connection before selecting **Resume**. The blocked request costs no attempt. After an opted-in engine restart, Hex trusts the first paired host. Verify the account on the host before connecting.

## Stop and resume

**Stop** requests cancellation. A report saved before cancellation still counts toward progress. If the HTTP model has gone quiet, Hex checks for cancellation every half second while waiting for headers or reply data. It closes the connection and discards any partial reply. **Resume** starts with the first unfinished phase.

The provider may continue computing after the connection closes. Connecting, sending a request, running a tool and saving progress can still delay a stop. A slow reply alone never causes Hex to resend the request. The idle timeout for model replies is two minutes.

**Stop** signals both workers. If either worker fails, Hex waits for the other worker and saves any successful result. Check the reports before resuming. Hex reuses a saved second report even when the first worker has to repeat its investigation. Calls sent before the interruption still count toward the limit.

| Status | What to do |
| --- | --- |
| Working | Follow the phase count or choose **Stop**. |
| Stopping | Wait for the active phase to release the workspace. |
| Stopped | Check the last reply and choose **Resume** to continue. |
| Failed | Review the error. Resume if available, or start a new task after a rejected answer. |
| Interrupted | Review the chat before resuming. The worker no longer owns the run. |
| Done | Read the final answer. A new task starts a separate run. |

After an engine restart, opening a chat or checking status never restarts a phase. **Resume** requires the original run ID and the completed count you saw. If progress changed, refresh and check the new result. The next attempt starts at the first phase without a saved checkpoint.

If the engine stopped after saving the answer but before updating progress, Hex looks for a report from that exact attempt. It can recover one phase without another model call. A recovered final answer marks the task **Done**. A pending stop becomes **Stopped**. If automatic recovery did not run, opening the chat can still recover the last report. Choose **Resume** to continue an **Interrupted** task after checking it.

Every successful checkpoint, stop or budget change replaces the task's private revision. A late update from an earlier process cannot undo a later save. If two writes race, the database accepts one. A rejected call reservation stops before contacting the provider. Refresh the task before deciding whether to resume.

The leading worker saves its answer and checkpoint separately. Recovery needs the tagged answer in the recent chat history (up to 256 records and 4 MiB on PostgreSQL). Older versions wrote untagged answers. If the answer is missing, untagged or still in transit, check the last reply before resuming. Work without a confirmed checkpoint can repeat. The second worker's saved report, tool events and checkpoint publish in one database transaction.

Starting another task replaces the paused task and discards any unpublished report. Published replies stay in the original chat. If attempts remain for every unfinished phase without a report, you can resume the paused task to keep the saved result. Stop an active task before deleting its chat.

The [replacement rule](../gate/src/tasks.rt) checks the run, published count and saved phase against the task you reviewed. If another tab saves a second report before you submit the form, the server refuses the replacement even when the published count has stayed the same.

## Verification

The [Rattle contracts](../gate/src/tasks.rt) check phase admission against run identity, running state and budget. A manual resume requires an administrator, matching identity, resumable state and matching progress. The separate `task_restart` rule requires opt-in, a running task, a completed phase, no active or pending attempt, matching identity and unchanged settings. The [startup scan](../src/tasks/restart.rt) supplies those facts. The [restart suite](../tests/task_restart.py) kills the engine around real checkpoints and uses a scripted Codex host. Use one engine per database namespace.

The Rattle rule `task_boot_source` requires the original snapshot and excludes a manual launch. The engine tracks this decision per tenant in memory while it scans and drains the startup queue. [Overlapping launch tests](../tests/task_boot_overlap.py) delay tenant discovery and drop the database acknowledgement. [Discovery tests](../tests/task_discovery.py) inject failures before and after the first successful read and check the number of writes and provider requests.

The [restart stress test](../tests/task_boot.py) runs one twelve-phase mission with a scripted provider. It kills the engine after each of eleven saved reports and after each of four review steps. Fifteen requests cover the reports, a draft, a rejection, a correction and a second review. Each new process has to read the existing budget and evidence. Only the corrected answer may appear after the eleven reports. This tests crash recovery at known checkpoints. It does not measure continuous uptime or model quality.

The recovery contract requires an active attempt, matching run and attempt identities, and the same completed count the worker started from. The engine compares identifiers and checks the stored answer at runtime. The [restart tests](../tests/task_checkpoint.py) interrupt the database write after the answer is visible. They cover stale controls, a concurrent stop, an unrelated tenant and replies that must leave the count unchanged.

The [single-worker tests](../tests/task_single_recovery.py) interrupt planning, research and synthesis after the database saves the answer. They check the evidence behind `task_single`, including ambiguous replies, older records, user cancellation, a disconnected Codex host and a pending review.

One test stops the engine 23 times during a single mission. It drops the acknowledgement for each of 12 saved answers and again for each of the 11 intermediate recovery checkpoints. The scripted provider must see exactly 12 requests. All 12 answers must appear once in the original order, with no manual resume.

The `task_joined` contract requires a live attempt, a matching saved partner, no outstanding partner and a confirmed primary reply. The [parallel recovery tests](../tests/task_pair_recovery.py) check both completion orders, missing and duplicate replies, outdated controls, consent, changed connections and a second crash during recovery.

The `task_link` contract checks that each dependency points to an earlier available phase, follows the previous number and stays within the twelve-phase limit. The [engine](../src/tasks/dependencies.rt) checks the saved graph, excerpt count and final coverage at runtime. The [dependency tests](../tests/task_dependencies.py) check which excerpts reach each request across a restart, a delegated lookup and a long conversation. They also check that invalid stored inputs stop the task before another request.

The `task_pair` contract requires opt-in, provider support and two distinct intermediate phases. It checks that the highest prerequisite of the second worker precedes both phases. The [scheduler](../src/tasks/parallel.rt) supplies these inputs and validates the stored report. The [paired worker tests](../tests/task_parallel.py) hold both requests open before returning either answer. They cover reversed completion, cancellation, corrupt records and crashes before and after the first answer reaches chat.

The `task_call` contract requires a live, matching attempt and enough capacity to preserve a call for each later phase. It rejects limits above 480. The [engine](../src/tasks/budget.rt) checks the stored identity, computes how many phases remain and records usage. The [budget tests](../tests/task_budget.py) exercise those runtime boundaries, including a failed database write and a restart while a provider call is in flight.

The database enforces [conditional writes](ARCHITECTURE.md#task-revisions). The [SQL tests](../tests/receipts/task-revisions.sql) check competing starts, late updates, deletion and upgrading old records. The engine regression blocks a reservation at the gateway, kills the worker, resumes the task and releases the delayed write after the last report. It checks both the exact stored record and the number of requests that reached the provider.

The [offline HTTP tests](../tests/background_tasks.py) exercise the compiled server with a disposable database peer and scripted provider. They cover cancellation, rejected writes, independent tenants and a provider failure. One test kills the server during phase two after a report too long for ordinary chat history. On resume, it checks that the model gets the first 1,024 characters and that the full report appears once in chat. The tests do not grade the factual accuracy of a model's answer.

Run `./ratchet prove` for the contracts. After [building the engine](DEVELOPMENT.md#build-and-test), run `sh tests/offline-engine.sh` for the HTTP tests.

### Test a long wait against PostgreSQL

The [restart test](../tests/mission-soak.sh) uses the engine at `build/runtime/ratchet`, a separate PostgreSQL database and PostgREST on a private Docker network. It requires local images for `postgres:16-alpine`, `postgrest/postgrest:v13.0.7` and the Linux amd64 build of `python:3.12-slim`. A scripted HTTP server supplies the answers and counts every request. You need Docker Compose and OpenSSL. No model or credentials are required.

Pass the phase count (3–12) and minutes between observations (1–1,440). This example runs three observations and a final summary, with two one-minute waits.

```sh
sh tests/mission-soak.sh 4 1
```

The [driver](../tests/mission_soak.py) kills the engine during each scheduled gap. It restarts with a busy workspace and checks that PostgreSQL still holds the same deadline and reports. It frees the workspace to catch early requests, then locks it again just before the deadline. The worker must spend no calls while waiting. After release it must take one more sample. The test checks request times, final review, exact call count, token accounting and chat order.

The waits use real time. For a one-hour test use `8 10`. For a day use `6 360`. Allow extra time for startup and verification. Keep Docker and the computer awake. A successful run prints the engine digest, elapsed seconds, restart count and request count. The temporary database survives engine restarts and is removed when the command exits.

The [Rattle proofs workflow](../.github/workflows/proofs.yml) runs the shortest case, `3 1`, and a second run with two simulated database failures.

```sh
sh tests/mission-soak.sh --outage
```

The [test gateway](../tests/mission_outage.py) delays startup discovery while an administrator resumes a task. It returns HTTP 503 after PostgreSQL commits the claim. The scanner must leave the task interrupted and the claim untouched. On the next restart the gateway returns 503 before the first read reaches PostgreSQL. This time Hex must retry the read, recover the original timer and finish the mission. The test reads the database directly through PostgREST to verify both outcomes.

Run the [single-worker test](../tests/mission_single.py) to lose two acknowledgements in the same one-minute observation gap.

```sh
sh tests/mission-soak.sh --single
```

The test kills the engine after PostgreSQL saves the first observation, then again after it saves the recovered checkpoint. The third process must use the original deadline and wait for the workspace. The scripted provider receives exactly four requests for two observations, synthesis and review.

Run the [parallel test](../tests/mission_pair.py) without waiting for a timer.

```sh
sh tests/mission-soak.sh --pair
```

It kills the engine three times, each time after PostgreSQL commits a change and before the engine receives confirmation. The first crash follows the code report, the second follows recovery of the pair and the third follows publication of the manual reviewer's findings. The test requires exactly five requests to the scripted provider for planning, two investigations, synthesis and independent review. It checks that both findings reach synthesis and review and that each report appears once in chat.
