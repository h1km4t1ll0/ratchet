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
