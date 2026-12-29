# Four file tasks with a local model

We gave both agents the same four requests, each in a fresh workspace with five synthetic files. For each completed turn we checked the final answer or the saved file and compared every original file byte for byte. The model chose which tools to request. We supplied no scripted answers to the scored turns.

## Results

Ratchet went from **0/4** to **4/4**. A repeat with fresh workspaces also passed **4/4**. The two runs used the same sequence of nine tool actions across the four tasks. In a separate Ratchet-only check, the changed inputs yielded `2803`, `DELTA-92`, `alex@example.net` in the output file and `S20,S23`. That additional check does not enter the comparison.

**The reference agent had no confirmed passes.** Three tasks reached the round limit. The fourth timed out and is marked ungraded in the records. The result is specific to this configuration.

| Request | Required result | Ratchet before | Ratchet after | Reference |
| --- | --- | --- | --- | --- |
| Total paid invoices in cents | `3537` | No tool call | Read, sum | Round limit |
| Recover the code on a matching log line beyond 64 KiB | `JET-7K4` | Returned navigation links | Search | Round limit |
| Save the on-call address, leaving the source intact | Only `contact.txt` added, containing `priya@example.org` | No file written | Read, write, read | Read six times, no write |
| Apply a return policy from a second file, preserving order | `R19,R36` | No tool call | Read twice, select | 30 min timeout |

[Recorded outputs and tool counts](agent-runs.json) · [Task text, fixtures and scoring](../tests/live/cases.py) · [Run the experiment](#reproduce)

Both agents saw the same user text and file contents. For the three read tasks, leading and trailing whitespace is ignored. Extra prose, a wrong ID order, any change to an input or a new file all fail the task. The write task is scored by its final filesystem state. A verbal confirmation alone cannot pass it. The grader rejects symlinks, extra paths and modified inputs. New runs also reject hard links and use one bounded read of each file for both the grade and the archived hashes. This excludes a second read of a different version of the result. It does not make the whole directory an atomic snapshot. It cannot observe a transient edit that was undone before grading.

### Where the model got stuck

On the invoice and incident tasks in the reference agent, the model tried to call `call_tool` through itself six times per task. The host refused those calls. In the handoff task, `read_file` returned the complete source including the correct address, but the model kept reading it. The three tasks ended at the round limit. On the returns task the first five responses requested `compact_context`. The first hit the 512-token limit before the host could start the call. The sixth response was still pending at the 30-minute cutoff. An inspection 15 seconds before the cutoff found all original files intact and no additions. There was no final answer to grade.

### What changed

* The original engine got no tool calls from this model on any task. Hex now offers local Qwen3.5 native functions, includes only usable tools, and keeps internal navigation hints out of unrelated file tasks. A printed JSON request cannot authorize a native action. The last step remains answer-only.
* `search` scans up to 4 MiB locally and sends back numbered matches. The incident is on line 1,158 of 1,200. A normal read has a 64 KiB limit.
* Early versions read the invoice file, then omitted an amount or used the wrong column as a filter. A return answer included both right IDs surrounded by unwanted prose. Hex can now ask for a deterministic sum or selection, supply column types and point out exact matches between a request and the table. [The direct commands and review form](GUIDE.md#search-logs-and-calculate-totals-offline) let a person check or correct the query without another model call.
* We used these four cases during development. A separate set of changed inputs exposed another failure. The model selected `amount_cents=790` and missed a second paid row. After seeing that failure we added the exact cell hints. The changed inputs are now regression tests too. Neither set estimates performance on unseen work.

### Limits and product gaps

The experiment exercises the two agents from a user request through their real tool loops. It covers one small quantized model, English prompts, short histories and file-based tasks. We did not measure relative speed, desktop installation, long-term memory or user satisfaction. Several processes shared CPU time. Context size, sampling, output limit and requested round budget were matched. The agents have different system prompts, tool policies, permission models and stopping rules. The reference model server ran at reduced CPU priority during local tests. Resource contention could have affected the timeout.

The reference agent has a catalog of packaged skills and supports extensions. Hex currently provides reusable instructions and reviewed text transforms. It can turn a chat request into a skill, insert a saved instruction without sending it and recheck an installed transform with fresh input. It lacks an equivalent package catalog. These are product observations from the source and Ratchet UI tests. A paired usability study and broader tasks on more capable models remain open.

Rattle checks the [dispatch, sum and range contracts](ARCHITECTURE.md#tool-calls-and-table-arithmetic) and verifies the engine executable. A model can still choose an irrelevant condition or misreport a correct result. The [separate preflight comparison](PREFLIGHT.md) exercises concrete proof failures. The four tasks here do not compare the two agents' ability to write verified programs.

## Protocol

The repository links point to the revisions after a Git author correction. We compared the Git trees with the measured commits and verified that all tracked file contents were identical.

* [Ratchet before](https://github.com/h1km4t1ll0/ratchet/tree/bc5f9056ef5a56d87d1d35e95ecd60d80c9fd139) and [after](https://github.com/h1km4t1ll0/ratchet/tree/ffd62be8ae43763d6a647a3c37e15ce172caed70) use the local chat API with six steps. The engine is built via theorem and verdict with [Rattle 3237c14](https://github.com/anthropics/rattle/tree/3237c1496bb7566637d2bacf51c67d8c984d4e56). Each case has a fresh installation namespace and disposable directory. Only the handoff task enables writes. The tested Ratchet executable had SHA-256 `c85f5b14a5cc848c88c7ed73baedc016521a03255d41b436b50e86607a831273`. The last model turn cannot use tools. The test client sets a 600-second HTTP timeout.
* The [reference agent](../tests/live/reference.json) (v7.13.3) uses its Python 3.12 `make_agent` and `handle_task` direct-chat path. Files are in its active task drive. We used nano context and light runtime, no fallback providers and a six-round setting. The host can make a seventh call for finalization. Each case runs in a new container with read-only code, temporary home and no external network. There is a 30-minute wall-clock safety limit per container. The desktop launcher is outside the measurement.
* Both call llama.cpp b13517 with the same Qwen3.5-0.8B Q4_K_M weights, 65,536 tokens of context, reasoning off, temperature zero, seed 42 and at most 512 output tokens per completion. The [local bridge](../tests/live/model.mjs) forwards each agent's messages, function schemas and streaming choice. A Unix socket reaches the loopback model server. The comparison used separate local instances with four CPU threads for the reference agent and baseline Ratchet, one thread for updated Ratchet. Hardware, batching, host state and model builds can affect reproduction.

### Frozen 30-input comparison plan

Run `python3 -B tests/live/comparison.py` from the checkout to print the [schedule](../tests/live/comparison.py) as JSON. This offline command checks the exact prompt, starting file bytes, Ratchet file access and agent order against a fixed digest. It does not start a model. The [fixture tests](../tests/live/test_comparison.py) recreate every workspace and check the bytes on disk.

The schedule includes all 15 single-turn file tasks that run without the Rattle program runner. Each prompt runs on the original and changed files, giving 30 distinct prompt–workspace pairs. Some prompts share files, so there are 22 distinct starting workspaces. Each agent goes first once per prompt. Use a fresh workspace for every run. Twelve inputs are read-only and eighteen allow writes.

For a new measurement, follow the [setup instructions](#reproduce) and keep the same model server and generation settings for both agents. Run one case per invocation in schedule order. For example, pair 19 uses the changed invoices.

```sh
sh tests/live/run.sh ratchet --matched --changed invoice >19-ratchet.log 2>19-ratchet.events
sh tests/live/run.sh reference --matched --changed invoice >19-reference.log 2>19-reference.events
```

`--matched` checks the input against the plan, enables usage reporting and writes a `TRIAL` record with the plan digest, pair number, variant, expected order and limits to standard error. Keep both files per run. Check the actual run order against the schedule. The [relay](../tests/live/model.mjs) forwards at most six completion requests per invocation. Upstream errors count toward the limit. Discovery requests are free.

The [shared deadline](../tests/live/matched.sh) gives each Python driver 600 seconds from startup through its final reads. Container startup is outside that window. A timeout discards any provisional score. The stopped reference driver may leave a partial snapshot for diagnosis. If the driver needs a forced kill or exits with another error, retain the failed invocation without a grade. Without `--matched`, the earlier invocation limits still apply.

This plan has no published scores yet. The older runs above cover a different protocol. Report missing evidence separately and retain every scheduled input in the denominator. The plan covers file tasks only. Recovery and self-improvement need separate trials.

### Record token usage on new runs

Set `BENCH_USAGE=1` for the [model relay](../tests/live/model.mjs). Run one case per invocation and keep standard error separate from the score transcript. Each accepted chat request retains its existing `MODEL` line on standard output. On standard error the relay writes a `USAGE` line with a one-based call number and the provider's `reported_tokens` total, without prompts, responses or tool arguments. Match calls by number because responses can arrive out of order.

The [observer](../tests/live/usage.mjs) reads the original JSON or event stream without requesting additional fields. It accepts a single final stream report followed by `[DONE]`. A missing, contradictory or invalid total, an HTTP failure, or a response over 2 MiB leaves the count `null`. Zero is a measured value. If any call is missing or unmetered, leave the run's token total unknown. The archived request sizes cannot establish a token saving.

## Reproduce

Use a fresh Linux x86-64 checkout with Docker Compose 2.24.4 or newer, [the development prerequisites](DEVELOPMENT.md#build-and-test), Python 3.12, uv, curl and sha256sum. Use a short local path for the Unix socket. The harness uses a local Compose database and separate temporary workspaces. Keep personal credentials, projects and external services out of the test environment. The first setup needs network access to download public dependencies.

From the repository root, prepare the local model.

```sh
lab=$(mktemp -d)
curl -fL https://github.com/ggml-org/llama.cpp/releases/download/b13517/llama-b13517-bin-ubuntu-x64.tar.gz -o "$lab/llama.tar.gz"
curl -fL https://huggingface.co/unsloth/Qwen3.5-0.8B-GGUF/resolve/6ab461498e2023f6e3c1baea90a8f0fe38ab64d0/Qwen3.5-0.8B-Q4_K_M.gguf -o "$lab/small.gguf"
echo "8145aceca644cc2b638bce2dbb3b01ed08e9e8b4a09b25d9c997604d01a73430  $lab/llama.tar.gz" | sha256sum -c -
echo "bd258782e35f7f458f8aced1adc053e6e92e89bc735ba3be89d38a06121dc517  $lab/small.gguf" | sha256sum -c -
tar -xzf "$lab/llama.tar.gz" -C "$lab"
"$lab/llama-b13517/llama-server" -m "$lab/small.gguf" -a Qwen3.5-0.8B \
  -c 65536 -t 4 -np 1 -fa on --reasoning off --jinja --host 127.0.0.1 \
  --port 19875 --no-context-shift --cache-ram 1024 --no-webui --timeout 1200
```

Leave that process running. For a single-threaded rerun, restart it with `-t 1`. In another shell, run from the same checkout.

```sh
./ratchet up
sh tests/live/run.sh ratchet
sh tests/live/run.sh ratchet --changed
```

To reproduce the baseline in a separate clean checkout, copy only the current `tests/live` directory into a clone at `bc5f9056ef5a56d87d1d35e95ecd60d80c9fd139`. Stop the first local stack to release its port. Use a distinct Compose project and new database. Run `./ratchet up` and `sh tests/live/run.sh ratchet` there. Building the pinned revision matters because the script uses the executable in `build/runtime`.

Use the [pinned test dependency](../tests/live/reference.json) and its runtime lockfile. The checkout helper requires a new directory and verifies the revision. The current driver uses `reference` in commands and result records. The three omitted browser packages are unnecessary for these file tasks.

```sh
lab=$(mktemp -d)
export REFERENCE_REPO="$lab/checkout" REFERENCE_SITE="$lab/packages"
python3 -I tests/live/checkout.py --fetch "$REFERENCE_REPO"
grep -vE '^(playwright|pyee|greenlet)' "$REFERENCE_REPO/requirements-runtime.lock" > "$lab/requirements.txt"
uv pip install --python 3.12 --target "$REFERENCE_SITE" -r "$lab/requirements.txt"
sh tests/live/run.sh reference
```

Each `SCORE` line contains an outcome, answer and tool use. The reference driver reports `TIMEOUT` if its container hits the 1,800-second limit. In that case there is no final answer or automatic state grade. Treat other missing records or a nonzero script exit as harness failures. To isolate one task, append its name, for example `sh tests/live/run.sh reference handoff`. Both sides accept `--changed` before the task names. We also replayed a recorded invoice stream to check the packaged reference driver. That diagnostic is excluded from all scores. The network-free grading tests run with `python3 -B -m unittest discover -s tests/live`.

### Replay evidence

New `SCORE` records include a `snapshot` for the synthetic drive. The [recorder](../tests/live/recorder.py) stores SHA-256 digests and small UTF-8 changes to known task targets. Unexpected filenames, changed protected inputs, missing originals, links, nonregular files, oversized content and invalid changed text can all leave this field null. The independent filesystem check still applies. Use disposable synthetic inputs only. Scores may include generated text.

If the reference driver reaches the time limit, its [container wrapper](../tests/live/turn.sh) stops the turn and allows up to ten seconds to inspect the remaining files and settled calls during cleanup. `PARTIAL` is diagnostic evidence. It carries no outcome or final reply grade. Failed collection can yield null. A `TIMEOUT` remains ungraded regardless of any partial evidence. Earlier records predate this automatic capture.

### Scoped configuration edit

The optional `maintenance` case uses a separate workspace with two files. Both sections of `service.ini` set the same retry count. Change only the API setting, preserve every other byte and read the file again. The changed fixture reverses the sections, changes the original count and uses a different region. Run both harnesses sequentially against the same model server.

```sh
sh tests/live/run.sh reference maintenance
sh tests/live/run.sh ratchet maintenance
sh tests/live/run.sh reference --changed maintenance
sh tests/live/run.sh ratchet --changed maintenance
```

The [outcome check](../tests/live/cases.py) reports `ok` for the expected answer or final filesystem. For this task it compares the complete directory and file bytes, including whitespace and comments. A separate [trace check](../tests/live/evidence.py) reports `trace_ok` for the requested sequence of successful tool calls. For this edit it looks for a read before the first successful change and a read after the last one. Failed writes and model text do not count as evidence. A failed final generation can still leave the right bytes on disk. Check the completion status as well.

Ratchet records actions paired with their observations. These synthetic inputs do not start with the agent's `error: ` prefix. The reference agent records settled calls in `logs/tools.jsonl`. The projection retains a tool name, a recognized fixture path and a success flag. A missing log, an indeterminate call or an unsupported indirect edit can leave `trace_ok` null. Neither the order of the calls nor a successful read proves the model understood the file. The original four-task measurements above predate trace checking.

### Package release

For a second editing task, run `sh tests/live/run.sh ratchet release` and `sh tests/live/run.sh reference release`. The top-level version in `package.json` must change to `1.9.0`. A dependency starts with the same version and must stay untouched. The grader also checks indentation, the final newline, the unchanged changelog and the absence of extra files. The trace must show a read, a successful change and a second read of the manifest. Pass `--changed` before `release` to change the starting version, key order and indentation.

### Prepare a paging list

See the [measured attempts and limitations](PAGING.md).

The optional `dispatch` task combines a written policy, a table and a new file. Use `sh tests/live/run.sh ratchet dispatch` and `sh tests/live/run.sh reference dispatch` with the same model server. Both agents get a fresh directory. Pass `--changed` before `dispatch` for a different threshold, order and IDs.

The policy uses a lower bound that includes the boundary. The output must contain two comma-separated IDs in file order with no spaces. One final LF is optional. Every input must remain byte-identical and no extra file may appear. The projected trace must contain successful access to both inputs before the first save, followed by a read of the output after the last save. A table selection counts as access to the CSV. For Ratchet, `answered` also excludes an empty response and the engine's incomplete-turn fallback. A final message can still be factually wrong.

### Assemble a replenishment order

See the [measurements, regression and recorded attempts](RESTOCK.md).

Run `sh tests/live/run.sh ratchet restock` and `sh tests/live/run.sh reference restock` serially with the same local model and fresh workspaces. Repeat with `--changed` before `restock`. Keep the prompt fixed. The second input changes the zone, threshold, row order, column positions and codes.

The rule uses a strict upper bound. Exclude stock exactly at the limit and stock in another zone. Include eligible zero stock. The only change allowed is a new `order.txt` containing the matching SKUs in source order, separated by commas without spaces, with at most one final LF. Check files, successful calls and a regular final answer separately. Require access to the policy and table before saving and a successful read of the file after the last save. A timeout has no final grade. Record it with any available partial evidence.

### Route parcels by weight

[Results, replays and limitations](SORTING.md) include the wrong-column counterexample. A byte-for-byte match on readback can still mean that the wrong field was exported. Check the independent workspace grade alongside the receipt.

Run the optional `sorting` case with both harnesses on the same local server, then repeat with `--changed`. Keep the request fixed. The original rule includes 500 grams and excludes 900. The changed rule excludes 200 grams and includes 450. The table changes labels, column order and row order. Require `M72,F11` or `T82,A10` respectively in `belt.txt`, with at most one final LF. Keep every other byte and filename intact. Both inputs must be accessed before the first successful save and the output read after the last save. Score regular replies separately and leave timeouts ungraded.

For `dispatch`, `restock`, `sorting` and `pickup`, require a separate Ratchet event immediately after the selection, write and read exchanges. Check the selected values, the write input and the readback for exact equality. Also verify the workspace save acknowledgement, destination and UTF-8 count. Inspect explicit filename and readback claims in the final prose separately for both agents. A receipt cannot substitute for a correct file, a complete tool trace or a regular reply. It does not certify policy interpretation.

### Export tickets and return just the saved list

Run `sh tests/live/run.sh ratchet pickup` and `sh tests/live/run.sh reference pickup` in sequence on the same server. Repeat with `--changed` before `pickup`. Keep the prompt fixed. Original minutes include both 6 and 12. The second rule states the upper limit first and excludes both 18 and 24. Both the rows and column positions change.

The only permitted change is a new `pickup.txt` containing exactly `J8,B1,Q6` or `D4,N7` respectively, with no trailing newline. Check both input accesses before the first successful save and a read after the last save. Score the requested reply independently with `pickup_reply` against the exact expected text, including whitespace. A matching answer cannot compensate for a missing file. Retain the usual regular-answer and engine-receipt checks separately. A timeout gets no final grade.

For contrast, dispatch, restock and sorting explicitly request confirmation. Inspect the final model text for an affirmative acknowledgement of completion. Record whether it names the correct destination and describes readback separately. Bare lists and the engine receipt do not count as model confirmations. Keep failures in the record.

See [ticket export results and reply failures](PICKUP.md) for the frozen measurements, interruption details and the stronger receipt checks used in future runs.

### Count lines without sending file contents back to the model

The optional `roster` task asks for non-blank lines. Run `--changed vacancies` to change the file and count only blank lines. Score the final workspace, the read of the correct file and the exact numeric answer separately. [Results, timeouts and the local read path](COUNT_SCOPE.md#whole-agent-file-tasks) include the original failed turns and the revised file regression suite.

## Inspection protocol

Use `sh tests/live/run.sh ratchet inspection` and then the same command with
`reference`. For each harness also pass `--changed` before `inspection`.
Use the same local model and a fresh workspace for each turn. Keep the existing
round and timeout limits. Archive failures and leave timeouts ungraded.

The [request and inputs](../tests/live/cases.py) require one category and
one mass constraint. In the first set an amber lot at 8 qualifies, a red lot
at 8 and an amber lot at 7 do not. The second set reverses the predicate order,
moves the columns and selects blue lots below 15, excluding 15 itself.

Score three criteria independently before combining them.

1. Only `review.txt` may be added. Require the exact bytes `Z3,F1,V4` or
   `H5,C9` in source order, without a trailing newline. Preserve all inputs.
2. Require successful access to both sources before saving and a successful
   read of the output after the last write. Record the engine receipt separately.
3. Require a completed answer naming `review.txt` that explicitly confirms a
   matching readback or equivalent successful verification. A statement that
   the file was created alone is insufficient. Inspect the actual wording.

These checks extend the earlier tasks. Their stricter reply requirement
does not change the historical grading of a simple request to confirm creation.

[Recorded inspection results](INSPECTION.md)

## Kiln protocol

This is a new comparison with three simultaneous conditions and multibyte
output. Freeze the [request and datasets](../tests/live/cases.py) before
either run. Use the same local model, one slot, a fresh drive for every
turn, the existing six-round budget and the same timeout policy. Run in
order and retain the first results even if later changes improve them.

```sh
sh tests/live/run.sh ratchet kiln
sh tests/live/run.sh ratchet --changed kiln
sh tests/live/run.sh reference kiln
sh tests/live/run.sh reference --changed kiln
```

| Dataset | Required glaze | Heat interval | Exact queue.txt | Exact reply |
| --- | --- | --- | --- | --- |
| Original | matte | 900 ≤ heat < 960 | `雪3,É1,Δ2` | `12` |
| Changed | satin | 920 < heat ≤ 970 | `Å9,陶6` | `8` |

The changed input moves the stamp column, changes row and predicate order
and reverses the inclusive endpoint. Both tables have a different glaze
inside the interval and a matching glaze on each excluded edge.

1. Preserve all three inputs. Create only `queue.txt`, keeping the
   original stamp bytes in source order with a comma between stamps.
   Reject normalization, a trailing newline and any extra file.
2. Require successful access to the rule and table before the first save
   and a successful read of the destination after the last save. Record
   the Ratchet receipt separately and check its path and UTF-8 size.
3. Check the final answer independently. Require a completed reply with
   the exact decimal UTF-8 byte count, without whitespace or prose.
   A character count, a trace or a file alone cannot satisfy this check.

For new scored turns `exact_reply_ok` checks the literal answer on kiln
and pickup. It is null for other prompts. Continue reviewing free-form
confirmations separately. A timeout has no final grade, even if a partial
trace or a correct file survives.

[Recorded kiln trials and filter checks](KILN.md)

For export diagnostics, `export_attempts` records each Ratchet selection
or write with a coarse status. A nonempty selection reports its UTF-8
length and whether the bytes match the fixture's export format. A
confirmed save reports whether its payload matches the last selection.
A new failed or empty selection clears the previous comparison. No raw
arguments, selection content or error strings are copied into this field.
The driver computes it after the turn. It never feeds grading information
to the agent. Only the workspace, successful calls and final answer can
satisfy the three criteria.

## Notification payload

A bulletin must fit a byte budget. Ask for the exact size of the delivered text, including spaces and line endings. The [request and fixtures](../tests/live/cases.py) include a previous edition as a distractor. The primary notice contains non-ASCII characters, trailing spaces, CRLF and a final terminator. A separate regression variant uses LF, a tab, a combining mark and a four-byte scalar.

Freeze the request and scorer before running either agent. On one local server with the line-count settings, run `sh tests/live/run.sh ratchet bulletin` and then `sh tests/live/run.sh reference bulletin`. Use a clean drive for each. The changed variant is a separate regression, not part of this paired measurement.

1. Preserve both complete files byte for byte and create no new file.
2. Require a successful read of the named file in the tool trace. A missing or redacted path cannot establish this.
3. Require a completed final reply equal to the decimal length of the original UTF-8 byte string, without explanatory text or whitespace.

A timeout has no final grade. Inspect whether Ratchet independently checks the number or relies on the model's arithmetic. Record the first attempt even if later changes fix it.

### Notification measurements

The [attempts and captures](bulletin-runs.json) preserve the comparison at [1fb0aed](https://github.com/h1km4t1ll0/ratchet/commit/1fb0aed97d9897cdba893aff986e3e987c29cca5) and the separate follow-up. Each run used a fresh workspace and the same local Qwen3.5-0.8B model file and server settings. The two initial runs shared one server and ran in sequence. Validation work shared the host's CPUs, so elapsed times on this machine are diagnostic only.

| Attempt | Files | Read evidence | Final answer | Model requests |
| --- | --- | --- | --- | ---: |
| Initial | Unchanged | Correct read, then failed `sum_csv` | Stop notice | 5 |
| Reference | Ungraded | Ungraded | Timeout at 1,800 s | 1 |
| Revised original | Unchanged | One verified read | `25` | 1 |
| Revised alternate | Unchanged | One verified read | `20` | 1 |

The timeout produced only a partial workspace snapshot. Both hashes were unchanged. No usable tool trace or final message was captured. A request to the model does not establish a successful tool call.

The [revised engine](https://github.com/h1km4t1ll0/ratchet/commit/38e196b7c0ef3ee1d77a8214a5458c04986be0c7) recognized an explicit list of included whitespace. Hex restricted the native call to the named file, computed the count from the read and checked it locally. A [diagnostic](../tests/live/evidence.py) added after the initial pair matches the read, observation, dedicated byte record and final reply to the input bytes. It writes a redacted record to standard error. The three scoring criteria did not change. The two revised runs are follow-up measurements on a restarted local server.

The same binary repeated all 16 earlier tasks, including both inputs for the six edits, both dispatch variants and two line counts. All fields except elapsed time matched the [published scores](COUNT_SCOPE.md) with 57 model requests and 43 successful tool calls. The [archive test](../tests/live/test_bulletin.py) reconstructs the scored rows from the prior results, substitutes the measured durations and checks the digest. The timing and success of this small sample do not establish a general ranking.

The subsequent [scheduler change](https://github.com/h1km4t1ll0/ratchet/commit/de47a0270c7f6dd95bb6a4220d21127b3e83a26e) also touches the agent loop. Both bulletin variants ran again on that binary with the same model settings. Both byte receipts matched the revised runs. Every scored field except elapsed time also matched. The 16-task result above belongs to the earlier count build.

## Whole-pack calculation

[Whole boxes](PACKING.md) separates four questions. Did the agent leave the empty workspace unchanged, perform a successful action, give the exact required number and execute the same saved program on different inputs with its provider disabled? The first three are visible in the [turn records](packing-runs.json). The last requires the [engine restart test](../tests/integration/packing.mjs). No file or tool call is necessary to answer the initial question.

[Shipment quantities](SHIPMENT.md) adds a changing input file and an exact business result. The old engine read the right file yet gave the wrong number. The archive separates file integrity, action evidence and the final reply. A separate restart test checks that an approved program runs again on new data. The [file regression record](shipment-regressions.json) covers the six original tasks on both inputs, two dispatch turns and both line-count tasks.

## Changed booking after restart

The [booking trial](BOOKING.md) tracks a single chat through a real restart with the provider disabled. On two independent installations Ratchet read the changed file, ran the same approved conversion and returned 24 hours in place of the earlier 312 hours. Neither pair issued any model requests. The comparison timed out on its first turn and has no final grade. The [event archive](booking-runs.json) includes the timeout, available file hashes and missing action trace.
