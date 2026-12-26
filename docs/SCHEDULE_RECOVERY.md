# A report after a restart

Open **Schedule** to see a task's latest matching report. **Recent runs** keeps the ten most recent deliveries, including earlier versions. Expand a run in the chat or the schedule for its ID, trigger and approved executable digest when available. The ID links the two views of one invocation. Two manual runs of the same program have different IDs.

| Display | Meaning |
| --- | --- |
| Waiting for report | Hex has an outstanding reservation. The task might still be running. The browser checks for delivery even if the next run is hours away or the task is paused. |
| Report recovered | Hex found the saved outcome and delivered it after an interruption. Recovery ran no task code. |
| Outcome unknown | Hex could not establish the outcome. The action may already have taken effect. Check the destination before deliberately starting a new run. |
| Error | Hex recorded a failure. The detailed message explains what happened. |

An unknown outcome is never shown as a successful report. Its machine-readable status is `unknown`, with `ok: false` for older clients. A failed operation can also have partial effects. The scheduler never replays a run to find out.

## How a run is delivered

[The scheduler](../src/jobs.rt) holds the workspace lock during admission, execution and reporting. One engine owns the installation. [The receipt client](../src/jobs/receipt.rt) uses the [PostgreSQL RPC](../deploy/postgres/init.sql) in four steps.

1. Reserve the exact stored task under a row lock. For a timer, compare the due time and advance the clock in the same transaction. For a manual request, preserve the clock, including zero on a paused task. One slot per workspace and job holds a fresh token, trigger, title and approval identity. The slot excludes the script and prompt.
2. Validate the returned reservation against the request before execution. The runner must still verify the program, pinned executable and current permissions. A reservation carries no extra authority.
3. Save the outcome against the same token. One transport retry for this write is safe because the database accepts only identical repeats. The saved result can contain report data and has the same storage boundary as the final report.
4. Publish the job history entry, chat report and title, then retire the matching slot in one transaction. A lost acknowledgement after commit leaves nothing to replay. Older agent jobs log their own conversation. Deleting the chat while delivery is pending suppresses its recreation for that invocation.

The next scheduler pass reconciles pending records before processing due tasks, including entries whose task has since been paused or removed. It skips any other occurrence of the recovered job until a later pass. A manual request that finds a stranded receipt delivers it and returns without running again. A new explicit run after delivery is a separate action. A future scheduled occurrence is also independent.

If one task record is unreadable, oversized or belongs to a different task ID, the scheduler logs the problem and continues scanning the tenant. It leaves the record in place. A missing or malformed script on a cron task cannot turn its description into an agent request. Both **Run** and the scheduler check for an outstanding receipt before reading the current definition, so damage to that definition cannot hide a recorded report. A database error while listing or fetching tasks still stops the scan until the next poll.

The [task record contract](../gate/src/reports.rt) checks the decision given the parsed fields. A cron task needs nonblank script text. A local report needs an executable field and cannot also carry a cron expression or script. A plain interval prompt carries neither script nor executable. The engine checks the actual fields again under the workspace lock. Parsing, digest validation, database availability and delivery are separate runtime checks.

### Guarantee and boundary

The [Rattle gate](../gate/src/lib.rt) proves the dispatch decision given binding, token validity, freshness and recorded state. Recovery cannot dispatch. A fresh recorded result cannot be admitted. The engine still builds through theorem and verdict. SQL transaction semantics, comparison inputs, storage availability and actual side effects require independent tests. The approval digest identifies the expected build. It does not establish that the job finished.

A crash between reserving and recording can occur before, during or after execution. Even a lost reservation acknowledgement is treated conservatively. This is at-most-once dispatch of an admitted timer occurrence under the single-engine deployment contract. It provides no exactly-once guarantee for external services or independently submitted manual commands. A database outage can delay reporting until the next successful poll. The normal history limits still apply. Earlier missing reports with no durable receipt cannot be reconstructed.

Upgrade the database RPC and engine together. The standard startup migration reapplies the SQL. A custom installation must apply the same SQL before starting the updated engine. Older jobs retain their existing approval rules.

## Reproduce

On [4014510](https://github.com/h1km4t1ll0/ratchet/commit/4014510da5d8d8eb3f307f734f90551eca006d7b), the compiled engine with an offline storage peer received HTTP 503 after the first runner response. The clock advanced. After restart the other due task produced a report, but the first had neither a chat message nor a history row. The [updated protocol test](../tests/saved_programs.py) requires exactly one copy in each location, with matching run IDs and no additional runner call. [Other interruption tests](../tests/receipts/interruptions.py) separate rejected writes from lost acknowledgements and change individual reservation fields.

Run `./ratchet test` or, after building the engine and runner, `sh tests/receipts/run.sh`. The latter creates a private Compose project with a memory-only database, a new workspace, PostgREST, the compiled engine and an isolated runner. It checks the [RPC as the gateway role](../tests/receipts/transitions.sql), then injects two failures in that disposable database. The [restart test](../tests/receipts/restart.mjs) observes committed snapshot writes, conversation events, history, executable identity and the next due time. It uses no model. [Chromium checks](../tests/browser/jobs.mjs) exercise delivery polling and keyboard inspection on both screen sizes.

## Repeating a manual request

On [9ac669a](https://github.com/h1km4t1ll0/ratchet/commit/9ac669a8366ac0b6411b5d93407c11a81357c35b), submitting the same manual request after restarting the engine wrote two snapshots and two reports. Both requests returned success. The caller could not tell a retry after a lost response from an intentional second run.

The **Run** button now sends the revision displayed on the job card. The chat card also holds its displayed revision while an editor is open. An invalid or missing revision in the browser triggers a refresh without submission. PostgreSQL compares the revision under the job row lock. Every successful claim consumes it, including a scheduled claim, an interrupted action and an action that later fails. A rollback of the claim leaves it usable. Writing a definition, even an identical replacement, changes its revision. The manual claim preserves the due time, pause state, definition and approval digest.

An old action can return “Task changed or already ran. No new run started.” Check the refreshed report before requesting a separate run. A stale action does not call a model or a runner. A revision is not a permission or a proof of execution. Hex still validates the current access and approved executable. The [Rattle decision](../src/jobs/receipt.rt) requires the reservation response to echo a supplied revision as part of the binding. The database supplies transactional comparison and rotation.

API clients can read the job's entry in the administrator's `state.runGuards`, pass it as `guard` in `runJob`, and reuse that same value for retries after a lost response. Fetching a new value creates a new intent. Legacy requests that omit the field remain independent explicit actions. The protection does not encompass calls to external services outside the job transaction.

[Database checks](../tests/receipts/guards.sql) exercise rollback, stale and foreign revisions, replacement and clock advancement. The [restart test](../tests/receipts/restart.mjs) discards a successful response and repeats the identical guarded request after a real restart. It counts snapshots and reports before a fresh explicit run. [Browser coverage](../tests/integration/manual.mjs) includes a second session editing the task before the first session clicks **Run**.

## Observed limit of interval reports

On [944a511](https://github.com/h1km4t1ll0/ratchet/commit/944a5113246a1c104d37bad38d68b40f04fca90d), a stored interval prompt could not reuse an approved chat conversion offline. This was an isolated engine and PostgreSQL test. It used the legacy interval API and an explicit manual trigger. It did not test a generated cron script or wait for a timer.

1. With the provider offline, ask “Convert 2 hours to minutes” in chat. Check the answer (120 minutes), enable the proved program and restart the engine.
2. In the same chat ask “Convert 17 hours to minutes”. The answer was 1020 minutes. The recorded action was `run_tool`, with the same executable SHA-256 as the initial preview, `26d5b9ae1a31bff8f2f01351f9f6fbe5db2627cfe2a5ff250ffc7bf14e49cfb7`.
3. As the administrator, call `schedule` with that second prompt and a 360-minute interval. Read the guard from state and call `runJob` with the guard and `receipt` set to `status`.

The job returned `ok: false`. History reported “Task failed. Select a provider in settings or use commands via /”. The job chat contained a user event and an error. It recorded no tool action. The usage counter did not advance in either path. The report recorded a failed attempt. No conversion took place in the interval job.

The [job dispatcher](../src/jobs.rt) sends a plain interval prompt to the [scheduled agent](../src/agent.rt). The [local chat parser](../src/recipe/request.rt) runs on a separate path. A [separately approved local report](LOCAL_REPORTS.md) now supports this calculation. The legacy prompt still has no implicit program binding.

### A stale tool removal confirmation

On an isolated engine with its provider disabled, an administrator approved the tool for “Convert 2 hours to minutes”. A second session had a reviewed 360-minute report for “Convert 17 hours to minutes”, with the result “1020 minutes”. There was no active report when the first session opened the library's mobile deletion confirmation. The second session enabled the report before the first accepted the still-open confirmation.

The first session saw “Delete selected entry?” and accepted it. The tool disappeared and the newer report was marked revoked, paused and due at zero. No model was contacted. The report correctly lost its authority to run when the tool disappeared. The stale confirmation should have been rejected before removing the tool.

The result was reproduced at `9540ef9`. The library now names the tool and shows how many live or paused reports would stop. When a report is added while the confirmation is open, the engine refuses the stale removal and keeps the installation and report. The user can open a fresh confirmation. The same test also replaces one report with another and reinstalls the same executable under the same name. Neither the old list with the same count nor the previous generation is valid.

The [two-session test](../tests/integration/revoke-tool.mjs) exercises the installed engine in Chromium, including cancellation, keyboard approval and a successful reviewed removal. The [database regression](../tests/receipts/local-reports.sql) checks that the original grants and previews survive rollback. The [browser fixture](../tests/browser/tool-removal.mjs) covers late and malformed reviews without a live backend.
