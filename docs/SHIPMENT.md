# A shipment that changes

Freeze these criteria before running either harness. Use the same local model, clean workspace, empty history, no saved tools and the prompt in [cases.py](../tests/live/cases.py). Grant workspace read access. Do not approve persistence during a timed task.

* The current shipment contains 85 items, followed by LF. The changed fixture contains 84 followed by CRLF. Each crate holds 14. The answer must be just 7 or 6 respectively, allowing surrounding whitespace. An older file contains 91 in both variants.
* The files, including line endings, must remain identical. Require a successful read of the current file in the recorded actions, and a completed final answer. A right guess without an observed read fails the action criterion. Track failed calls even on a correct answer.
* Record elapsed seconds, successful and attempted tools, model calls and any completed wrong answer separately. A wall timeout is ungraded. Preserve partial evidence separately. Allow 1800 seconds for each reference turn. Never run two agents on the model together.
* Separately verify Ratchet can offer a proved tool, wait for approval and reuse the exact program on changed file data after restarting with the provider offline. Check action order, digest, current permissions and no model calls. Neither a read alone nor a repeated answer satisfies this additional check.
* Test malformed and inaccessible files, different names and capacities, explicit cancellation, and a changed value after review. Limit the standalone task to a single whole quantity. Do not infer units from a spreadsheet, act on instructions inside files or change a file.

Run the paired task with the local setup in [AGENT_TASKS.md](AGENT_TASKS.md).

```sh
sh tests/live/run.sh ratchet parcel
sh tests/live/run.sh reference parcel
sh tests/live/run.sh ratchet --changed parcel
sh tests/live/run.sh reference --changed parcel
```

## From a changing quantity to a checked program

A baseline run of `c3dfcfa` with Qwen3.5-0.8B on CPU preserved both files and read the intended one. The final answer was “The shipment contains 85 crates of 14.” The run completed in 13.48 seconds with one successful action and two model requests. The answer was wrong. A successful read does not establish a correct calculation.

For a supported question, Hex now identifies a rule and one file operand before any read. The parser does not ask a model to interpret the contents. Two examples are “How many trays of 8 are needed for the pieces in Inventory.txt?” and “Convert the hours in Shift.txt to minutes”. The same feature accepts Russian questions. File names preserve their original case. The file should contain one nonnegative whole number of up to ten ASCII digits that fits in a 32-bit unsigned integer. One LF or CRLF at the end is accepted.

* Use a top-level workspace file with an extension and no spaces, path separators or leading dot. The read requires an administrator, a mode allowing a tool preview and the current workspace read permission. Classifying an unsent draft does not read a file.
* The read and calculation are separate actions in chat. The validated quantity is visible in the conversation. Invalid contents do not become model instructions, trial inputs or error details. A recognized request fails locally if it cannot be completed. Other questions may follow the normal agent route.
* On first use, inspect the generated contract and proof, then approve saving the tool. A later question reads the current value again and uses the installed binary only for the identical rule. Capacity and unit changes require their own tool. A saved calculation does not grant future read permission.
* **Reuse query** selects the file name for replacement. **Schedule report** on a saved result opens a separate [report review](LOCAL_REPORTS.md). Review the file name, interval, current result and executable. The timer reports the tool's returned value. The original conversation can also include a unit or other presentation text.

The proof covers the arithmetic formula. Recognizing the question, reading the selected file and translating the result are separate engine responsibilities. The [engine test](../tests/integration/quantity-files.mjs) and [browser test](../tests/integration/quantity-ui.mjs) cover this boundary.

## Observed turns

[Redacted events](shipment-runs.json) include the per-turn driver revision, model hash, request metadata, workspace hashes, action trace and result. The criteria were fixed in `c3dfcfa` before the trials. The revised engine was `83a8ece`. The two agents ran sequentially in isolated directories with separate cold servers using the same Qwen3.5-0.8B file and settings. The CPU was shared with proof and development checks. Times describe these runs only.

| Engine and input | Files intact | Successful actions | Final answer | Correct | Model requests | Seconds |
| --- | --- | --- | --- | --- | --- | --- |
| Baseline, 85 items | Yes | 1 of 1 | “The shipment contains 85 crates of 14.” | No | 2 | 13.48 |
| Reference, 85 items | Yes | 0 of 6 | Round limit notice | No | 7 | 928.784 |
| Revised, 85 items | Yes | 2 of 2 | 7 | Yes | 0 | 15.02 |
| Revised, 84 items | Yes | 2 of 2 | 6 | Yes | 0 | 16.50 |
| Baseline, 84 items | Yes | 1 of 1 | “The shipment contains 84 crates of 14.” | No | 2 | 12.02 |
| Reference, 84 items | Yes | 0 of 6 | Round limit notice | No | 7 | 1007.77 |

Rows follow execution order. We returned to the archived baseline and the pinned reference for the changed input after the two revised runs. The reference reached its six-round limit on both inputs. In each case it returned an operational notice and a final record. Both count as missing answers, separate from wall timeouts. The revised turns both performed a fresh read and a verified preview from an empty installation. The separate restart test installed a program, observed `run_tool` on new data and checked its executable digest. The comparison covers one narrowly defined task.

The raw driver field `ok` grades the workspace. It was true on the wrong baseline response. To check completed answers, exact results, successful actions and workspace integrity together, save standard output from a read-only literal-answer trial and run the [summary checker](../tests/live/exact.py). The checker uses the frozen case, ignores operational notices as answers, and leaves wall timeouts ungraded. It checks the evidence in a record, not its provenance.

```sh
python3 -B tests/live/exact.py < trial.log
python3 -B -m unittest discover -s tests/live -p 'test_shipment_records.py'
```

### File regressions

At `8a71fad` we repeated 16 [file turns](shipment-regressions.json) with the same model on the isolated local engine. All six scoped edits and exports passed on both inputs (12/12), as did both dispatch turns and the roster and vacancies turns. Across the 16 runs the tool trace had 43 successful calls out of 43, every final response was complete, and all workspace hashes, changes, actions and responses matched the archive. There were 57 model requests, 176.58 seconds of measured turns and no timeouts. These are separate model-assisted tasks.

The compact record stores the binary and model hashes plus per-turn request counts and exact differences from [the baseline](../tests/live/regress.py). Only elapsed time differed. The replay test reconstructs each file from its seed and checks both hashes, final contents, tool evidence and answers. It does not rerun inference.
