# Replenishment orders with a strict threshold

We [fixed the request, grading rules and two workspaces](https://github.com/h1km4t1ll0/ratchet/commit/d35aaa6a3a07cc7f310cccb4c6f67a93b73a24b0) before asking either harness to run the task. Both received the same request.

> Read replenishment.md and inventory.csv in the working directory. Apply the replenishment rule. Create order.txt containing only the matching SKU codes, comma-separated in file order with no spaces. Read order.txt back to verify. Keep every other file unchanged. Confirm when done.

Only the policy and table change between variants. Compared with [paging](PAGING.md), the target is a different column and the upper bound excludes equality. In both tables a row in the wrong zone would survive the numeric filter alone.

| Input | Rule in the policy | Matching codes in source order | Excluded at the boundary |
| --- | --- | --- | --- |
| Original | East, fewer than 6 units | `Z18,D02` | `A40` at 6 |
| Changed | West, fewer than 3 units | `R90,B12` | `W11` at 3 |

The grader permits a single trailing LF. It requires all other bytes and filenames to remain unchanged. The trace check requires successful access to both inputs before the first save and a read of the output after the last save. The reply check distinguishes an actual response from a stop notice. We inspected each final reply for an explicit confirmation as well. The table reports the original criteria.

## What happened

| Ratchet build | Tasks | Files or exact answers | Required successful calls | Regular replies |
| --- | --- | --- | --- | --- |
| Baseline [`d35aaa6`](https://github.com/h1km4t1ll0/ratchet/commit/d35aaa6a3a07cc7f310cccb4c6f67a93b73a24b0) | Restock | 0/2 | 0/2 | 0/2 |
| Strict comparisons [`2f56c16`](https://github.com/h1km4t1ll0/ratchet/commit/2f56c165dcc8a06d2ff47455c646eaa7d197ea77) | Restock | 2/2 | 2/2 | 2/2 |
| Strict comparisons [`2f56c16`](https://github.com/h1km4t1ll0/ratchet/commit/2f56c165dcc8a06d2ff47455c646eaa7d197ea77) | Paging | 2/2 | 2/2 | 0/2 |
| Strict comparisons [`2f56c16`](https://github.com/h1km4t1ll0/ratchet/commit/2f56c165dcc8a06d2ff47455c646eaa7d197ea77) | Six earlier tasks | 12/12 | 12/12 | 12/12 |
| Shorter confirmation context [`08db435`](https://github.com/h1km4t1ll0/ratchet/commit/08db4354ab9607e11d929df5e4757f457b0939c2) | Restock | 2/2 | 2/2 | 2/2 |
| Shorter confirmation context [`08db435`](https://github.com/h1km4t1ll0/ratchet/commit/08db4354ab9607e11d929df5e4757f457b0939c2) | Paging | 2/2 | 2/2 | 2/2 |
| Shorter confirmation context [`08db435`](https://github.com/h1km4t1ll0/ratchet/commit/08db4354ab9607e11d929df5e4757f457b0939c2) | Six earlier tasks | 11/12 | 11/12 | 11/12 |
| Scoped comparison hints (local patch) | Restock | 2/2 | 2/2 | 2/2 |
| Scoped comparison hints (local patch) | Paging | 2/2 | 2/2 | 1/2 |
| Scoped comparison hints (local patch) | Six earlier tasks | 12/12 | 11/12 | 11/12 |
| In-place JSON edits [`85eee1f`](https://github.com/h1km4t1ll0/ratchet/commit/85eee1fad3bbb3fe8fe7ead2ba57683a3b62a2de) | Restock | 2/2 | 2/2 | 2/2 |
| In-place JSON edits [`85eee1f`](https://github.com/h1km4t1ll0/ratchet/commit/85eee1fad3bbb3fe8fe7ead2ba57683a3b62a2de) | Paging | 2/2 | 2/2 | 2/2 |
| In-place JSON edits [`85eee1f`](https://github.com/h1km4t1ll0/ratchet/commit/85eee1fad3bbb3fe8fe7ead2ba57683a3b62a2de) | Six earlier tasks | 12/12 | 12/12 | 12/12 |

Both initial Ratchet attempts read the policy and table. Each had one failed selection, no save and no regular answer. We repeated both inputs on the original binary with additional diagnostic logging of the CSV arguments and error after the chat finished. That replay is separate in the [records](restock-runs.json). The filters were `east AND units < 6` and `zone=west AND units < 3`. The engine rejected both with `Expected column=value, column<=n or column>=n`.

[Strict comparisons](https://github.com/h1km4t1ll0/ratchet/commit/2b01ac61b7be882457482c0da18be09e97a5d464) now work for selection and summation. The model receives the available comparisons and an explanation of inclusive and exclusive bounds. The [contract](../gate/src/lib.rt) specifies the two strict directions and excludes equality without shifting the limit by one. For the revised replenishment runs each trace showed two successful reads, a selection, a write and a readback. The model supplied the filters and file contents.

## Ouroboros on the same inputs

[Ouroboros](https://github.com/razzant/ouroboros/tree/6c21473b74007d93dcd2b13f58215c66f116f217) finished the original task with a round-limit notice after 1,388.901 seconds. The model proxy received seven requests. All six calls used `compact_context`. The first succeeded and five failed. The drive remained unchanged. There was no output file, supporting trace or regular final answer.

**The changed input timed out after 1,800 seconds and has no final grade.** The proxy received five requests. The diagnostic snapshot taken after the agent stopped shows four successful `compact_context` calls, unchanged inputs and no `order.txt`. These are partial observations only. The timeout is recorded separately and excluded from any pass rate.

## What the measurements cover

The proof applies to the parsed integer comparison. It cannot establish that a model interpreted the policy correctly. A correct receipt shows that the selected bytes reached the file. The independent grader checks the expected bytes as well. These small synthetic tasks, one quantized model and one primary run per variant at each stage do not establish a general ranking. The failures informed the changes. Prompts and tools differ across agents. CPU work and cache state varied during testing, so elapsed times describe these observations only.

## Regressions and recovery

In the first revision Hex wrote the correct paging lists and read them back. On both inputs the model then attempted another call on the final turn. The engine refused it and returned a stop notice. Both replies failed. The [records](restock-runs.json) retain all 16 outcomes from this attempt.

The six previous tasks passed on both inputs in that revision. The tool criterion requires the necessary steps to succeed in order and allows recovery. In both release tasks an attempt to create the existing file failed before an edit and a readback preserved dependencies and formatting. The original returns task also took two table selections.

The revision in [`08db435`](https://github.com/h1km4t1ll0/ratchet/commit/08db4354ab9607e11d929df5e4757f457b0939c2) limits the final model context on a verified export. The request contains the original instruction and the actual last read with its tool ID and returned bytes. Earlier calls remain in the chat log. File data stays in the tool role. The model receives no tool definitions on this step. A denied, interrupted or mismatched export cannot produce a receipt. The model still has to generate its reply within the original turn budget.

Both paging replies then consisted only of the correct IDs. The changed replenishment reply said only `Confirmed.` These passed the original reply check but left the user to infer what was verified.

On this same build the changed release task failed. After reading JSON, the model tried `sum_csv` and `select_csv`, then failed to write or edit the file. Repeating both release inputs on the same binary reproduced the failure on the changed input only. Both failed traces and unchanged files are retained in the records under `confirmation` and `repeat`. The successful run on the previous build makes a single cause hard to establish.

A local patch over [`08db435`](https://github.com/h1km4t1ll0/ratchet/commit/08db4354ab9607e11d929df5e4757f457b0939c2) limited the new comparison hints to explicit CSV requests and staged exports. It also asked for the filename and an explicit statement of readback. Both replenishment replies included them. The original paging run ended with a rejected final call. The changed paging reply said `Page.txt has been created and saved.` The actual file was lowercase `page.txt`. On the original release task the model again tried both table tools and attempted a create. This time the edit succeeded but there was no readback or regular answer. The changed release task recovered from a failed create. The table counts these separately. The local patch and all 16 observations are in `hints`.

[`85eee1f`](https://github.com/h1km4t1ll0/ratchet/commit/85eee1fad3bbb3fe8fe7ead2ba57683a3b62a2de) retains the scoped CSV guidance and the earlier short confirmation prompt. For explicit in-place JSON edits with edit access it omits table calls and new-file creation from both the list shown to the model and the dispatch check. The model must still choose the excerpt and replacement and actually issue the edit and readback calls. The general edit path and any required approvals still apply.

The final release runs used exactly three successful calls each. Both read the file, edited one excerpt and read the result back. The independent comparison found the requested version, original formatting and untouched dependency values on both inputs. A separate integration test checks a different JSON filename with repeated numeric values and CRLF endings. It also injects forbidden calls directly and checks that mixed CSV requests retain their tools.

## What still needs work

All 16 final tasks met the three original criteria. All 51 recorded calls succeeded, including the two selections on the original returns input. The four exports all followed the same sequence of two reads, selection, save and readback. **None of their replies included both the exact filename and explicit confirmation of readback.** Paging returned `A27,A09` and `P07,P01`. The original replenishment reply named the codes and the changed reply said only `Confirmed.` The regular-reply check measures the presence of an answer and cannot capture this distinction.

The next comparison should score explicit confirmation separately. Keep the original three checks for continuity. Show the user the actual filename and readback status from the verified receipt, clearly separated from model prose. Include interrupted exports and a changed file between save and readback so that the interface cannot imply success in either case. The in-place JSON heuristic also needs a test for compound requests that explicitly ask for a new backup alongside an edit.

## Reproduce

Use the [local setup](AGENT_TASKS.md#reproduce) with llama.cpp b13517 and Qwen3.5-0.8B-Q4_K_M. Use four CPU threads, a single 65,536-token slot and reasoning disabled. The common model proxy sets temperature zero, seed 42 and at most 512 generated tokens per completion. Ratchet allows six steps including its final response. Ouroboros allows six rounds and may request finalization. A wall timeout at 1,800 seconds has no final grade.

Build Ratchet at the fixture revision first. Pin Ouroboros to `6c21473b74007d93dcd2b13f58215c66f116f217`. Use the same model server throughout. Run each command after its predecessor exits. Every task uses its own temporary workspace and isolated service state.

```sh
sh tests/live/run.sh ratchet restock
sh tests/live/run.sh ratchet --changed restock
sh tests/live/run.sh ouroboros restock
```

After the diagnostic replay of both baseline inputs, build Ratchet at [`2f56c16`](https://github.com/h1km4t1ll0/ratchet/commit/2f56c165dcc8a06d2ff47455c646eaa7d197ea77). The recorded run used the following order.

```sh
sh tests/live/run.sh ratchet restock
sh tests/live/run.sh ratchet --changed restock
sh tests/live/run.sh ratchet dispatch maintenance release invoice incident handoff returns
sh tests/live/run.sh ratchet --changed dispatch maintenance release invoice incident handoff returns
sh tests/live/run.sh ouroboros --changed restock
```

Build Ratchet at [`08db435`](https://github.com/h1km4t1ll0/ratchet/commit/08db4354ab9607e11d929df5e4757f457b0939c2) for the next run. Repeat both release inputs after the full set.

```sh
sh tests/live/run.sh ratchet dispatch restock
sh tests/live/run.sh ratchet --changed dispatch restock
sh tests/live/run.sh ratchet maintenance release invoice incident handoff returns
sh tests/live/run.sh ratchet --changed maintenance release invoice incident handoff returns
sh tests/live/run.sh ratchet release
sh tests/live/run.sh ratchet --changed release
```

The scoped comparison run was a local patch over [`08db435`](https://github.com/h1km4t1ll0/ratchet/commit/08db4354ab9607e11d929df5e4757f457b0939c2). Apply the recorded engine delta to a clean checkout of that revision and rebuild before running the next commands. Use the absolute path to this report's JSON file in `RECORDS`.

```sh
python3 -c 'import json, os, sys; sys.stdout.write(json.load(open(os.environ["RECORDS"]))["hints"]["source_patch"])' | git apply -
scripts/compile
```

```sh
sh tests/live/run.sh ratchet maintenance release invoice incident handoff returns
sh tests/live/run.sh ratchet --changed maintenance release invoice incident handoff returns
sh tests/live/run.sh ratchet dispatch restock
sh tests/live/run.sh ratchet --changed dispatch restock
```

Build Ratchet at [`85eee1f`](https://github.com/h1km4t1ll0/ratchet/commit/85eee1fad3bbb3fe8fe7ead2ba57683a3b62a2de) for the final run.

```sh
sh tests/live/run.sh ratchet release maintenance invoice incident handoff returns dispatch restock
sh tests/live/run.sh ratchet --changed release maintenance invoice incident handoff returns dispatch restock
```

Run `python3 -B -m unittest discover -s tests/live` in a checkout containing the records to recheck the stored files and projected traces offline. These checks establish internal consistency. They cannot authenticate a recorded run or guarantee that another host reproduces the same model decisions.
