# Developing Ratchet with Rattle

Run commands from the repository root. Start with the [local setup](../README.md#quick-start). Node.js 22.7+, npm and Python 3.10+ run the test suite. A local Go installation speeds up runner builds. Without Go, the build uses a container.

See [the local agent comparison](AGENT_TASKS.md#reproduce) to run Ratchet and Ouroboros against the same model and file fixtures. CI checks the scorer without downloading weights.

## Build and test

```sh
./ratchet build
./ratchet up
node tests/checks.mjs
./ratchet test
./ratchet prove
```

The [setup script](../scripts/setup) fetches a [pinned Rattle revision](https://github.com/anthropics/rattle/tree/3237c1496bb7566637d2bacf51c67d8c984d4e56) and verifies SHA-256 digests of the [compiler distribution](https://github.com/suryarajendhran/rattle-builds). Each engine build checks [gate](../gate/src/lib.rt), builds the engine theorem, and generates the executable with a Rattle verdict. The script has no fallback if verification fails. This applies to test and patch review builds too. The first run downloads about 547 MiB of checked artifacts. The unpacked proof inputs occupy about 2.8 GiB under `build/proofkit`. Use `./ratchet prove` for the decision rules alone. Run `tests/gate.sh` to check deliberately broken implementations in temporary copies. Each must fail its named proof obligation. Mutations cover consent, custom tool access, read limits, native dispatch, excluded rows, integer overflow, strict and inclusive ranges and empty, missing or ambiguous edit excerpts. Two checks enforce the retry and final-answer budgets. Three more cover stale changes, oversized skills and missing records. Treat the [Rattle toolchain](https://github.com/anthropics/rattle#security-considerations) as experimental.

After compiling the engine, `./ratchet test` runs [negative runner protocol checks](../tests/runner_frames.py) in a disposable `python:3.12-slim` container without external networking. The settings and runner peers there provide test responses only. No proof or execution can succeed in that suite. The following integration suite starts the real runner for theorems, verdicts and execution.

With Go installed, `node tests/checks.mjs` also tests the [runner request parser](../runtime/runner/request.go). At `bc2ecfc`, decoding a request directly into a Go struct accepted duplicate fields, so the last mode or source could replace the first one. A null value could erase a supplied review pin. The [runner integration test](../tests/runner_review.py) first verifies two distinct programs. It then requires the runner to close malformed requests before returning even a cached verdict. The test repeats both accepted executions afterwards.

The [runner](../runtime/runner) needs the same proof kit as the engine. Compose mounts `build/proofkit` read-only. For Kubernetes, use the [bundled image](../deploy/README.md#build-the-images). Keep the compiler and checked inputs together when upgrading Rattle.

The [script regression](../tests/integration.mjs) verifies and runs a program, changes its return value to violate a postcondition and requires the named proof failure. It then runs the original program again. The [tool regression](../tests/custom.mjs) checks that the model receives a failed goal and can repair the implementation while keeping the contract. It also tries to drop the contract after a malformed response, weaken the postcondition and bypass the helper. The schedule regression checks that a retry cannot remove `#[total]`.

The [incomplete draft tests](../tests/drafts.mjs) drive both generators through the local relay. They check missing fields, a missing final brace, an open Markdown fence, a truncated source string, duplicate keys and a non-string script. No rejected draft may create a plan. The recovery case first supplies incomplete metadata, then a complete program with a false postcondition, then a corrected body under that same contract. It requires the real theorem diagnostic, verified output and a digest before cancelling the draft.

Integration tests use a running Compose database, a new namespace, disposable containers and temporary workspaces. Never point them at production data. The default suite uses a scripted operator. Additional tests are opt-in.

| Command | Coverage |
| --- | --- |
| `RATCHET_COMPARE_OUROBOROS=/path/to/checkout ./ratchet test` | [Pinned preflight comparison](PREFLIGHT.md) using the isolated runner and Python 3.10+ |
| `RATCHET_TEST_MUSE=1 ./ratchet test` | Local fake streaming server, tool calls, malformed output and finalization |
| `RATCHET_TEST_COMPUTER=1 ./ratchet test` | Offline Chromium adapter, tenant checks, confirmation and redaction |
| `RATCHET_TEST_CRON=1 ./ratchet test` | Wall-clock scheduling |
| `RATCHET_TEST_MLX=1 ./ratchet test` | Real model, file read and usage on a [running MLX server](../tests/MLX.md) |

Use `./ratchet logs` for service logs. The CLI runs with administrator privileges. Set `RATCHET_TENANT` explicitly before running a command for another tenant. Never publish raw state or test artifacts.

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
4. Review `build/review-PATCH_ID/change.diff`. The proposed test is text. Inspect it before deciding how to test the change. The review command never installs the candidate.

The API checks that the original fragment is unique and the stored base still matches. Recent proposals remain visible in settings. Creating a skill instead produces editable instructions.

## Working on the UI

Edit [the strict TypeScript sources](../frontend). `scripts/web` installs the locked compiler on the first build or when its lockfile changes. It emits ES modules directly into `web/`. Generated JavaScript stays out of Git. Build, startup, repository checks and integration tests run this step automatically. Use `npm --prefix frontend run check` for a type check alone.

`node tests/checks.mjs` runs the [frontend unit tests](../tests/frontend.mjs), the offline scoring tests in `tests/live` and static file checks. `node tests/browser.mjs` runs a deterministic Playwright suite with a simulated API. Chromium reports which regions of the emitted JavaScript executed. The suite takes the union across navigations and requires at least 85% of all application source characters. This metric covers browser JavaScript only. The integration suite checks Rattle proofs and actual execution separately.

The browser suite opens Rattle snippets at 320 and 1280 pixels, checks that the editor preserves the chat draft and verifies that no script request leaves the browser until the user asks for a check. It measures the new chat buttons against the visible feed at 320×550 and 320×680 for every shipped locale. The Russian example goes through failure, diagnosis, correction and verification. The live UI tests repeat the repair and chat-to-editor paths with the actual runner.

English labels are the translation keys. Use literal `tr('...')` calls and update each of the 15 catalogs in `web/locales/`. Keep the Kubernetes file list in sync. Run `node tests/checks.mjs` before committing.

For browser tests install Playwright in the ignored toolchain directory with `npm install --prefix .toolchain/ui playwright@1.56.1`. Install Chrome or set `RATCHET_TEST_CHROME` to a compatible Chromium executable. Run `RATCHET_TEST_UI=1 ./ratchet test` for mobile verification, tool approval and preview against the Rattle engine with a scripted model. Add `RATCHET_TEST_MLX=1` to exercise the full composer against a running MLX server.

## Change discipline

Keep one behavior change per commit. Include a regression test, update affected guides and use a concise English subject. Keep local secrets, model weights, database files and generated artifacts out of Git.
