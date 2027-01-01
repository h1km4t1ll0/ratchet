# Developing Ratchet with Rattle

Run commands from the repository root. Start with the [local setup](../README.md#quick-start). Node.js 22.7+, npm and Python 3.10+ run the test suite. A local Go installation speeds up runner builds. Without Go, the build uses a container.

See [the local agent comparison](AGENT_TASKS.md#reproduce) to replay both agents against the same model and file fixtures. CI checks the scorer without downloading weights.

## Reproduce the engine proof

The [Rattle proofs workflow](../.github/workflows/proofs.yml) runs on pushes and pull requests. It uses a fresh Linux runner with no restored proof cache. Rattle records the inputs to each new theorem so a later step can detect changes. The build generates the theorem and checks the executable verdict in the same temporary directory.

```sh
scripts/compile
sh tests/compare-repair.sh
sh tests/offline-engine.sh
tests/gate.sh --smoke
scripts/runner
sh tests/runner-review.sh
```

The repair test runs the resulting binary offline. It accepts a repair that preserves the contract and blocks a weakened postcondition. The gate test proves the original rules and checks that changing the source invalidates the old theorem. It then tries broken implementations in separate copies. These include skipping consent, accepting a failed verdict, resuming an active task and reading past the last page. Each must fail on its own named proof obligation. A syntax error or a crashed compiler fails the test.

`node tests/checks.mjs` requires a rejection case for every public gate function. It checks that each edit changes one line of the intended body and preserves the specification. Only the full `tests/gate.sh` run asks Rattle to reject every edit. For self-improvement, the mutations test each rule against inputs such as a tie with either baseline or a lost pass. The [evaluation loop](../src/evolve.rt) still has to pair results for the same example across rounds.

The final two commands build the isolated Hex runner and exercise its [review protocol](../tests/runner_review.py) on a private loopback. A false postcondition must produce a named proof failure with no executable receipt or program output. The suite also checks two real verdicts, a mismatch between approved and actual executables, and reuse of the approved programs after rejection.

The [report output contract](../gate/src/reports.rt) allows a script to proceed without visible text only for a synthetic transform probe or a pending model step. The [dispatcher](../src/hex.rt) classifies the execution mode and checks for non-whitespace text at runtime. Reading a file or a note can supply input without producing output. The [schedule tests](../tests/integration/jobs.mjs) exercise this distinction with a verified executable.

The Actions summary records the Ratchet and Rattle revisions followed by the compiler and engine SHA-256 digests. It covers the engine built for that run. Generated Hex programs get separate verdicts at runtime. Select **Run workflow** and **Run every gate mutation** to run the full suite, or run `tests/gate.sh` locally.

### Reuse a checked engine in an isolated checkout

After a successful push or manual run, **Rattle proofs** keeps the tested Linux amd64 executable for seven days. Pick a trusted push in this repository. Check the commit and executable hash in the job summary. The artifact includes both revisions, checksums and license notices. CI compares the executable with the original verdict output after testing.

In a separate checkout of the exact source revision, set `run` to that successful workflow run ID. Use an empty build directory. This does not update a running installation.

```sh
sha=$(git rev-parse HEAD)
gh run download "$run" -n "ratchet-linux-amd64-$sha" -D build/checked-engine
(cd build/checked-engine && test "$(cat revision)" = "$sha" && shasum -a 256 -c SHA256SUMS)
```

Compare the SHA-256 of `build/checked-engine/ratchet` with the job summary before use. The bundled checksums alone cannot establish provenance. After checking, run `mkdir -p build/runtime` and `install -m 0555 build/checked-engine/ratchet build/runtime/ratchet`. Each new candidate still needs its own proof and offline tests.

## Build and test

Run `./ratchet prove` on a fresh checkout to check the bundled gate with Rattle. It downloads missing proof inputs and writes build artifacts without creating a workspace, tenant directories or `.env`. It rejects extra arguments. A green gate check covers neither an arbitrary source file nor the engine executable.

```sh
./ratchet build
./ratchet up
node tests/checks.mjs
./ratchet test
./ratchet prove
```

The [setup script](../scripts/setup) fetches a [pinned Rattle revision](https://github.com/anthropics/rattle/tree/3237c1496bb7566637d2bacf51c67d8c984d4e56) and verifies SHA-256 digests of the [compiler distribution](https://github.com/suryarajendhran/rattle-builds). Each engine build checks [gate](../gate/src/lib.rt), builds the engine theorem, and generates the executable with a Rattle verdict. The script has no fallback if verification fails. This applies to test and patch review builds too. The first run downloads about 547 MiB of checked artifacts. The unpacked proof inputs occupy about 2.8 GiB under `build/proofkit`. Run `tests/gate.sh` to check deliberately broken implementations in temporary copies. Each must fail its named proof obligation. Mutations cover consent, custom tool access, read limits, native dispatch, excluded rows, integer overflow, strict and inclusive ranges and empty, missing or ambiguous edit excerpts. Two checks enforce the retry and final-answer budgets. Three more cover stale changes, oversized skills and missing records. Treat the [Rattle toolchain](https://github.com/anthropics/rattle#security-considerations) as experimental.

Both CI and `./ratchet test` run the [offline engine suite](../tests/offline-engine.sh) against the binary produced by Rattle. Each group gets a fresh container without external networking. Test peers supply the runner, database, model and bridge responses. The separate runner review compiles and executes Hex programs.

- [Runner replies](../tests/runner_frames.py), [repair limits](../tests/output_limits.py) and [saved tools and schedules](../tests/saved_programs.py) exercise malformed messages, failed writes and changed executable identities.
- [Workspace reads](../tests/read_pages.py) check Unicode page boundaries, native and JSON requests, repeated lookups and whole-file counts. Rattle proves the page range against the supplied last page. The engine counts Unicode scalars, slices the file and keeps the original 64 KiB limit.
- [Development missions](../tests/develop_mission.py) run the Rattle command with a scripted two-slot Codex bridge. They check out-of-order research, correction, approval and rejection. The `mission_release` contract requires a matching, complete, approved run with exactly four reports. The engine validates the ordered chat records and the host compares the count with provider usage.
- [Background tasks](../tests/background_tasks.py) start the HTTP server, interrupt a phase and check the last durable checkpoint after restart. They also cover stale tabs and independent tenants.
- [Automatic restart](../tests/task_restart.py) kills and restarts the server with a committed checkpoint, an uncertain request and a previously approved answer. It checks opt-in, competing writes, changed settings, provider call counts and late Codex pairing.
- [Task budgets](../tests/task_budget.py) exercise shared call limits, delegation and rejected reservations. [Checkpoint tests](../tests/task_checkpoint.py) interrupt a phase after its reply is saved and check partial token reporting across restarts.
- [Phase dependencies](../tests/task_dependencies.py) check the exact inputs sent to each phase, including after a restart. They cover unrelated chat messages, malformed plans, missing evidence and eleven long reports sharing a single final review.
- [Paired phases](../tests/task_parallel.py) hold two provider connections open, complete them out of order and restart the engine with a saved report. The [Codex bridge tests](../tests/codex_bridge.py) repeat the overlap check with a scripted host.
- [Final review](../tests/task_review.py) scripts an incorrect count, one correction and a second check. It covers malformed verdicts, a second objection, an exhausted budget, cancellation, stale keys and restarts on both sides of publication.
- [PostgreSQL task revisions](../tests/receipts/task-revisions.sql) and [approved answers](../tests/receipts/task-finish.sql) run in a disposable PostgreSQL 16 cluster with no network. A trigger fails the last event to check that the database rolls back the entire publication. The [request replay](../tests/receipts/task-packet.sql) sends the exact bytes captured from each engine scenario twice and checks for one copy of each chat event.
- [Chat cancellation](../tests/stream_stop.py) pauses a streamed response inside a UTF-8 character. Stop must release the workspace while the provider is still waiting. Without cancellation, the full answer must arrive from a single request.
- [MCP transport](../tests/mcp_client.py) exercises discovery, pagination, event streams and failed calls. [Native model calls](../tests/mcp_native.py) verify that denied and uncertain invocations end the turn without retrying.

The [test launcher](../tests/launch-engine.sh) clears MCP and plugin connections for Compose integration tests, receipt tests and live benchmarks, even when the host or project `.env` defines them. The benchmark can still reach its designated model proxy. MCP tests supply their own loopback server.

With Go installed, `node tests/checks.mjs` also tests the [runner request parser](../runtime/runner/request.go). At `bc2ecfc`, decoding a request directly into a Go struct accepted duplicate fields, so the last mode or source could replace the first one. A null value could erase a supplied review pin. The [runner integration test](../tests/runner_review.py) first verifies two distinct programs. It then requires the runner to close malformed requests before returning even a cached verdict. The test repeats both accepted executions afterwards.

The [runner](../runtime/runner) needs the same proof kit as the engine. Compose mounts `build/proofkit` read-only. For Kubernetes, use the [bundled image](../deploy/README.md#build-the-images). Keep the compiler and checked inputs together when upgrading Rattle.

The [script regression](../tests/integration.mjs) verifies and runs a program, changes its return value to violate a postcondition and requires the named proof failure. It then runs the original program again. The [tool regression](../tests/custom.mjs) checks that the model receives a failed goal and can repair the implementation while keeping the contract. It also tries to drop the contract after a malformed response, weaken the postcondition and bypass the helper. The schedule regression checks that a retry cannot remove `#[total]`.

The [incomplete draft tests](../tests/drafts.mjs) drive both generators through the local relay. They check missing fields, a missing final brace, an open Markdown fence, a truncated source string, duplicate keys and a non-string script. No rejected draft may create a plan. The recovery case first supplies incomplete metadata, then a complete program with a false postcondition, then a corrected body under that same contract. It requires the real theorem diagnostic, verified output and a digest before cancelling the draft.

[Count regressions](../tests/measure.mjs) exercise mixed scripts, combining marks, line endings, invisible separators, embedded NUL, the 255 to 256 byte boundary and contradictory units. The [count implementation](../src/measure.rt) uses separate reference algorithms. The [gate](../gate/src/lib.rt) proves the decimal, equality and length requirements given the supplied facts. The reference algorithms and request interpretation are outside that mathematical claim.

The [negative protocol suite](../tests/runner_frames.py) counts actual runner submissions against synthetic peers. Only the same source with a previous theorem compiler diagnostic in the same generation request can skip a build. A timeout, abnormal exit or verdict failure receives no such treatment. Skipping a build never supplies a successful receipt or an extra turn.

An interrupted connection or malformed runner reply ends the draft without asking the model for another implementation. A complete compiler diagnostic can still start a repair attempt. Ratchet checks the JSON format, the presence of a trailing newline and the shape of diagnostic frames at runtime. The Rattle gate checks the parsed verdict and stream flags.

Integration tests use a running Compose database, a new namespace, disposable containers and temporary workspaces. Never point them at production data. The default suite uses a scripted operator. Additional tests are opt-in.

| Command | Coverage |
| --- | --- |
| `RATCHET_COMPARE_REFERENCE=/path/to/checkout ./ratchet test` | [Pinned preflight comparison](PREFLIGHT.md) using the isolated runner and Python 3.10+ |
| `RATCHET_TEST_LOCAL_COUNTS=1 ./ratchet test` | [Eight real tool generation tasks](../tests/live/counts.mjs) with local Qwen3.5-0.8B on loopback. Start [llama.cpp](AGENT_TASKS.md#reproduce) first. The default port is 19875. Set `BENCH_MODEL_PORT` to change it. |
| `RATCHET_TEST_MUSE=1 ./ratchet test` | Local fake streaming server, tool calls, malformed output and finalization |
| `RATCHET_TEST_COMPUTER=1 ./ratchet test` | Offline Chromium adapter, tenant checks, confirmation and redaction |
| `sh tests/receipts/run.sh` | [Task recovery](SCHEDULE_RECOVERY.md) with an isolated temporary database and real engine restarts after a build |
| `RATCHET_TEST_CRON=1 ./ratchet test` | Wall-clock scheduling |
| `RATCHET_TEST_MLX=1 ./ratchet test` | Real model, file read and usage on a [running MLX server](../tests/MLX.md) |

Use `./ratchet logs` for service logs. The CLI runs with administrator privileges. Set `RATCHET_TENANT` explicitly before running a command for another tenant. Never publish raw state or test artifacts.

## Compare a repair

In **Verify Rattle code**, choose **Try a bug** and **Compare fixes**. Both candidates start with the same failing helper. You can compare them without connecting a model or starting the runner.

<img src="repair-comparison.png" width="476" alt="Ratchet accepts the body edit for verification and blocks the replacement of the postcondition with result equals result.">

A verdict binds an executable to the specification it was checked against. A new verdict alone cannot tell you whether the specification changed. During an automatic repair, the engine keeps the first contract-bearing source across retries. The model cannot replace it by passing a new baseline. Hex screens the first generated tool or schedule before preview, even if the answer is missing metadata. It repeats this check on trials and installation of pending tools and before creating or editing a scheduled job. The [first-draft tests](../tests/drafts.mjs) exercise this path without manual examples or a browser.

A generated helper must be total and state a direct equation of the form `ensures { result ≡ expression }`. The right side must be independent of `result`. Simple names, literals and prefix applications are accepted. Group compound expressions in parentheses. A precondition, missing equation, self-reference, ambiguous body or trailing disjunction blocks the draft. The generator cannot discard the failed requirement and start over within the same request. A valid equation with an incorrect body still goes through the normal automatic repair loop.

[Output checks](HELPER_OUTPUT.md) also reject a well-specified helper if the caller ignores it. The offline comparator includes this check. Only a real tool preview can supply evidence of a repeatable result on a different input. Keep the two separate when testing a repair.

The rule applies to helpers in generated drafts and at those persistence boundaries. Simple entry-only scripts still require the regular proof pipeline. Standalone source inspection can verify a weak specification for diagnosis. An independent equation can itself specify the wrong behavior. Neither the source check nor a proof establishes agreement with every natural-language request.

`./ratchet compare-repair ORIGINAL.rt CANDIDATE.rt` calls the same [source check](../src/repair.rt) on two regular UTF-8 files of up to 16 KiB each. With a built engine and the base image cached, the comparison works offline. The wrapper mounts private copies read-only and runs the engine without networking. It does not initialize a tenant. The admin API operation `compareRepair` takes `base` and `script`. Both interfaces are read-only and never build, execute or approve either candidate. Manual comparisons cannot update an automatic repair.

| Result | CLI exit | Interpretation |
| --- | --- | --- |
| `body` | 0 | Only eligible helper bodies changed. The new program still needs theorem and verdict. |
| `unchanged` | 0 | The matching sources pass the structural check and contain a recognized contract marker. |
| `blocked` | nonzero | A fixed region changed or the check could not isolate the helper bodies safely. |
| `unconstrained` | nonzero | The original contains no recognized contract marker. |

This conservative source comparison preserves signatures, clauses, entry points and other fixed bytes. It can block equivalent rewrites, including formatting changes. A marker alone says nothing about the strength of the requirement. Invalid inputs return errors. Run [the CLI tests](../tests/compare-repair.sh) with `sh tests/compare-repair.sh` after compiling. The [integration test](../tests/integration.mjs) asks Rattle to prove the weakened example independently, then checks that its digest cannot authorize a change to the original requirement.

### What a contract export shows

Run `sh tests/repair-contracts.sh` after `scripts/compile`. The [experiment](../tests/repair-contracts.sh) exports each [example](../examples/repair) twice from the same crate and source path. The second pass changes only the visibility of `empty` to `pub`. It compares the bytes of both the main export and the accompanying records.

| Visibility | Original | Fixed body | Weakened clause |
| --- | --- | --- | --- |
| `fn empty` | `35a2dbef7098` | `35a2dbef7098` | `35a2dbef7098` |
| `pub fn empty` | `c8f46ab10baa` | `c8f46ab10baa` | `ba57ca362bcb` |

These are abbreviated SHA-256 digests of the **contract exports** on Rattle `3237c1496bb7566637d2bacf51c67d8c984d4e56`. The records showed the same equality pattern. The public control distinguishes a change in the requirement from a change in the body. The private exports are byte-identical across all three versions. This explains why Ratchet also compares the private helper in the original source. Rattle still checks the private helper during proof. None of the export digests identifies an executable or authorizes execution.

### Try an independent input

The three examples print `empty(0)`. The fixed and weakened programs both print `true` for zero. In separate copies change only that call to `empty(7)` and use **Test run** for each copy. Each changed program requires its own proof. The requirement “true exactly for zero” gives an expected answer of `false` for seven. The fixed helper produces `false`. The weakened helper still produces `true`. The integration suite checks these outputs independently of the source comparison. No changed program inherits a previous verdict.

## Inspect an instruction evaluation

After `./ratchet evolve`, inspect the latest decision without printing prompts, answers or provider settings.

```sh
./ratchet state | jq '{decision: (.evaluations[-1] | {time, verdict, reason}), report: (.report[0] | {time, results: [.results[]? | {holdout, ok, trialOk, repeat}]})}'
```

Compare timestamps before pairing a decision with a report. A later evaluation can refresh the report without producing a new decision. `ok` and `trialOk` describe the baseline and candidate. Each row's `repeat` contains the second round's flags, a confirmed gain flag and a regression flag. It is null if the comparison ended after one round.

| Reason | What happened |
| --- | --- |
| `no_gain` | The first candidate score did not improve. |
| `unconfirmed_gain` | The gain did not repeat on the same example. |
| `regression` | At least one baseline pass was lost. This takes precedence over gains. |
| `confirmed_gain` | A gain repeated and the candidate passed both rounds. |

## Review a code proposal

1. In a separate tenant, select a trusted local API, MLX or Operator and enable the proposal tool. Alternatively request a change under Settings. The selected provider receives the complete module. Verify the destination of your local API before enabling the tool. A model-initiated proposal always prompts for approval, including in Full access.
2. In chat try `/propose memory Explain how pinned notes affect ranking`. Supported modules are `agent`, `memory`, `jobs`, `api` and `evolve`.
3. Inspect the literal replacement and proposed regression test. Run `./ratchet review PATCH_ID` with the numeric ID. This exports a source copy, shows the diff, builds it with networking disabled and checks the decision contracts.
4. Review `build/review-PATCH_ID/change.diff`. Each review stages a fresh copy of the local Rattle source tree, including nested modules. Staging skips symbolic links and files outside the Rattle sources. The proposed test is text. Inspect it before deciding how to test the change. The review command never installs the candidate.

The API checks that the original fragment is unique and the stored base still matches. Recent proposals remain visible in settings. Creating a skill instead produces editable instructions.

## Moving code

Keep authored source files within 500 lines. Group code by the decision and state it owns. The [layout checks](../tests/structure.mjs) apply to the engine, applications, scripts and tests. Recorded JSON evidence, translations, documentation and generated browser output do not count toward this limit.

Keep [browser scenarios](../tests/browser), [frontend units](../tests/frontend), [engine integration scenarios](../tests/integration) and [local provider protocol tests](../tests/muse) under their suite entry points. Run the entry point to keep setup, execution order and cleanup intact. The repository checks use the locked TypeScript compiler to catch missing local imports and undefined names in optional scenarios before a cold proof run.

The [Ratchet structure skill](../.agents/skills/ratchet-structure/SKILL.md) lists the module owners and verification steps for a move.

## Working on the UI

Edit [the strict TypeScript sources](../frontend). `scripts/web` installs the locked compiler on the first build or when its lockfile changes. It emits ES modules directly into `web/`. Generated JavaScript stays out of Git. Build, startup, repository checks and integration tests run this step automatically. Use `npm --prefix frontend run check` for a type check alone.

[app.ts](../frontend/app.ts) connects the screens and owns navigation state. Place account, settings and navigation behavior in [app/](../frontend/app), conversations and skill editing in [chat/](../frontend/chat), and proof inspection, draft review and schedules in [hex/](../frontend/hex). The shared [workspace interface](../frontend/app/workspace.d.ts) reads the current user, chat and messages on demand. A conversation may have changed by the time an asynchronous action finishes.

Compose takes a snapshot of the public files when the web container starts. [The staging script](../scripts/compose-web) copies the paths in [kustomization.yaml](../kustomization.yaml) into an empty in-memory directory before nginx starts. Retired modules and local scratch files stay in the checkout. For an existing installation with this configuration, run `scripts/web && docker compose restart web` after frontend edits. Use `./ratchet up` when the Compose configuration changes.

Put styles in [web/styles/](../web/styles) and preserve stylesheet order in [index.html](../web/index.html). List the emitted JavaScript path for each runtime module in [kustomization.yaml](../kustomization.yaml). Type-only declarations belong in `.d.ts` files.

Each browser folder has a read-only volume in [the deployment](../deploy/ratchet.yaml). The two locale ConfigMaps share one projected volume. List each catalog exactly once, in either group, to preserve its `/locales/` path. Keep each ConfigMap within 1 MiB of source bytes, including binary assets. The asset checks enforce this limit even when `kubectl kustomize .` renders successfully. Use [server-side apply](../deploy/README.md) for deployment.

`node tests/checks.mjs` runs the [frontend unit tests](../tests/frontend.mjs), the offline scoring tests in `tests/live` and static file checks. `node tests/browser.mjs` runs a deterministic Playwright suite with a simulated API. Chromium reports which regions of the emitted JavaScript executed. The suite takes the union across navigations and requires at least 85% of all application source characters. This metric covers browser JavaScript only. The integration suite checks Rattle proofs and actual execution separately.

The browser suite opens Rattle snippets at 320 and 1280 pixels, checks that the editor preserves the chat draft and verifies that no script request leaves the browser until the user asks for a check. It measures the new chat buttons against the visible feed at 320×550 and 320×680 for every shipped locale. The Russian example goes through failure, diagnosis, correction and verification. The live UI tests repeat the repair and chat-to-editor paths with the actual runner.

English labels are the translation keys. Use literal `tr('...')` calls and update each of the 15 catalogs in `web/locales/`. Keep the Kubernetes file list in sync. Run `node tests/checks.mjs` before committing.

For browser tests install Playwright in the ignored toolchain directory with `npm install --prefix .toolchain/ui playwright@1.56.1`. Install Chrome or set `RATCHET_TEST_CHROME` to a compatible Chromium executable. Run `RATCHET_TEST_UI=1 ./ratchet test` for mobile verification, tool approval and preview against the Rattle engine with a scripted model. Add `RATCHET_TEST_MLX=1` to exercise the full composer against a running MLX server.

## Change discipline

Keep one behavior change per commit. Include a regression test, update affected guides and use a concise English subject. Keep local secrets, model weights, database files and generated artifacts out of Git.
