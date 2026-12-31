# Compare two agents on matched file tasks

[Print the plan](../benchmarks/bench.py) to see the exact model, reference revision, prompts and starting file hashes. The campaign manifest records the Ratchet revision. The reference agent's name and Git revision come from the [public repository pin](../tests/live/reference.json). The current plan covers single-turn file work. It does not measure browser control, long-running autonomy or self-modification.

## Check the protocol without a provider

Run from the checkout root on Linux or macOS with Python 3.10 or later.

```sh
python3 -I -B benchmarks/bench.py plan
python3 -I -B tests/test_benchmark.py
```

The [tests](../tests/test_benchmark.py) check all 30 inputs against the existing file grader, feed both driver formats to the independent checker and exercise timeouts, tampering, retry accounting and campaign comparisons. All test transcripts are synthetic. A successful test suite provides no performance score. With no model and no recorded matched logs, the result stays unmeasured.

## Run a campaign

Use the [isolated setup instructions](AGENT_TASKS.md#reproduce) for a clean Linux x86-64 checkout, dedicated Compose project and database, built Ratchet engine, local model server, verified reference checkout and its Python dependencies. Use only a disposable test installation with synthetic inputs. Prepare **both** drivers before starting. Export absolute paths for `REFERENCE_REPO` and `REFERENCE_SITE`. Leave the model listening on loopback port 19875 or set `BENCH_MODEL_PORT` to a local port number.

The declared configuration uses llama.cpp b13517, Qwen3.5-0.8B Q4_K_M, a 65,536-token context, reasoning off and one parallel slot. Run the same server on the same machine with the same thread count for both agents. Set a short public host label and the actual server thread count below. The operator must verify the model file, server settings and binary build. The relay checks the model alias but cannot attest to the weights loaded behind it.

```sh
python3 -I -B benchmarks/bench.py new build/pair-a --source live --host lab-cpu --threads 4
python3 -I -B benchmarks/bench.py run build/pair-a --through 1
python3 -I -B benchmarks/bench.py report build/pair-a --markdown
python3 -I -B benchmarks/bench.py run build/pair-a
python3 -I -B benchmarks/bench.py report build/pair-a > build/pair-a.json
python3 -I -B benchmarks/bench.py report build/pair-a --markdown > build/pair-a.md
```

The first invocation of `run` above executes both sides of pair 1. The next continues in [frozen order](../tests/live/comparison.py). Each of the 15 prompts appears once with original inputs and once with changed inputs. For each prompt the first agent switches on the second input. Every invocation uses a fresh workspace. Twelve inputs request read-only work, eighteen allow edits. Both agents must preserve every protected file. The drivers expose different tool sets and keep their own system prompts. The reference driver uses a direct task with its light runtime, outside the desktop application.

The [relay](../tests/live/model.mjs) forwards at most six completion calls, including errors, with temperature zero, seed 42 and up to 512 output tokens each. The [deadline](../tests/live/matched.sh) gives either driver 600 seconds including startup and final reads. Container setup and teardown are outside the deadline. The [runner](../benchmarks/campaign.py) records the local engine hash, checkout revision, driver digest, turn identity, process exit, log hashes and host timestamps. It checks out no external code. Only `run` starts the existing drivers.

Keep the output directory private. Raw logs can contain model-generated text and diagnostics. Write reports outside the campaign directory. Each turn gets one slot. A driver error stops the batch after recording the failed turn. Check the logs and resolve the environment problem before resuming. It will skip all sealed turns, including failures. Keep interrupted or corrupted campaigns for diagnosis and start a fresh directory. Do not select the best of repeated trials.

## Import matched evidence offline

Use the original outputs of [matched invocations](AGENT_TASKS.md#frozen-30-input-comparison-plan). Keep stdout and stderr separate and record the actual process exit immediately for each. Older unmatched summaries lack trial identity and are ineligible. Run the following in a checkout with the same benchmark drivers. Set the revision and binary hash from the measurement record. The example uses pair 19, the changed invoice input.

```sh
python3 -I -B benchmarks/bench.py new build/imported --source import --host lab-cpu --threads 4 \
  --ratchet-revision "$RECORDED_REVISION" --engine-sha256 "$RECORDED_ENGINE_SHA256"
python3 -I -B benchmarks/bench.py import build/imported --pair 19 --agent ratchet \
  --stdout 19-ratchet.log --stderr 19-ratchet.events --exit "$RATCHET_EXIT"
python3 -I -B benchmarks/bench.py import build/imported --pair 19 --agent reference \
  --stdout 19-reference.log --stderr 19-reference.events --exit "$REFERENCE_EXIT"
python3 -I -B benchmarks/bench.py report build/imported --markdown
```

Repeat the import for each scheduled slot. Either the reference package name printed by `plan` or `reference` selects that driver. The importer validates the trial markers and evidence on a successful process exit. A nonzero process exit always records a driver error, even if a provisional score was printed. Input files are limited to 2 MiB each. Imported metadata and actual run order remain operator declarations. A matching digest detects inconsistent evidence, but cannot prove who produced a transcript.

## Read the report

- **Outcome.** The [checker](../benchmarks/scoring.py) rebuilds the synthetic workspace in memory from the known original bytes and recorded changes. It verifies both hash maps. The [independent oracle](../benchmarks/outcomes.py) computes expected answers and edits from the inputs, including policy thresholds, CSV order, UTF-8 bytes and preserved formatting. It ignores the drivers' declared grades. A pass requires the expected files, all literal answer requirements and a regular final response. Free-form confirmations are checked for presence only. A nonfinal turn can have correct bytes and still fail. Ratchet must complete without its incomplete-answer fallback. The pinned reference driver must report a `final_message` reason with nonempty text.
- **Evidence.** Trace-confirmed passes additionally require the [projected calls](../tests/live/evidence.py) to support the requested steps, including readback when requested. An unknown trace cannot verify a pass. A reported tool recovery is a settled failure followed by a successful call to the same named tool and known path. It cannot establish why the retry worked or whether the output was correct.
- **Failures.** Each side retains 30 scheduled inputs in its denominator. Missing, invalid, interrupted, over-budget, timed-out, crashed and unrecordable workspace turns earn no pass and stay outside the graded pairs. A pair with either side ungraded stays separate from all four paired outcomes. Inspect the JSON turn list before drawing conclusions.
- **Cost.** The JSON report includes forwarded calls, provider-reported tokens, meter coverage and driver-reported durations. These durations use each driver's own instrumentation. An incomplete usage sequence leaves the turn total unknown. Zero counts only when measured. The campaign token total needs complete usage on all 30 turns. To estimate a flat charge, pass `--usd-per-million` and your uniform decimal rate to `report`. No rate means no dollar estimate. The relay exposes total tokens only. It cannot reconstruct separate input and output prices, cached-token rates, electricity or actual invoices.

## Check fixes against regressions

Repeat the entire campaign in a fresh directory. Preserve the plan, drivers, host, model, thread count and collection method. A Ratchet revision and engine hash may change between campaigns.

```sh
python3 -I -B benchmarks/bench.py diff build/pair-a build/pair-b
```

The output lists pair numbers for each agent separately. A failure followed by a pass counts as a fix. A pass followed by a failure counts as a regression. If either measurement is ungraded, the transition stays ungraded. This measures a change in observed outcomes. Repeated trials are needed to distinguish a durable improvement from run-to-run variation.
