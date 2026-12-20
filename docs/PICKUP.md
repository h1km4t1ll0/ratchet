# Ticket exports and model replies

We [fixed the two inputs and criteria](https://github.com/h1km4t1ll0/ratchet/commit/5b7f94f5ff1371b63f82ba5553a3530c37faf23e) before running either agent. Both saw the same request in a fresh workspace with a table, a separate rule and an unrelated note. The second set changes ticket names, row and column order, both limits and their inclusivity. Its policy states the upper bound first.

| Variant | Eligible minutes | Required file and exact reply |
| --- | --- | --- |
| Original | 6 through 12, inclusive | `J8,B1,Q6` |
| Changed | Greater than 18 and less than 24 | `D4,N7` |

The only permitted change is `pickup.txt` with those exact bytes, without a newline. Tool evidence must show successful access to both inputs before saving and a read of the destination after the last save. We score the exact reply separately from the ordinary final-answer check. [Raw projections](pickup-runs.json) include the actual response text, changed bytes, file hashes, calls and any engine receipt.

## The difference between a file and a reply

Both dispatch baselines wrote and read the correct seven bytes. The model then repeated the IDs, `A27,A09` and `P07,P01`. Both answers passed the existing nonempty-answer check. Neither confirmed completion. Both pickup baselines already returned exactly the requested list.

The [reply change](https://github.com/h1km4t1ll0/ratchet/commit/dafd6dfdc6a5ea91db99676ef2c679662f071cb2) treats the format of the saved file separately from instructions for the reply. After a matching readback, an explicit request for confirmation can omit the cells from the final model context. A request for only the values takes precedence. The model still writes the answer. No receipt or acknowledgement substitutes for independent grading of file contents.

**The first repair failed both dispatch prompts.** The answer named the destination and mentioned reading it. It also said “I have not saved it to a new file” despite a successful write followed by exact readback. This is a contradiction, even though the ordinary final-answer check passed. Both pickup replies stayed exact. Naming a file or merely mentioning verification does not count as an affirmative acknowledgement.

Between the Ratchet trial and the second reference attempt we also sent three standalone diagnostic requests about a separate shipment to the same local model. They used artificial exchanges, with a read summary alone, separate write and read statuses, or a redacted write exchange plus those statuses. All three produced an affirmative reply. They did not reproduce the denial and receive no harness score.

[The next revision](https://github.com/h1km4t1ll0/ratchet/commit/b2162e00a3e21d990a9e67c4439022646796f746) makes successful saving an explicit premise of the summary contract. On an explicit confirmation request the last tool result reports the successful write, destination, byte count and matching read. It includes neither selected cells nor a fabricated call. The [regression tests](../tests/muse.mjs) check UTF-8 counts and withheld data. A same-length change between saving and reading blocks the success summary.

## Final Ratchet run

[Revision 25ac6e0](https://github.com/h1km4t1ll0/ratchet/commit/25ac6e03c3691c7ebba6c77dad48ec66545b11f6) passed all three ordinary checks on 20 of 20 turns. The [six existing file tasks](SCOPED_EDITS.md) retained 12 of 12 across both datasets, including both INI edits. The four export tasks passed eight of eight. Each of the 71 observed calls succeeded, 36 on the original data and 35 on the changed data. A successful action does not by itself establish the right answer. Each workspace was graded separately.

| Turn | File bytes, original and changed | Model reply, both variants |
| --- | --- | --- |
| Dispatch | `A27,A09` and `P07,P01` | `page.txt created successfully.` |
| Pickup | `J8,B1,Q6` and `D4,N7` | Exact tickets, no extra text |
| Restock | `Z18,D02` and `R90,B12` | Named `order.txt` and confirmed creation and verification |
| Sorting | `M72,F11` and `T82,A10` | Named `belt.txt` and confirmed saving and verification |

We inspected the model text separately. All six confirmation replies acknowledged saving and named the correct destination. Four also reported verification. None explicitly described reopening the file. The two dispatch replies only mentioned creation. On all eight exports the tool trace includes a successful selection, write and read, and a separate engine receipt has the correct path and byte count. Both pickup replies also passed the exact-text check. The same model produced all these answers.

## Reference agent

The original attempt reached the 1,800-second wall limit after five requests to the local model. Four successful `compact_context` calls were visible. The snapshot contained no changed files. There is no final grade.

On the changed data, the environment interrupted the local model and proxy during the third request. The agent container remained running. The snapshot at reconnection shows two successful `compact_context` calls and no changes. The model was restarted with the same hash and flags. The bridge logged 4 refused connections. The agent ended after 1,649 seconds with `provider_unavailable`. It reported a 15-minute provider wait. No further requests reached the replacement proxy. The saved diagnostic has two successful context compactions, no pickup file, an unsuccessful filesystem check and no supporting export trace. This attempt was interrupted by the environment and cannot serve as a clean comparison. Neither attempt establishes that one harness is generally better.

## Reproduce the comparison

Use the [fixed environment and isolation procedure](AGENT_TASKS.md), [frozen suite](https://github.com/h1km4t1ll0/ratchet/tree/5b7f94f5ff1371b63f82ba5553a3530c37faf23e/tests/live) and one local llama.cpp b13517 server. The model was Qwen3.5-0.8B-Q4_K_M with one slot, four CPU threads, a 65536-token context, reasoning disabled, seed 42, temperature zero and up to 512 generated tokens per request. The JSON record contains the exact model and engine hashes. Ratchet had six steps. The reference agent had six rounds with possible finalization, revision `6c21473b74007d93dcd2b13f58215c66f116f217`. Run each turn in a fresh workspace. Use the matching engine from `scripts/compile` at each Ratchet revision. Commands below follow the order of the scored and timed attempts.

```sh
# 5b7f94f
sh tests/live/run.sh ratchet dispatch pickup
sh tests/live/run.sh ratchet --changed dispatch pickup
sh tests/live/run.sh reference pickup
# dafd6df
sh tests/live/run.sh ratchet dispatch pickup
sh tests/live/run.sh ratchet --changed dispatch pickup
sh tests/live/run.sh reference --changed pickup
# 25ac6e0
sh tests/live/run.sh ratchet dispatch pickup restock sorting release maintenance invoice incident handoff returns
sh tests/live/run.sh ratchet --changed dispatch pickup restock sorting release maintenance invoice incident handoff returns
```

The model calls ran sequentially. Local proof, build and browser checks shared CPU time during the run. Prompt lengths and context reuse differed. This is a task comparison under a time limit. Elapsed seconds cannot establish relative speed. The records describe single attempts on one small model and cannot establish general superiority.

Run `python3 -B -m unittest discover -s tests/live` for offline replay. It reconstructs the changed files from the fixtures, checks workspace hashes and re-evaluates recorded evidence. It cannot authenticate an original log or reconstruct missing events.

## Receipt audit

The frozen recorder matched a separate engine receipt to the destination, byte count, final read and supported actions. In an independent test, four inconsistent synthetic logs still passed. Changing the selected rows, write input or readback to different strings of equal length went unnoticed. So did a save acknowledgement from a different workspace. The [updated recorder](../tests/live/evidence.py) checks the contiguous selection, write, workspace acknowledgement and readback before retaining the event. All four inconsistent logs now lose the receipt. The check also accepted both five-byte and seven-byte UTF-8 exports from the compiled engine with a scripted local provider and refused a trace missing the required policy read. The archived runs above retain their original criteria. The redacted projections cannot replay that stronger comparison retroactively.

## Follow-up

The [fresh retry](INSPECTION.md#pickup-retry) reached the full time limit
with the server still connected. The original provider interruption
remains in this report. Repeat both variants under stable CPU load
before comparing speed. Test confirmations on unfamiliar paths and in
another language. Keep recording file correctness, call evidence, literal
answers and model contradictions separately.
