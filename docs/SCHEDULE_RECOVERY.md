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

### Guarantee and boundary

The [Rattle gate](../gate/src/lib.rt) proves the dispatch decision given binding, token validity, freshness and recorded state. Recovery cannot dispatch. A fresh recorded result cannot be admitted. The engine still builds through theorem and verdict. SQL transaction semantics, comparison inputs, storage availability and actual side effects require independent tests. The approval digest identifies the expected build. It does not establish that the job finished.

A crash between reserving and recording can occur before, during or after execution. Even a lost reservation acknowledgement is treated conservatively. This is at-most-once dispatch of an admitted timer occurrence under the single-engine deployment contract. It provides no exactly-once guarantee for external services or independently submitted manual commands. A database outage can delay reporting until the next successful poll. The normal history limits still apply. Earlier missing reports with no durable receipt cannot be reconstructed.

Upgrade the database RPC and engine together. The standard startup migration reapplies the SQL. A custom installation must apply the same SQL before starting the updated engine. Older jobs retain their existing approval rules.

## Reproduce

On [4014510](https://github.com/h1km4t1ll0/ratchet/commit/4014510da5d8d8eb3f307f734f90551eca006d7b), the compiled engine with an offline storage peer received HTTP 503 after the first runner response. The clock advanced. After restart the other due task produced a report, but the first had neither a chat message nor a history row. The [updated protocol test](../tests/saved_programs.py) requires exactly one copy in each location, with matching run IDs and no additional runner call. [Other interruption tests](../tests/receipts/interruptions.py) separate rejected writes from lost acknowledgements and change individual reservation fields.

Run `./ratchet test` or, after building the engine and runner, `sh tests/receipts/run.sh`. The latter creates a private Compose project with a memory-only database, a new workspace, PostgREST, the compiled engine and an isolated runner. It checks the [RPC as the gateway role](../tests/receipts/transitions.sql), then injects two failures in that disposable database. The [restart test](../tests/receipts/restart.mjs) observes committed snapshot writes, conversation events, history, executable identity and the next due time. It uses no model. [Chromium checks](../tests/browser/jobs.mjs) exercise delivery polling and keyboard inspection on both screen sizes.
