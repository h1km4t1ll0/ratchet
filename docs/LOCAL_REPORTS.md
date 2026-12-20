# Repeating a checked calculation

A chat can produce a reusable program. Repeating it on a clock needs separate approval. Saving the tool grants no schedule. A plain interval prompt remains an agent task.

An example is a packing report for a warehouse. Ask how many boxes of 13 are needed for 39 items. Check the preview and save the tool. A report can then read the current quantity from a workspace file every three hours, even with no provider configured. If that file contains 53 when the timer fires, the answer is 5.

## Set one up

In a chat, run a saved calculation and choose **Schedule report** next to its proof. In the tool library, open the program, enter a trial value and select **Test run**, then **Schedule report**. Only eligible programs offer the action. Local attachments are excluded from this shortcut.

Choose **Fixed input** or **Workspace file**, set the interval in minutes and select **Test run**. A [quantity from a file](SHIPMENT.md) starts with that file selected. Review the current result. Use **Edit** to change the settings or **Enable** to confirm. Escape closes the preview. In **Schedule**, use **Pause**, **Run**, or the delete button. A revoked task keeps its history but loses the controls for starting it again.

## Trying a saved calculation

Open **Try your own input** from a saved answer or select the tool in the library. A recognized whole-duration tool shows its scale, such as **1 hour = 60 minutes**. The scale comes from the installed rule. Typing does not run the tool. Choose **Test run** for a fresh result, or **Verify without running** to check the executable alone. The read-only source and test cases remain available below the controls.

In a 320 × 550 Chromium viewport the previous layout placed the top of **Test run** at 523 pixels. The [mobile regression](../tests/browser/calendar-tools.mjs) now requires the entire button to fit. For manual conversions the inspector checks the input, unit, executable and exact output before offering an interval. A fixture returns 10800 seconds for two hours with the correct digest. The inspector must refuse it and preserve the input. [The live check](../tests/integration/inspector-origin.mjs) follows keyboard focus from the input to the result, proof and schedule.

**Choose text file** also accepts one whole quantity for these conversion tools. A final LF or CRLF is optional. Review the number and scale on the device. Only **Test run** sends the selected digits. Extra lines, spaces, signs, byte order marks and overflow are rejected locally. Detach the file to recover a manual draft. Attachments cannot be scheduled. Use a workspace file for a recurring report.

On [8e7f3e1](https://github.com/h1km4t1ll0/ratchet/tree/8e7f3e1443d33f52f1745cb8c2135527d7fbc764), a phone selecting a file containing eight hours followed by CRLF submitted all three bytes. The engine refused the extra characters. The [shared picker test](../tests/browser/duration-file.mjs) checks that the inspector now submits only the digit and the installed conversion returns 480 minutes. This reader is limited to tools with a server-confirmed duration profile. Other text inputs retain their original bytes.

## Reading and confirming quantities

For a fixed trial in the inspector, the schedule preview must reproduce that exact output. Hex drops a contradictory preview and keeps **Enable** unavailable. Switching to a workspace file allows the newly read value. Switching back restores the fixed comparison. The expected output stays in the open editor and is never part of the preview request. Independently, the engine executes the binding again at activation.

A [Chromium fixture](../tests/browser/local-reports.mjs) injected a conflicting preview on [3b43bb9](https://github.com/h1km4t1ll0/ratchet/tree/3b43bb9e5392165d2227a3f4a685c5fc7e5f1125). A 35-hour test returned 2100 and the second response claimed 2160 with the same digest. The old interface offered activation. This was an injected HTTP fault. There is no evidence that the runner produced a wrong conversion.

For a fixed question from chat, review must reproduce the complete answer attached to that run. Missing or unrelated replies leave inspection and removal available without offering a schedule. In a Chromium fault test on [2f4bd92](https://github.com/h1km4t1ll0/ratchet/tree/2f4bd92b8fe706f5059762ef7350628cd394192e), the same 17-hour question returned 1020 minutes in chat and 1080 in a simulated review. The previous UI offered **Enable**. The browser now discards the inconsistent preview. Only the server can authorize activation. Choosing a workspace file still permits a fresh value.

Fixed and file conversions show the localized unit beside the exact decimal output. The [live browser test](../tests/integration/quantity-ui.mjs) checks three hours, a change to four during review, and a five-hour run that returns 300 minutes. Use **Copy** in the report chat to copy only the visible quantity and its unit. If clipboard access is denied, the browser selects the answer for manual copying. The API and stored receipts keep the raw decimal string. A label in history requires a successful receipt and the matching local job and executable. In a report chat it also requires the corresponding history row and identical content. When that evidence is gone, the original message remains readable. These display checks cover whole-unit conversions. Only the engine reads files or selects and executes programs.

## Starting from an earlier chat result

A report started from a chat belongs to the installation that produced the answer. If another administrator removes and reinstalls that tool, run the calculation again and review the new result. A previous receipt cannot schedule the replacement, even if the program and its SHA-256 are identical. An older message without an installation marker still shows its historical answer and proof. Start a fresh run to schedule from chat.

On [5be1760](https://github.com/h1km4t1ll0/ratchet/tree/5be1760a7376f5ce7ca8e191b0c3c47d29a5076e), a 320-pixel chat showed a three-hour file as 180 minutes. Another session removed and reinstalled the same program while the report dialog stayed open. The file changed to four hours. The old dialog returned 240 and allowed activation on the replacement. The [browser regression](../tests/integration/report-origin.mjs) requires rejection before preview and checks that a current receipt still works.

The same check applies to **Try your own input**. On [41972c1](https://github.com/h1km4t1ll0/ratchet/tree/41972c18df489e7b65a80b78820f61744d57b7c1), a second administrator reinstalled the same program while the inspector was open. The old editor converted eight hours to 480 and still offered a schedule. The [inspector test](../tests/integration/inspector-origin.mjs) now requires that stale input remain editable, with no result, no batch completion and no schedule. Open the current installation from the library or run it again in chat.

For an interactive review, request `toolSource` with `view` set to `inspector`. From chat, include the original run’s `receipt` and compare the executable digest as well. Keep the returned `receipt` in the open form's private state. Send it with the same view and script for every `verifyTool` and `previewTool`, including each example. From this editor use `previewInspectorReport` with the same receipt and source kind `input` or `file`. Discard stale forms without resubmitting their contents. Independently initiated administrator requests using only a name and script still address the current installation.

## What runs

* Only an administrator can preview and approve a binding. The supported programs are canonical chat rules for packing, whole duration conversions and text limits. A custom program with a similar name is ineligible.
* A report either repeats one matching question, applies a rule to fixed input, or reads one named top-level workspace file on every run. The file option follows a name, not a particular version of the file. Changing the file is intended to change the result.
* File input requires current read permission, a regular UTF-8 file up to 16 KiB, no NUL, no hidden paths, subfolders or links. For numerical input one final LF or CRLF is removed. Text rules receive exact text, including line endings.
* The runner receives a value. It has no workspace or network access. The engine checks its actual executable and independently validates the return value. The scheduler has no general right to use an installed tool. A failed calculation becomes a failed report with no model fallback.
* Pause stops the timer. A separate manual run is still possible while paused. Resume validates the calculation and starts a fresh interval. Removing the tool revokes all its reports and pending reviews. Installing the same bytes again does not restore them. Deleting a report removes its binding.

## Review and storage

1. Inspect the saved program with `verifyTool` or `previewTool`. Eligible tools return `localKind` (decimal or text) and the approved executable digest in `proof`.
2. For a direct administrator request call `previewLocalReport` with `id`, `proof`, `sourceKind` (question, input or file), `input` and `minutes` (a canonical string from 1 through 43200). The server executes the calculation and returns a result and a single-use token. No job exists yet.
3. Review the input source, frequency, executable and current answer. Send only `token` and `decision` equal to `enable` with `enableLocalReport`, or cancel with `discardLocalReport` and the token. Confirmation runs the program again. A changed answer requires another preview. Different quantities producing the same answer are allowed for a live file.
4. Approval consumes the review and creates the job and private binding in one PostgreSQL transaction. The public job and receipts expose the rule name, source type, digest, interval and report results, without the private input or file name. The original conversation still contains the original user message. Consider whether the **result** is appropriate for workspace members before enabling a report.

From a chat receipt call `previewRunReport` with the same fields, `sourceKind` equal to `question` or `file`, and the opaque `receipt` from the saved action. Carry that marker even when choosing another file. A missing or malformed marker stops the request. Never fall back to a direct preview on failure. The direct endpoint rejects a supplied marker. The marker is public correlation data and confers no permissions.

The [Rattle gate](../gate/src/reports.rt) checks which callers can start a fresh review or execute a bound job given an identity match. The [engine](../src/custom/reports.rt) compares the marker before reading an operand. The [database](../deploy/postgres/reports.psql) returns the marker, generation and installed program in one snapshot, then rechecks the tool and any skill under locks when recording a preview and again at activation. These storage and browser behaviors are tested separately from the proof.

Reviews expire in 15 minutes. There are up to 16 pending reviews per workspace. Expiration prevents confirmation immediately. Expired entries are removed on the next preview. Fixed inputs and selected file names are stored in the workspace database. File contents are read at execution. The bound record has no preview answer. Existing installations must apply the [database migration](../deploy/postgres/init.sql) before using these operations.

## Evidence and limits

The [Rattle gate](../gate/src/lib.rt) decides whether caller, canonical source, rule, pin, installation and read authority permit execution. The generated numerical or predicate contract covers the calculation. The parser, filesystem, database, clock, UI, and their connection to the gate rely on runtime checks and tests. A proof cannot establish that the file's contents reflect actual warehouse stock.

* [Chat and manual run](../tests/integration/local-reports.mjs) checks the original offline failure from [schedule recovery](SCHEDULE_RECOVERY.md), cross-workspace access, cancellation, stale requests, pause, restart and identical reinstall.
* [Real clock](../tests/receipts/local-timer.mjs) forces a due time in a temporary database and observes a fresh calculation after engine restart. It changes read permission and data between attempts.
* [Transactions](../tests/receipts/local-reports.sql) check rollback, expiry, generation identity and private binding cleanup. [Protocol tests](../tests/receipts/report_checks.py) use deliberately inconsistent peers to check the engine's response to false answers, other executables and altered bindings. Those tests are separate from runner proofs.

## Use a saved skill

At `83a8ece`, opening “Convert 3 hours to minutes” from **Use in chat** inserted the skill name and a heading before the question. The complete draft failed local classification and the offline browser opened the model picker. The same question without the heading worked locally.

When an administrator chooses an exact supported question in an empty composer, **Use in chat** now inserts the editable question. Send it when ready. A slash command stays quoted as part of the skill text. Other instructions and existing drafts keep the ordinary skill format. No skill is submitted by opening it.

To schedule a skill, first run the question and approve its matching tool. In **Skills**, open the saved instruction for editing. **Schedule report** appears only for an unchanged supported instruction and an installed matching program. The review shows the instruction, any live file dependency and the interval. Use **Test run**, check the answer and enable it separately. The review does not grant arbitrary skill execution.

A skill report stores the skill name and its database generation privately. Every execution checks the current skill permission and version, parses the instruction from storage, matches the exact program, and checks file access when needed. The report can therefore read a current quantity, compute a checked value and deliver it to the report chat without model calls. The skill is data. Its text cannot issue tool commands, request another skill, add an action or approve a write.

* Losing access to skills or files prevents the next calculation. Manual runs use the same checks as the timer.
* Editing or deleting the skill revokes the relevant reports and unconfirmed reviews atomically. Restoring the previous text or recreating a skill with the same name does not reactivate them. An unchanged save retains the original generation.
* Discovery returns no shortcut for missing or different tools. It never opens a workspace file or runs a program. Once selected, the preview sends a name and a revision, without sending the instruction back as authority.

The [gate](../gate/src/lib.rt) checks the caller, current version and supported rule. Parsing and generation storage are runtime boundaries. See [transaction tests](../tests/receipts/skill-reports.sql), [scheduled execution](../tests/receipts/skill-timer.mjs) and [the browser flow](../tests/integration/skill-reports.mjs).

## If activation loses its response

On `83a8ece`, dropping the HTTP reply after PostgreSQL had committed an activation left the browser offering another preview. Creating another schedule could then duplicate the report. The integration probe forwarded the real request and discarded only its response.

The browser now reads the schedule list after a missing or invalid acknowledgement. It checks the ID derived from the review, the tool, executable, source type, interval and active clock. **Check status** only reads the list. An unavailable server, paused job or different executable cannot confirm activation. Closing an unresolved dialog does not undo a committed report. Check **Schedule** before starting another review. The browser does not persist the private request for retries.

The [integration test](../tests/integration/quantity-ui.mjs) counts activation requests and matching jobs after actual response loss. The [browser fixture](../tests/browser/local-reports.mjs) also presents a mismatched executable before returning the original record.

## Removing a tool

Choose **Delete** on a saved run in the chat or in the tool library. The confirmation shows the name and how many reports will stop, including paused reports. Cancel to leave the tool and its reports alone. If the tool was replaced or the set of linked reports changed, Hex keeps the current installation and asks for a fresh review. A confirmed removal revokes linked reports and discards outstanding previews. Reinstalling the same program leaves revoked reports stopped.

A local run carries a public installation marker alongside the executable digest. The engine reads the program and marker together. That lets Hex reject an old chat card even when a replacement has the same name, source and binary. The marker cannot authorize deletion. Previews and older receipts without a marker have no deletion shortcut. Use the library to review the current tool. Deleting a tool keeps previous results and the message being composed.

For API clients, an administrator requests `reviewToolRemoval` with `id` from the library. From a saved run, request `reviewRunRemoval` with `id` and the run’s `receipt` instead. Keep the returned `generation` and `reports` with that review. The latter is a sorted comma-separated list of public job IDs or the empty string. After explicit confirmation, send the three returned fields and `decision` set to `delete` with `deleteTool`. Sending only a name is rejected. Never automatically obtain a fresh review to retry a refused removal.

The [Rattle gate](../gate/src/reports.rt) proves the authorization, decision, identity and report-set conditions of the removal predicate. The [engine](../src/custom/removal.rt) validates the fields. [PostgreSQL](../deploy/postgres/reports.psql) locks the installation, recomputes the impact and checks the identities it actually revoked in the same transaction. The database, HTTP protocol and rendering are tested separately. The proof assumes accurate observations of these inputs.
