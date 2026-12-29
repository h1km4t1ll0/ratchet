# Give Hex a Ratchet issue

Start [from chat](#start-from-chat) or run `./ratchet develop` on a trusted host checkout. Each run starts from the committed `HEAD`, including when the working tree has unsaved edits. A separate local repository holds the branch. You decide whether to publish it.

## First run

Use the [normal build prerequisites](../README.md#quick-start), Python 3.10 or later, Git 2.29 or later and the [Codex CLI](CODEX.md). Run `codex login` and `./ratchet codex check` once. The command needs a previously verified `build/runtime/ratchet`. Run `scripts/compile` to build it. A running chat tenant and a separate foreground bridge are optional.

The disposable Compose project uses cached images. On a new host, pull `postgres:16-alpine`, `postgrest/postgrest:v13.0.7` and the Linux amd64 variant of `ubuntu:24.04`. Full offline tests also use Linux amd64 `python:3.12-slim`. Preparing the compiler and proof kit can download pinned dependencies.

```sh
./ratchet develop --file src/tasks/review.rt \
  "Make the error for a missing review reason explain what to return."
```

Repeat `--file` for up to eight existing Rattle files under `src/`. Each file can be up to 64 KiB. Choose a focused task and include the behavior that must stay unchanged. **Only select files you can send to Codex.** Filename and key-pattern checks catch some common mistakes. They cannot identify every secret. The task itself goes to Codex and may also remain in your shell history.

## Start from chat

On the Compose host, start Ratchet and choose which committed Rattle files this tenant may share with Codex. The pairing below lets tenant admins request draft edits to either or both files. Use a trusted SHA-1 checkout. Keep the bridge running.

```sh
./ratchet codex --develop src/tasks/outline.rt src/tasks/review.rt
```

1. Type a goal in the composer, such as “Make the missing-review error explain how to retry.” Choose **Develop with Hex** on the new chat screen or **+ → Develop with Hex** in an existing conversation.
   If the bridge is offline, select paths under **From your message** or enter committed `src/` paths under **Allowed files**, one per line. Ratchet suggests up to eight distinct Rattle paths from your unsent text. When none match, you can select an **Example file** to try the workflow. The list starts empty. Review the paths, choose **Copy command** and run it from the Ratchet checkout on the host. The command pins the current tenant, including `default`. Keep the bridge running and choose **Check status**. Paths stay in the dialog while you check. The bridge validates the files and determines which ones the mission form can offer.
2. With the bridge connected, review your goal and the pinned Git revision. Select only the files needed for this change. **Start mission** sends the approved request to Codex for this mission. Chats and scheduled tasks keep their current model, even if the workspace is offline.
3. Check the goal size and choose **Start mission**. The limit is 4,096 UTF-8 bytes after trimming surrounding whitespace. If the two-minute confirmation expires or the source revision changes, the open dialog refreshes the available files and keeps your edits. Review the revision, select files again and confirm. Closing the dialog discards those edits and leaves the chat draft untouched.
   The form shows both call limits when a file qualifies for [Focused](#one-small-file). Select one small file to use up to 4 calls. **Full research** uses up to 16. If the selection no longer fits, select **Full research** explicitly or narrow the request. The development session gets copies of the selected files and the goal. It has a separate database and no access to the tenant’s chat history.
4. Follow progress beside the conversation on wide screens. On a smaller screen, close the panel to keep chatting. Closing the panel leaves the mission running. Choose **Show progress** above the message box to reopen it without losing your draft. In an empty chat, the shortcut appears in the welcome screen instead. It checks the current result only when you use it. Choose **Hex development → Show progress** in the sidebar to return from another conversation, even if the original chat was empty. The shortcut survives a reload in the same tab. In a new tab, reopen **Develop with Hex** in the original chat. Choose **Stop** to cancel. A stop cannot undo a model call already sent. Switching chats or selecting read-only mode closes the panel.
5. Open **Reported tokens** to see how much each agent used. The implementer and reviewer have separate rows, even in Focused mode. Corrections count toward the role that made them. Older missions may show only **Usage by phase**. After review, the panel lists the review decision, the Rattle proof and verdict, and offline tests separately. Both checks show **Passed** only after the host confirms the verified draft. **Not confirmed** means the panel has no final result for that check.
6. After review, Rattle proof, executable verdict and offline tests, open **View diff** to compare the changed lines. Use **PR draft** to read or copy the local description and verification notes. The host checks these against the saved proposal and committed changes. Diffs larger than 128 KiB, drafts larger than 32 KiB and drafts with recognized credential patterns stay on the host. Review the generated `PR.md` and `change.diff` in `build/chat-develop/<tenant>/<draft-ID>/`. The branch name after `hex/` gives the draft ID. Publishing and installation require separate decisions.

The panel starts with the mission goal. Expand it to see the full request, the selected files and the pinned Git revision. You can check the scope again before retrying verification.

To keep writing while a mission runs, choose **Keep watching in chat** (the minus button). The compact bar above your message shows the current step and the elapsed time reported by the host. Select the bar to reopen the same panel and return to your place. Closing the bar ends live updates in this tab. The mission continues on the host. To ask the host to cancel it, open the panel and choose **Stop**.

In **Full research**, the **Phases** list opens when work begins. It can show two researchers working at once. **Input** names the earlier reports a role depends on. A report that finishes out of order waits for its turn to publish. Collapse the list to keep it closed through updates. If updates fail or the host reports a delayed worker, the panel keeps the last attempt counts and marks active roles **Not confirmed** until fresh evidence arrives.

During verification, **Changed files** shows added and removed line counts for the reviewed patch. If you shared several files, expand the row to see which ones changed. The host compares Git's patch with the reviewed bytes before reporting the counts. Source lines and the PR description stay on the host until all checks pass.

The proof row shows which part of Rattle is running. It checks the gate contracts, proves the engine theorem, then checks the executable verdict. **3 / 3** means the last step has started. Wait for **Passed** before reviewing a draft. Fast steps can finish between updates.

Open **View diff** or **PR draft**, then choose **Expand review** in the panel header. On wider screens, the two columns beside the patch show line numbers before and after the edit. Press **Escape** once to return to the panel and again to return to chat. Expanding a draft uses the existing result and spends no model calls.

The draft shows Hex’s proposal, the checked revision and any usage tables reported by the host. Select **PR.md** to switch between the formatted view and the original Markdown. **Copy text** copies the original in either view. If the browser blocks clipboard access, Ratchet selects the Markdown for manual copying. Unrecognized formats open as plain text. Links and HTML in the proposal stay inert.

Choose **Download patch** inside **View diff** to save the complete Git patch locally. The filename includes the first 12 characters of the draft revision. Ratchet uses the verified text already in the panel, including the Git headers and original line endings. Downloading leaves the checkout unchanged. Keep the patch private if it contains sensitive source code.

The panel clock shows elapsed time at the worker's last update. A worker sends an update at least every six seconds during normal operation. If the bridge receives no update for 30 seconds, the panel flags the delay and keeps checking. The worker may still be running. Reopening a saved result shows its recorded duration. Retrying verification starts a new clock.

If a mission stops before verification finishes, the panel distinguishes cancellation, rejected review, setup, proof, test failures and interruption. For a failed proof, inspect the displayed `checks.log` on the host. Compiler output can include source text and stays private. The previous attempt can still count toward your Codex allowance.

If two consecutive updates fail, live updates pause. If a **Stop** request loses its reply, updates pause immediately. Choose **Check status** to look up that specific run. Ratchet never resends the stop request on your behalf. If the bridge has reconnected, only a confirmed result for the original mission can appear in its place.

### Check Docker memory before spending calls

The development bridge reads Docker's total memory once when it starts. With less than 3 GiB, the mission form warns you before you send the goal to Codex. We saw a proof run out of memory on a Docker VM with 2.35 GiB. The threshold is an advisory based on that run. Required memory varies with the source, compiler and other workloads. An unavailable memory reading or a higher limit can still lead to a failed proof.

The warning leaves your settings and approval rules unchanged. To change Docker memory, do so before starting a mission and reconnect the bridge afterward. Restarting Docker during a mission interrupts the worker.

If Docker reports an out-of-memory event for this proof container, the chat identifies the memory failure. An exit code alone is inconclusive. A missing event leaves the general verification error in place. If **Retry verification** is available, increase Docker memory first, reconnect the bridge and use the saved change. The retry spends no model calls.

### Retry verification without spending more calls

After fixing a setup, proof environment or test infrastructure issue, choose **Retry verification** in the original chat. Hex reconstructs the reviewed change in a fresh checkout, checks the exact diff, then runs the full Rattle theorem, executable verdict and offline tests again. The displayed model usage belongs to the original mission. A retry uses local resources and makes no new Codex calls.

When a saved change is available, the retry button stays at the bottom of the panel as you read the report. To change the goal or file selection, scroll to the original revision and choose **New mission**. Review the new scope and call budget before starting.

The button requires a connected host, the original tenant, chat and source revision, and intact approval records. It applies only to the latest eligible failure. A cancelled mission or a rejected review needs a new decision. If the reply is lost, choose **Check status** before trying again. A new verification has its own run ID. The host rejects a second request for the previous ID.

The bridge accepts one mission at a time. Each new mission's start confirmation expires after two minutes or a change of revision. If a start reply is lost, check status in the original chat before starting another mission. Disconnecting the bridge stops an active worker. Private draft files remain on the host.

### Return to a reviewed change

You can close the tab during verification. If the Codex bridge crashes, a separate local process can still observe the worker's exit and validate the result for the original chat. While the worker is running, a new bridge reports the workspace as busy and blocks a second launch. Reconnect and check again after the worker finishes.

Reconnect the bridge in the original repository with the same tenant and permission for all previously selected files. In the original chat, open **Develop with Hex**. If the host confirmed a completed draft or saved the reviewed change for another verification attempt, you can inspect it again. Reopening spends no Codex calls and starts no checks. Choose **Retry verification** explicitly to run them again.

A normal bridge shutdown during setup, proof or offline tests asks the worker to stop and waits for cleanup. **Retry verification** requires a confirmed failure or interruption and a validated review of the exact patch. The next verification starts in a fresh checkout. An explicit **Stop** cancels the mission. If both the bridge and its supervisor die before they can confirm the outcome, a draft on disk alone cannot restore it. An interrupted model request or missing approval record cannot enable a retry.

Each tenant keeps a private reference to its latest attempt in `build/chat-develop/<tenant>/last-mission.json`. Starting a new attempt replaces that reference before the worker starts. The host checks the original approval, source revision and result again before showing it. A new connection issues fresh controls. Older drafts remain on disk.

The tab remembers the account, tenant, chat ID and original run ID for the shortcut. It fetches the result only when you open it. Signing out clears the shortcut.

To return from another tab, expand the mission goal and choose **Copy link** on localhost or HTTPS. The link includes the chat ID and a fingerprint of the original mission in that workspace. It carries no goal, files, patch or control token. Treat the chat ID as private.

Open the link as an authorized administrator of the same workspace and choose **Show progress**. Ratchet checks the latest result on the bridge, including a confirmed recovery on a new connection. If another mission has replaced it, Ratchet won’t show the replacement. Opening a link never starts work or calls a model.

## One small file

Choose **Focused** when you can describe the fix and point to one file. Chat selects this mode when the entire committed file, the goal and the instructions fit in 8,192 UTF-8 bytes. Changing the selection or goal can make a focused draft too large. Shorten it or explicitly choose **Full research** to use the larger budget.

```sh
./ratchet develop --focused --file src/tasks/outline.rt \
  "Reject plan titles longer than 120 UTF-8 bytes. Keep the existing Unicode checks."
```

The implementer sees the whole file. Ratchet checks each proposed edit against the original text. A separate reviewer then checks the proposal. Neither role can call tools. A clean proposal uses two calls. A source mismatch can use a third call for a correction. If the reviewer objects, a correction and a fresh review take four calls in total. The two paths share one correction. A second failure ends the mission.

Focused missions always require the Rattle theorem, executable verdict and offline tests before a draft is ready. Follow progress in chat or add `--watch` to the command and open [the local viewer](#watch-a-development-mission). The viewer shows one phase with an implementer and a reviewer. There are no research reports to share with `--watch-chat`. Rechecking a saved change with `--recheck draft-ID --watch` keeps the original mode and makes no model calls.

## Give the change a research and review pass

```sh
./ratchet develop --mission --file src/tasks/outline.rt \
  "Reject numbered plan titles containing a zero-width space. Keep valid Unicode titles intact."
```

The [development command in Rattle](../src/tasks/mission.rt) starts one four-phase task in the temporary tenant database. The planner identifies the relevant code. Two researchers can work concurrently when their plan gives them independent inputs. One looks for an exact excerpt to edit and the other checks edge cases. The final phase uses the findings and source excerpts to propose literal replacements. A fresh Codex context reviews the complete proposal. It can ask for one correction, which must pass a new review. A failed review stops the run before the checkout changes.

The Rattle engine assigns five roles. A title in a plan or a comment in a source file cannot change a role or transfer its remaining calls. Each role gets its own context. Researchers receive only the reports their phase depends on.

| Role | Maximum calls | Output |
| --- | ---: | --- |
| Planner | 4 | An investigation plan and the first finding |
| Source researcher | 4 | A unique excerpt from the original file |
| Boundary researcher | 4 | An edge case or a regression to test |
| Implementer | 2 | A proposed patch and at most one correction |
| Reviewer | 2 | An independent decision on each patch that passes the source check |

The engine reserves a role's call and a shared call together before dispatch. A local source mismatch spends no reviewer call. The [Rattle gate](../gate/src/tasks.rt) checks the role limits. A separate build verifies the candidate after review.

The mission has 16 calls and 70 minutes in total. The ordinary command keeps its four-call budget. Use a [checked engine](DEVELOPMENT.md#reuse-a-checked-engine-in-an-isolated-checkout) built from the same revision. The private command requires the source check protocol before spending a call.

## Watch a development mission

Start `./ratchet watch` in one terminal and open the private link it prints. Leave it running. In another terminal, opt a mission into the viewer.

```sh
./ratchet develop --mission --watch-chat --file src/tasks/restart.rt \
  "Make the error for an invalid restart record explain which value is missing."
```

The page follows the newest opted-in mission in this checkout. To follow only one run, use its directory name, for example `./ratchet watch draft-example`. The link works on this computer until you stop the viewer with Ctrl+C. Closing the page or stopping the viewer leaves Hex running.

**Overview** shows the current step or the proposed change. Select **View changes** to inspect the patch. Use **Wrap lines** to read long edits on a phone. Under **Agents**, select **Report** beside a phase to open its saved evidence. The **Reports** section appears only when the mission shares its reports.

The viewer shows calls and reported tokens for each agent when the engine recorded them. Earlier runs may show a combined total for implementation, corrections and independent review. Full research also shows dependencies and concurrent work. The engine reconciles each phase with its workers before accepting a saved checkpoint.

Each attempt counts against the shared limit. If two of three calls report usage, the token count covers those two calls. An unreported count means the provider supplied no measurement. A measured zero appears as zero.

The model's review and the Rattle build have separate outcomes. With `--verify interface`, the diff remains unverified even when the interface check succeeds. A stale heartbeat means the viewer cannot confirm progress.

Choose how much to share before starting the mission.

| Option | What the local viewer can show |
| --- | --- |
| Neither flag | No snapshot for this run |
| `--watch` | Goal, selected file names, plan, usage, review note, proposed diff and verification status |
| `--watch-chat` | Everything above plus the planner's report and the two research reports |

Reports appear in phase order after the engine saves them. A parallel worker may finish first and wait for the preceding report. The viewer shows the implementer's proposed changes as a diff. It skips missing or invalid reports and limits each report to 16 KiB. Read the full receipt in `mission.json` after approval.

With `--watch-chat`, a confirmed stop or rejection may arrive between viewer updates. Before closing the temporary database, Hex allows up to four seconds to finish the current poll and read missing reports once. It checks the run ID, saved phase count and all previously shown reports. A failed read leaves the existing reports visible and the original stop reason intact. This recovery uses no model calls.

**Keep the link private.** Anyone with it on this computer can read the shared snapshot, including source excerpts that Hex quotes. The viewer reads `progress.json` from the run directory over a read-only loopback connection. It never signs into your regular workspace. You can reopen a saved snapshot after the disposable database shuts down with `./ratchet watch draft-example`, using your own draft directory name.

### Follow progress beside a chat

Choose **Show in Ratchet** in the private viewer. It opens a new tab at `http://127.0.0.1:7341/`. Sign in as an administrator if needed. Check that the port shown in the invitation matches your viewer, then choose **Show progress** within two minutes. Keep both tabs open.

The panel shows one phase and a four-call budget for focused missions, or four phases and a sixteen-call budget for full research. It also shows individual agent budgets, reported tokens, model review and Rattle checks. **Interface check only** means the Rattle proof is still pending. The panel displays what the viewer reports. Use the original build evidence to review a change.

Expand **Usage by phase** to see how much each phase contributed to the reported token total. A dash means no calls reported usage for that phase. Zero means the provider reported zero tokens. The final row combines implementation and review because they share a phase. Older missions without matching phase counters show only totals.

Only counters and predefined status values cross tabs. The goal, code, diffs, reports and private link stay in the viewer. Nothing from the panel enters chat history or the model context. Choose **Local viewer** to return to the original tab for details. **Disconnect** in either tab ends sharing. Changing missions or reloading a tab also ends the connection. Starting another mission requires a new invitation.

### How a missed match gets corrected

Suppose Hex wants to replace `return false;` in a file where it occurs twice. The [Rattle source check](../src/tasks/patch.rt) tells Hex which edit needs a unique excerpt. Hex gets one chance to include enough surrounding text to identify the right occurrence. This uses the same correction that a reviewer can request. The engine checks the replacement again and asks a fresh reviewer to judge it in context. A second failure ends the mission.

The checker matches every edit against the original files. Adjacent ranges are valid, overlapping ranges fail. The reviewer sees up to 80 characters on each side of a match. The host independently verifies the selected files and byte ranges before applying the edits. An exact match can still be the wrong change.

### Learn from rejected patches

When both the initial patch and the correction fail, Hex checks the final rejection against the recorded calls. It can distinguish two source mismatches, two reviewer objections or one of each. A private `failure.json` in the run directory holds the outcome, run ID, call counts and a digest of the selected paths and Git revision. It omits prompts, source text and feedback.

To keep the final objection for your own review, add `--save-feedback` when you start a mission.

```sh
./ratchet develop --mission --save-feedback --file src/tasks/restart.rt \
  "Explain which saved setting prevents a restart."
```

After a confirmed rejection, open `feedback.json` in the printed run directory. It contains the run ID, format version and final one-line note from the reviewer or source check. This text can quote private source code. Treat it as untrusted. Ratchet saves it only on this host with owner-only permissions. The command, viewer and future missions never display or consume the saved note. Invalid notes and notes longer than 512 UTF-8 bytes are skipped. The file cannot authorize a recheck. Without this option, the rejection note is discarded when the session closes.

If two distinct runs on the same revision and selected files fail the same way, Hex suggests a regression test and points to both records. The local search examines up to 256 directory entries. A timeout or uncertain provider response leaves no diagnosis. The suggestion never changes a rule, reruns the mission or applies a patch.

The engine binds this run to the original Codex pairing. It checks the provider, read-only tool list, step limit and pairing before each reservation. If the bridge changes after a file read, the next request stops before sending the observation to a different host. Inspect the run directory before starting a new mission.

The mission uses the same phase checkpoints as a [chat task](TASKS.md), with a single-use database that the host removes on exit. Closing the host command cancels the run. Ratchet never replays a provider request or resumes unfinished research. Model approval allows the host to try the proposed edits in the private checkout. The Rattle verdict, offline tests and your review still apply.

## Repeat verification without Codex

If cleanup failed, the original checkout changed, Docker stopped during the build or the first run checked only interfaces, use the original mission's directory name.

```sh
./ratchet develop --recheck draft-example
```

Ratchet prints this command after it saves the reviewed patch. Before closing the model session, the host checks the staged files and edit locations, builds the diff in a temporary copy of the committed revision and saves the checkpoint. Only then does it try to apply the edits in the original checkout. If someone edited that checkout during research, the run stops and leaves their changes alone.

Run the command at the same committed `HEAD`. It checks the saved goal, ordered file selection, receipt, provider count and final response. It reconstructs the literal edits from committed sources in a new private checkout and compares the diff byte for byte before running the full Rattle verdict and offline tests. It never uses the old checkout, starts a new model session or applies a change to your project.

The original run stays intact. A successful recheck gets its own branch and `PR.md`. If verification stops again, repeat the command with the **original** name. Add `--watch` or `--watch-chat` to share this attempt with the local viewer. The calls and review belong to the original mission.

The viewer shows when local patch preparation stops before verification. Once the checks start, the viewer shows the current step and keeps compiler output private in `checks.log`. It offers the retry command if the saved inputs are intact and `HEAD` still matches the mission when the run ends. A retry always starts verification from the beginning.

Only approved missions with a complete `recheck.json`, `mission.json`, `response.json` and `change.diff` can be rechecked. Older drafts without the checkpoint, ordinary proposals and interrupted model requests are ineligible. Keep these files private. The checksum detects mixed or damaged files. Anyone who can replace all four files can also replace the checksum.

## Review a result

The command prints a private directory under `build/develop/`. In that directory:

- `checkout/` contains the separate repository and its local `hex/draft-…` branch. It has no remote and starts with one snapshot of your committed tree.
- `workspace/` contains read-only inputs for the session. `response.json` records the generated answer and confirmed provider call count.
- For an approved mission, `mission.json` contains the exact goal, public task status, budget and four ordered reports. Only the last report supplies edits. The `sourceCheck` field lists the original file, line and half-open UTF-8 byte range for each edit in proposal order. Its `repaired` flag records whether a local check prompted the correction. These records may contain source text.
- `change.diff` contains the proposed changes. Read it alongside `checks.log` and the local pull request draft in `PR.md`.
- Treat generated text and compiler diagnostics as untrusted. Keep the directory private. Git ignores it in the parent repository.

By default, the host builds the candidate with the [Rattle verifier](../scripts/verify-engine) and runs the [offline engine tests](../tests/offline-engine.sh) on that executable. The candidate runs in containers without external networking. Its executable is discarded. Review the intended behavior, look for weakened contracts and add an independent regression test. A successful verdict covers the stated contracts.

On a memory-constrained host, add `--verify interface`. This exports the gate and engine interfaces and produces **an unverified draft**. It skips the engine proof, verdict and runtime tests. Have a reviewer run the full build and tests on the exact candidate before adopting it.

To inspect a candidate, set `run` to the printed directory. Review before fetching. The final commands bring the branch into the original repository without switching branches or merging.

```sh
git -C "$run/checkout" show --stat HEAD
git -C "$run/checkout" diff HEAD^ HEAD
branch=$(git -C "$run/checkout" branch --show-current)
git fetch --no-tags "$run/checkout" "refs/heads/$branch:refs/heads/$branch"
```

The command never pushes, opens a GitHub pull request, changes a tenant or installs a new engine. The regular GitHub workflows check a branch after you publish it.

### After a merge

Keep the run directory and its evidence. Fetch the latest `origin/main` and confirm that it contains the exact reviewed tip with `git merge-base --is-ancestor "$tip" origin/main`. Remove merged development and verification branches from GitHub and the integration checkout. Check each branch still points to the reviewed commit before deleting it. Leave changed or unmerged branches for review.

## What runs

The [host adapter](../runtime/develop/develop.py) starts a separate [Compose project](../runtime/develop/compose.yaml) with temporary PostgreSQL storage, an internal network and a verified Rattle engine. It pairs with the signed-in Codex CLI for this run only. It checks the provider and read-only file permissions before sending a chat request or starting a mission. There is no local model fallback.

Hex can list, read and search the selected copies. Each read shows up to 8,192 Unicode characters. A longer file includes the number of the next page. Hex can request it with the same path and `"page":"2"`, for example. Each page uses one tool step. With four model calls, Hex can read at most three pages before its final answer. For a long module, name the function in the task so Hex can use search to locate it.

Hex returns literal replacements and a proposed commit message. The host rejects ambiguous matches, overlapping edits and out-of-scope paths. It checks the checkout and original revision again before committing. The model cannot select commands, change the verifier or write to the source repository. The Python adapter, Git, Docker and Codex are outside Rattle's proof.

If the model disconnects or times out, inspect the run directory before retrying. The provider may already have counted the call. Failed checks leave the diff for inspection without a successful draft. Start a new run after a change to the original `HEAD`. Each run is independent.
