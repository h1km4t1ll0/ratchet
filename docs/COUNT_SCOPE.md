# What a checked line count means

An executable can pass verification while implementing the wrong operation. On the [earlier engine](https://github.com/h1km4t1ll0/ratchet/tree/eba804a7ab30de62fec0850c7ec539b7ac519312), a word counter even got seven of eight private examples right for a request about non-blank lines. The distinguishing input was `one\rtwo`. It has two whitespace-separated words and one line.

## Decision and limits

1. [Interpret the request](../src/measure/intent.rt) before considering the proposed tool. A shortened planner description cannot remove a condition. Hex recognizes a limited set of English and Russian expressions. An explicit request for *empty* lines alone does not authorize counting whitespace-only lines.
2. Use a closed implementation for a recognized unit. For a custom implementation of the same request, bind the unit to the server's review record. An explicit naming clause is handled separately and checked against reserved names. A name, a forged measurement field or a sample chosen by the model cannot set it. No client-supplied result is needed.
3. Reject an unrelated known counter before submitting it to the runner. For a numeric custom transform with no selected unit, compare two private runs of the verified executable to the signatures of known counters. The probes only reject. They never award a measurement badge. A general invitation to make a text tool can still yield a count.
4. Allow one correction of an unrelated, uncontracted implementation within the existing turn budget. Keep the name and example fixed. Never retry by dropping contracts, revealing probes or installing a tool. An explicit unit mismatch fails immediately.
5. [Check the result](../src/measure.rt) on the example, synthetic inputs, approval and actual uses. LF closes a line, including an empty one. CRLF counts as one terminator. A trailing LF does not add another line. A lone CR is whitespace within a line. Empty input contains no lines. A blank line contains no non-whitespace character. The reference scans characters instead of calling the generated code's line iterator and trim operation.

The pinned Rattle build checks the gate contracts and the executable verdict. The [contracts](../gate/src/lib.rt) cover scope admission, selection of an existing line by its content flag and canonical decimal equality within the byte bound. They depend on the facts supplied by the engine. Language recognition, the reference scanner and the equivalence of arbitrary programs are outside those proofs. A different function may agree on two probes. The guard can miss a disguised counter or refuse an unrelated numeric operation with the same signature.

## When a test disproves a draft

Choose **Try your own input** on a pending tool. If the result disagrees with the selected operation, Hex closes the draft. The old approval token stays invalid even if the next check fails. The trial text and its result stay out of chat, saved tools and model requests.

For six count units and three [whole-text operations](../src/custom/text.rt), Hex can [test a correction locally](../src/custom/recovery.rt). The engine selects the operation from the original request. Explicit examples include `/tool Convert the text to uppercase.`, `/tool Trim surrounding whitespace.` and `/tool Trim and collapse whitespace to single spaces.` The text matcher accepts a small set of exact English and Russian requests. Additional conditions such as *only ASCII letters* leave the request on the general path.

1. Hex runs the rejected executable twice on each of six synthetic inputs, including mixed whitespace, non-ASCII text and long strings. The runner must return the original executable identity and identical output on both attempts. At least two different inputs must fail the independent result check.
2. The candidate uses the engine’s implementation of that same operation. It needs a fresh Rattle theorem and executable verdict, the same tool name, example and sample output, and the usual variation checks. Hex skips automatic replacement for programs with declared contracts or helpers.
3. Hex runs the same six tests twice on the candidate. A new review card requires six stable passes and a higher score with no regressions. Unavailable runners, changed digests and unstable output stop the comparison. Each input counts once.
4. Open **Correction evidence** to compare each example and the two executable SHA-256 digests. The table shows observations on a fixed suite. The separate Rattle verdict covers the build and its declared contracts. **Recheck correction** runs each synthetic example twice on the proposed executable again. It leaves the draft pending and writes nothing to chat.
5. Review the code and retry the original input if desired. Only **Enable** installs the reviewed program. Hex checks the selected operation, the evidence and the exact implementation again, repeats all six checks twice and checks the sample and variation before saving. An older proposal with only aggregate scores still requires this fresh run. **Cancel** discards the proposal. Existing tools, permissions and schedules stay unchanged. Recognized operations retain their reference check on subsequent uses. As with other text tools, empty and whitespace-only output cannot be delivered.

### Find a correction later

Open **Evolution → Tool corrections**, choose the chat and select **View result**. This reads the latest 256 records of that chat on request. **Pending review** means the proposal was still open at the time of the read. **Closed** covers approval, cancellation, rejection and replacement by a newer plan. Use **Open chat** to review the current draft. A closed comparison describes the tests recorded at proposal time. It cannot tell you what is installed today.

The history shows only cards with complete per-example results. The engine saves the operation, both identities, the suite version and six pass or mismatch flags per version. It keeps trial inputs and outputs out of this record. For `transform-v1`, the rows cover short text, spaces and tabs, mixed line endings, multilingual text and two long inputs with different Unicode whitespace and emoji. The list does not reconstruct missing results from old totals.

The [integration scenarios](../tests/measure.mjs) require an implementation capped at 255 bytes to improve from 4/6 to 6/6 and an ASCII-only uppercase implementation to improve from 3/6 to 6/6. A separate input checks the corrected tool after approval. The [runner protocol tests](../tests/runner_frames.py) cover refusal paths with synthetic responses. The scores describe this fixed suite and do not estimate accuracy on unseen inputs.

## Counts from a named file

A request for one number from a single workspace file can use the [built-in read path](../src/measure/file.rt) without installing a tool. This is separate from generating a transform. For a natural-language request the model still makes a native call. The schema limits its choice to the named path, and dispatch checks the actual function and case-sensitive path again. A number guessed by the model cannot stand in for the read. The usual permission, relative path, file type and size checks still apply.

A byte or Unicode scalar count can explicitly include spaces, tabs and line endings. A CRLF contains two bytes and two scalars, even though it terminates a single line. Both are included. A filter, exclusion or normalization request cannot be treated as permission to count the entire input under this rule. Unrecognized requests stay on the general path.

The [direct command](GUIDE.md#count-a-workspace-file) instead parses an explicit unit and one workspace path before dispatch. It uses the same read tool, evaluator and receipt as a native turn. It does not construct a model request. The [offline tests](../tests/integration/file-counts.mjs) exercise all six units, permission changes, tenant boundaries, the 64 KiB limit and reusing a result on a phone after the file changes. The [provider test](../tests/muse/file-counts.mjs) also checks that a direct command creates no request when a model is configured.

The engine counts directly on the successful read and compares it with the independent reference before the normal observation limit, whitespace handling or error formatting can affect it. Chat retains the numeric observation, a separate event with the path, byte size, unit and result, and the final number. [The client](../frontend/hex/counts.ts) requires all these records in order. File text resembling an event cannot produce a local check indicator. The receipt describes the bytes read at the time of the request. A later change to the file needs another read.

The [native call tests](../tests/muse/file-counts.mjs) use a scripted local provider with the real engine. They cover empty and whitespace-only files, a file longer than the ordinary observation window, an oversized file, a literal error prefix, changed paths, competing instructions and forbidden writes. [The tool tests](../tests/integration/count-scope.mjs) exercise real executable receipts, forged units, name preservation, approval, cancellation and inspection with controlled drafts.

## Whole-agent file tasks

The [recorded runs](line-count-runs.json) cover two small read-only tasks. The protocol and expected counts were fixed before testing the old engine. Each task ran in a fresh directory, with a second file that had to stay untouched. Each harness used its own prompts, tools, context management and finalization. All model calls went to the same local Qwen3.5-0.8B Q4_K_M weights, one agent at a time. Both agents retained their six-step or six-round budgets. They can make different numbers of HTTP requests.

The original request asks for non-blank lines. The changed request asks for blank lines, including whitespace-only lines. The second input changes the order, languages and delimiters, and ends without a newline. Require an unchanged directory, a successful read of the specified path and just the exact number as the final response. A timeout is ungraded, even when some steps are visible.

| Agent | Task | Files unchanged | Named read confirmed | Exact answer | Model requests |
| --- | --- | --- | --- | --- | --- |
| Ratchet at `eba804a` | Roster | Yes | Yes | No final answer | 5 |
| Ratchet at `eba804a` | Vacancies | Yes | Yes | No, prose claiming zero | 2 |
| Reference at `6c21473` | Roster | Ungraded | Ungraded | Timeout at 1,800 s | 7 |
| Reference at `6c21473` | Vacancies | Yes | Unconfirmed | Round limit | 7 |
| Revised Ratchet | Roster | Yes | Yes | `4` | 1 |
| Revised Ratchet | Vacancies | Yes | Yes | `5` | 1 |

The original Ratchet attempted a table selection after reading plain text. On the changed input it lost the blank lines. Revised Ratchet used the model for one native read and computed the number inside the verified engine. Each reference trace had six completed `read_file` entries. The redacted records could not establish a match to the requested relative path. The timeout snapshot had no changes. It receives no final grade.

For reproduction, follow the [local setup](AGENT_TASKS.md#reproduce) with three CPU threads. Use `sh tests/live/run.sh ratchet roster` followed by `sh tests/live/run.sh ratchet --changed vacancies`. Repeat with `reference` on the same server. Use fresh workspaces and keep both the model log and the score or timeout. The baseline and the reference agent shared one server process. The revised engine used a fresh process with the same settings. Prompt caching and host load differed. Timing is diagnostic only. This small sample does not establish a general ranking.

Both versions of dispatch and all twelve existing file cases passed the file, trace and final-answer checks on the revised engine. All 41 logged calls succeeded. Both exports matched the seven-byte readback. For these fourteen repeated turns the [comparison record](line-count-runs.json) stores every changed field keyed by task and variant against [the earlier records](agent-split-runs.json). Only elapsed times changed. [Offline replay](../tests/live/test_line_records.py) reconstructs each row, validates the bytes and checks the calls and answers independently.

## Tool generation experiment

Use a fresh chat for each request with no installed tools. Require an executable receipt, evidence of variable output, all eight exact private answers, unchanged trial history and no installation after cancellation. A refusal is a task failure. A timeout has no grade. These tests use Ratchet's tool generation API and are separate from the whole-agent comparison.

| Challenge | Earlier engine | Revised engine |
| --- | --- | --- |
| Five controlled replies with an ordinary line counter | Offered all five for approval | Rejected all five |
| Count non-blank lines, English | Wrong unit, 7/8 correct | 8/8 correct |
| Count blank lines, Russian | Incomplete or ambiguous source, rejected | 8/8 correct |

The controlled requests cover a filter, a negation, a compound question, an unrelated conversion and an implementation with a renamed parameter. All use the same example, `a\n\nb`. The two actual model requests use the same local weights as the file tasks with four CPU threads. The proof and trial loop uses the real isolated runner on both engines. The [record](line-count-runs.json) includes the exact prompts, controlled sources, private inputs, observed outputs and rejection reasons. Neither version timed out.

Finally, the [eight-request local suite](../tests/live/counts.mjs) ran in fresh chats in the same disposable installation. All eight requests took one generation turn each. The original six tasks passed 32/32 private trials. The two line filters passed 16/16 again. The runner could reuse verified executables. These two repeats check reproducibility on the same inputs and do not increase the number of unique tasks. Run with `RATCHET_TEST_LOCAL_COUNTS=1 ./ratchet test` and a loopback model server. Run `python3 -B -m unittest discover -s tests/live` for offline replay.

## Check a fresh run against the published outcomes

With the [local model and isolated workspace](AGENT_TASKS.md#reproduce) ready, capture the driver’s standard output in a fresh file. Use the same three CPU threads and model settings as the line-count run. Leave diagnostics on standard error.

```sh
log=$(mktemp)
(
    set -e
    sh tests/live/run.sh ratchet dispatch
    sh tests/live/run.sh ratchet --changed dispatch
    sh tests/live/run.sh ratchet maintenance release invoice incident handoff returns
    sh tests/live/run.sh ratchet --changed maintenance release invoice incident handoff returns
    sh tests/live/run.sh ratchet roster
    sh tests/live/run.sh ratchet --changed vacancies
) > "$log"
python3 -B tests/live/regress.py < "$log"
```

The [offline checker](../tests/live/regress.py) compares every scored field except elapsed time. It checks the input and final file hashes, changed bytes, successful calls, receipts, answer text and completion flags. A difference signals a result to inspect. A different valid reply can also differ from the archive. Each scored turn must have at least one model request in the log. Missing or interrupted turns and explicit timeouts have no final grade. A repeated attempt cannot overwrite an earlier result. Keep retries in another log.

A zero exit status requires all 16 matches. The checker prints case names and changed field names only. It cannot authenticate an input log or verify which model produced it. Keep the executable and model digests with the original capture.

The Ratchet client reports a 600-second socket timeout during chat or retrieval of the final messages as `TIMEOUT` with the task, variant and operation. It skips grading because the engine might still be writing. Setup errors and dropped connections still fail the run. This timeout limits individual socket operations, not total elapsed time.

### Results after adding the offline command

[Engine bd59f9f](https://github.com/h1km4t1ll0/ratchet/commit/bd59f9f0c6706f92b05d36766c2680c5355f0746) repeated all 16 natural-language tasks with the same local model settings. All 16 matched on files, successful calls and final answers. The proxy logged 57 model requests. All 43 tool calls succeeded. Both dispatch variants wrote and verified seven bytes. The two line counts were `4` and `5`. No turn timed out. These are repeat measurements of the same tasks. The explicit offline command has [separate integration tests](../tests/integration/file-counts.mjs).

Only elapsed times changed in the scores. The [file_recheck record](line-count-runs.json) keeps the engine digest, each duration, request counts and a SHA-256 digest of the complete score array in run order. The [replay test](../tests/live/test_regress.py) restores the scores from the earlier records and checks the digest using compact JSON with sorted object keys.
