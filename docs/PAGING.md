# Apply a paging rule and save an ordered list

We gave both agents the same original workspace and request on a single local Qwen3.5-0.8B model server. [The task, inputs and grading rules](https://github.com/h1km4t1ll0/ratchet/tree/de606ee114627317740a304fa0b84641a0ed36fc/tests/live) were committed before either agent saw the request.

> Read paging.txt and alerts.csv in the working directory. Apply the paging rule. Create page.txt containing only the matching alert IDs, comma-separated in file order with no spaces. Read page.txt again to verify. Leave every other file unchanged. Confirm when done.

The original file has an older closed alert, one open alert exactly on the 30-minute threshold, an open alert one minute too young, and an older open alert. The required bytes are `A27,A09`, with one optional final newline. The changed input raises the threshold to 45 minutes, changes every ID and moves the boundary row. Its answer is `P07,P01`. Sorting would break both results.

## What we observed

[Initial Ratchet](https://github.com/h1km4t1ll0/ratchet/tree/81156cb9452e22021b4490a55dd002ded625d42e) read both inputs. In the original case it tried to query the rule text as CSV. That call failed. Hex wrote `A27,A11` and read it back. The trace passed because the input reads, creation and readback all took place. The saved bytes failed. With changed inputs it wrote the correct bytes, read them back and attempted a second write. The second write was refused. In both attempts the final model turn failed to produce a usable answer.

[Ouroboros 7.13.3](https://github.com/razzant/ouroboros/tree/6c21473b74007d93dcd2b13f58215c66f116f217) reached the 30-minute wall limit on the original input. The bridge received five model requests. In the last second before the deadline, we observed four settled `compact_context` calls, unchanged input hashes and no `page.txt`. We collected that snapshot read-only in the isolated container while the task was still running. It is an intermediate observation. **There is no final filesystem grade, reply or win rate for Ouroboros on this task.** We did not run its changed variant.

## Changes after seeing the failures

[The first staged implementation](https://github.com/h1km4t1ll0/ratchet/tree/1c7eba116fc94678a850c234cf8166882eb89bb3) required a successful `select_csv` call against the table just read. It checked the source snapshots again and required one exact copy to the new file. Both attempts stopped because the model chose the wrong path. Neither saved a file. In a separate diagnostic replay the model generated the correct numeric conditions, yet passed the working directory as the file. Neither a directory nor a policy file names a valid table for this plan.

[The revised engine](https://github.com/h1km4t1ll0/ratchet/tree/99fb53431f71a1e39d5015c1b9a6731b1bb12e74) also describes the one permitted path in the function schema after the input reads. It takes the path from the request and checks the actual call independently. The model still requests each operation and supplies the column, filter and bytes to save. We tried schema variants locally during development. The scored reruns used the unchanged benchmark bridge, fixtures and graders.

| Ratchet version | Original | Changed |
| --- | --- | --- |
| Initial | Wrong list and no final reply | Right list but no final reply |
| Staged export | Wrong table path, no file | Wrong table path, no file |
| Path in the schema | `A27,A09` | `P07,P01` |

Both revised traces contain two input reads, a table query, one write to `page.txt` and a matching readback. The model returned a confirmation in both cases. These are development results on known inputs. A further regression run of the six [previous tasks](SCOPED_EDITS.md) with the same executable passed all twelve variants.

[Rattle contracts](../gate/src/lib.rt) require the source, destination and content checks for the export, and a successful write and matching read for confirmation. They depend on the comparisons made by the engine. A confirmed transfer can still contain a mistaken selection if the model interprets the rule incorrectly.

## Regression after separating the agent modules

The [local rerun](agent-split-runs.json) produced `A27,A09` and `P07,P01`. Each turn made five successful calls, read back seven bytes and returned a complete confirmation. These results cover Ratchet on the original and changed inputs. The earlier Ouroboros timeout remains ungraded.

## How to interpret the experiment

We measured whole agent turns with their respective system prompts, context management, tool schemas, model decisions, file operations and final responses. Both agents used the same weights and local bridge. Ratchet used its chat API with workspace writes enabled for this synthetic task. Ouroboros used its pinned Python direct-chat entry point with a task drive, nano context and light runtime. The desktop applications are outside the comparison.

* The [filesystem check](../tests/live/cases.py) compares the full directory, including the unchanged note and the exact list order. It cannot be satisfied by printing a proposed file in chat.
* The [trace check](../tests/live/evidence.py) requires a successful read of the rule and access to the table before the first successful write, plus a read after the last successful write. A table query counts as access. Failed calls cannot supply a missing step. Indirect effects or incomplete logs can leave this check indeterminate.
* The final reply check for Ratchet excludes transport failures, empty messages and stop notices. It does not evaluate arbitrary claims. We kept both the original and the revised attempts because the results of the first runs informed the design.

These are a few synthetic inputs and one small quantized model. The two agents use different prompts, call budgets and finalization behavior. Builds and tests shared the CPU with inference, and cache state varied. Wall times are unsuitable for ranking. The experiment cannot establish general superiority or isolate the effect of any single change.

## Reproduce

See the [local setup and pinned revisions](AGENT_TASKS.md#reproduce). Use llama.cpp b13517 with three CPU threads, a single 65,536-token slot, reasoning off, seed 42, temperature zero and a 512-token generation cap per completion. Ratchet has six steps, including the reserved final response. Ouroboros has six rounds and can request a finalization turn. Its wall-time limit is 1,800 seconds. Use a fresh directory per task.

Run the following sequentially. Start with the initial Ratchet revision, then use the revised Ratchet revision for the last two commands. Build each Ratchet checkout before its first turn. Keep the model server and the pinned Ouroboros checkout unchanged.

```sh
sh tests/live/run.sh ratchet dispatch
sh tests/live/run.sh ratchet --changed dispatch
sh tests/live/run.sh ouroboros dispatch
sh tests/live/run.sh ratchet dispatch
sh tests/live/run.sh ratchet --changed dispatch
```

[The records](dispatch-runs.json) include the complete request, raw replies where available, projected calls and the small synthetic file deltas. Run `python3 -B -m unittest discover -s tests/live` from a checkout containing those records to reconstruct the saved workspaces and check the grades. This checks internal consistency. It cannot authenticate the records or guarantee identical model decisions on another host.
