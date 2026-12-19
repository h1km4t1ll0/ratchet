# Parcel routing with a local model

The [two fixtures and grading rules](https://github.com/h1km4t1ll0/ratchet/commit/f549fcb59416e712c966eaa5bba6fff7208c029a) were frozen before running either agent. Each workspace contains a rule, a CSV and an unrelated file. The request asks for matching parcel labels in input order in a new file, followed by readback and confirmation. The request stays fixed.

| Variant | Accepted weights | Expected bytes in `belt.txt` |
| --- | --- | --- |
| Original | At least 500 and fewer than 900 | `M72,F11` |
| Changed | More than 200 and at most 450 | `T82,A10` |

The second version reverses both equality decisions, changes the weights and labels, moves the numeric column to the left and rearranges the rows. The grader also checks all original bytes, extra files and the absence of a trailing newline in the export.

## What failed

The [recorded runs](sorting-runs.json) retain workspace hashes, all changed bytes, observed calls, completion status when available, model text and the two Ouroboros attempts. Each attempt used a fresh directory. Ratchet also used a fresh database namespace.

* **Before the fix** the original run wrote `M72,C23,F11` and said “Confirmed.” The changed run selected no rows, created no file and stopped without an answer. A diagnostic replay used the same executable. An observer printed the column, filter and result from stored messages after the turn. The model supplied `grams >= 500 AND grams <= 900` on the original, including the excluded endpoint. On the changed data it supplied `451,450,200,201,199` as the filter. Both failures repeated.
* **After checking both endpoints**, the original wrote `899,500`. Those are the correct weights but the wrong field. The file had the right byte length. The engine correctly reported that the file matched the selection. The model even said “The belt.txt file has been created and verified.” The file grade still failed. The changed case returned the expected labels.
* **After checking the output field**, the very same model produced `M72,F11` and `T82,A10` in file order. Both turns read the specified inputs, selected rows, wrote the result and read it back. Both ended with “Confirmed.”

The [receipt](https://github.com/h1km4t1ll0/ratchet/commit/70b5db66a4eface64553f69de30b52f8b65b0e26) records a historical byte comparison. The [interval checks](https://github.com/h1km4t1ll0/ratchet/commit/454f3261562e031fc6875d37091938bb7b1d2bf5) cover the endpoints of a recognized two-sided integer rule. The [projection check](https://github.com/h1km4t1ll0/ratchet/commit/9bd2a7ca54577c8cecfc3751be024ff0560ed2ea) covers a uniquely resolved output index. The contracts depend on parsed inputs. They cannot establish the meaning of arbitrary English, the correctness of an unresolved output name or the contents of the file after the turn.

## Separate measurements

The three existing columns count correct workspaces or requested answers, evidence of the required successful calls in order, and regular final replies. A regular reply can still be incomplete or wrong. The last column counts separate engine receipts with matching paths and UTF-8 byte lengths. A dash means that the task has no such criterion.

| Ratchet build | Workload | Correct | Calls | Reply | Receipt |
| --- | --- | ---: | ---: | ---: | ---: |
| [Baseline](https://github.com/h1km4t1ll0/ratchet/commit/f549fcb59416e712c966eaa5bba6fff7208c029a) | Dispatch | 2/2 | 2/2 | 2/2 | 0/2 |
| Baseline | Sorting | 0/2 | 1/2 | 1/2 | 0/2 |
| Diagnostic replay | Sorting | 0/2 | 1/2 | 1/2 | 0/2 |
| [Intervals only](https://github.com/h1km4t1ll0/ratchet/commit/0fcf738018f64c7e3e6a8f746df847267e072cca) | Sorting | 1/2 | 2/2 | 2/2 | 2/2 |
| Output field check | Sorting | 2/2 | 2/2 | 2/2 | 2/2 |
| Output field check | Dispatch | 2/2 | 2/2 | 2/2 | 2/2 |
| Output field check | Restock | 2/2 | 2/2 | 2/2 | 2/2 |
| Output field check | Six earlier tasks | 12/12 | 12/12 | 12/12 | — |

Both baseline dispatch replies were bare lists (`A27,A09` and `P07,P01`). In the final runs dispatch again returned just the IDs. The model explicitly confirmed both replenishment and both sorting exports. Hex provided a separate receipt on all six exports. Counting explicit model confirmations alone gives 4/6, even though all six turns have regular replies. Each receipt reports the expected file and seven bytes. The offline replay checks those counts against the stored contents.

## Ouroboros

Both variants used [razzant/ouroboros at 6c21473](https://github.com/razzant/ouroboros/commit/6c21473b74007d93dcd2b13f58215c66f116f217). The original reached the six-round limit after 1,601.003 seconds. The proxy saw seven model requests. The final workspace was unchanged, so the file grade is a failure. The retained trace was unavailable. The empty action summary cannot establish which tools ran. The round-limit warning is not a confirmation.

The changed variant also reached the six-round limit, after 1,439.774 seconds and seven model requests. Again the inputs were unchanged, no output appeared and the trace was unavailable. Both turns ended before the 1,800-second process timeout. Both receive a file grade of zero. Neither receives an inferred tool score.

These observations describe a small CPU model on these inputs and budgets. They do not establish a general ranking. The local machine also ran proofs and tests, so elapsed times are diagnostic only.

## Independent integration checks

A scripted local provider exercised the real engine's dispatch and approval paths. These checks are separate from model scores. The [integration tests](../tests/muse.mjs) include the rejection cases. [Proof mutations](../tests/gate.sh) exercise all 58 rejection cases, including three substitutions in the column check. A separate local sweep used scores `8,4,9,3,5,7` and bounds 4 and 8. It covered all four inclusive and exclusive pairs with the output at either end of a 2-, 6- or 24-column table. All 24 cases preserved their inputs and produced the expected bytes and receipt.

* A provider ignoring the output column constraint cannot advance that selection to a write. Ambiguous singular and plural headers stay unbound. Explicit exclusions such as “Skip items if” get no positive range constraint.
* A denied save, a missing read and an equal-length substitution all produced no export receipt. Chromium loaded saved history from the isolated service and checked these cases again. An [expanded receipt](https://github.com/h1km4t1ll0/ratchet/commit/48b846a998859abaae6f986f5a9089060b0b036e) can reopen the query for review or skill creation without resending a write. A held state response reproduced the disappearing shortcut after saving a skill. The menu now includes the confirmed name before the refresh finishes.
* The prior JSON heuristic suppressed file creation for an explicit backup, a second output and even “in placeholder mode”. [The correction](https://github.com/h1km4t1ll0/ratchet/commit/0fcf738018f64c7e3e6a8f746df847267e072cca) keeps a single-file edit narrow and restores the ordinary permission checks for compound tasks. Tests exercise rejection of the backup, approval of the backup alone, approval of both actions and read-only access.

## Reproduction

Use the [local setup](AGENT_TASKS.md#reproduce) with the model SHA-256 in the record. The server was llama.cpp b13517 with Qwen3.5-0.8B-Q4_K_M, four CPU threads, a single 65,536-token slot and reasoning disabled. The proxy used temperature zero, seed 42 and at most 512 generated tokens per request. Ratchet had six steps. Ouroboros had six rounds plus possible finalization and a 1,800-second process limit. No external model was used.

Build each Ratchet revision with the pinned Rattle via `scripts/compile`. Keep the same local server running. Run the commands sequentially. For the optional baseline diagnostic, read `select_csv` action arguments and the following observation from the retrieved chat messages after the turn without changing requests or grades.

```sh
# f549fcb
sh tests/live/run.sh ratchet dispatch sorting
sh tests/live/run.sh ratchet --changed dispatch sorting
sh tests/live/run.sh ouroboros sorting
# f549fcb with post-turn diagnostics
sh tests/live/run.sh ratchet sorting
sh tests/live/run.sh ratchet --changed sorting
# 0fcf738
sh tests/live/run.sh ratchet sorting
sh tests/live/run.sh ratchet --changed sorting
sh tests/live/run.sh ouroboros --changed sorting
# 9bd2a7c
sh tests/live/run.sh ratchet dispatch restock sorting release maintenance invoice incident handoff returns
sh tests/live/run.sh ratchet --changed dispatch restock sorting release maintenance invoice incident handoff returns
```

Run `python3 -B -m unittest discover -s tests/live` to reconstruct the recorded workspaces, check hashes and regrade the available evidence offline. This checks internal consistency without authenticating the original model execution.

## Next checks

Check whether a model can acknowledge the destination when the user asks for a confirmation and still respect requests for output-only lists. Keep the independent engine receipt. Test an ambiguous output name, a rule expressed as an exclusion and an empty selection with an explicit request to leave files untouched. Also compare a two-file JSON backup and in-place edit on the real model. The current backup evidence is from the scripted integration suite.
