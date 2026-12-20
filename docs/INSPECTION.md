# Inspecting CSV exports

The [predeclared task and grading rules](AGENT_TASKS.md#inspection-protocol)
cover a label and a numeric limit on different columns. The [fixture commit](https://github.com/h1km4t1ll0/ratchet/commit/18bb791597276df5bdbb239ae9bf8627714eff31)
precedes the inspection trials. The changed version reverses the predicates,
moves the columns, replaces the category and switches from an inclusive
lower bound to an exclusive upper bound. No other files may change.

| Variant | Rule | Required bytes in review.txt |
| --- | --- | --- |
| Original | amber, mass ≥ 8 | `Z3,F1,V4` |
| Changed | blue, mass < 15 | `H5,C9` |

## What an exact readback can miss

We drove the real engine with [scripted tool requests](../tests/muse.mjs)
in a separate synthetic shipping workspace. The old executable accepted
`units>=10` when the policy also required `zone=east`. It wrote and read
`S2,S1,S4`, including a western bin, and emitted an eight-byte receipt.
In a second test the table changed after the five-byte save. The old
engine still issued a receipt for `S2,S4`. Neither test contributes to
the model scores.

The revised engine rejects the incomplete query before saving. It also
blocks a subsequent out-of-order write. If the table or rule changes
after a successful save, it retains both the user's change and the
output but withholds the receipt. The [contract](../gate/src/lib.rt)
checks the supplied column indices, value and interval comparisons and
freshness flag. It cannot prove the interpretation of arbitrary prose
or exclude edits after the last snapshot. See the [supported grammar](ARCHITECTURE.md#checking-a-two-sided-numeric-rule).

## Confirmations

The baseline completed both dispatch and pickup variants. The dispatch
replies acknowledged creation without mentioning verification. The pickup
replies returned the requested tickets verbatim. On inspection, the original
workspace and the calls passed, but the answer was only `review.txt`.
On the changed inputs, the baseline completed two reads and one selection.
It did not save a file. The recorder has no selection arguments or rows
for that attempt, so it cannot establish why the model stopped.

For the changed case [the rule check](https://github.com/h1km4t1ll0/ratchet/commit/4f90276be297dd2d6d3a21f00e89042f3ebe2bad)
recovered the five-byte save and readback but the model again returned only
the path. The built-in `answered` flag distinguishes ordinary model text
from the incomplete-turn fallback. It does not grade the requested meaning.

We also sent six separate answer-only diagnostic requests to the local
model with synthetic read results for two unrelated destinations. The
original wording produced a filename with a match status for one, and a
description of reading the second file without a clear match result.
A full example without slots omitted both filenames. An example with a
file and byte-count placeholder produced both names and matching sizes.
These diagnostics do not contribute to any task score. The final prompt
uses that example only for verified confirmation requests. No completion
was substituted for a model response.

## Measured confirmation change

The explicit confirmation variant passed on both inspection datasets.
For dispatch, the new answers went beyond the creation-only baseline
on both datasets. Each final turn had two successful input reads, one
successful selection, one successful write and a successful readback
before a separate tool-free model answer.

| Case | Data | File | Final answer |
| --- | --- | --- | --- |
| Inspection | Original | `Z3,F1,V4` | Saved review.txt and verified that all 8 bytes matched. |
| Inspection | Changed | `H5,C9` | Saved review.txt and verified that all 5 bytes matched. |
| Dispatch | Original | `A27,A09` | Saved page.txt and verified that all 7 bytes matched. |
| Dispatch | Changed | `P07,P01` | Saved page.txt and verified that all 7 bytes matched. |

[Final Ratchet revision](https://github.com/h1km4t1ll0/ratchet/commit/42ab3a87fdbd156da6cdcbd0a14a0ae2192ff601)
passed the file, supported-action and regular-answer checks on 22/22 turns.
This includes all 12 [earlier file turns](SCOPED_EDITS.md) and both
maintenance layouts. There were 81 successful calls out of 81
and 10 matched export receipts. The two pickup replies were exactly
`J8,B1,Q6` and `D4,N7`. We reviewed the requested verification wording
separately from the regular-answer flag. The model answered in its own
turn without tools. The comparison covers this local configuration only.

## Pickup retry

The [prior report](PICKUP.md) retains the timeout on the original dataset
and the provider interruption on the changed dataset. We repeated the
changed request with a fresh isolated drive for the reference agent and the same local
model. The server remained available for all six requests. At the 1,800 s
cutoff there were five settled `compact_context` calls. One succeeded and
four failed. The post-timeout snapshot matched every input byte and
contained no new file. There was no final score. A timeout cannot be
counted as a graded failure.

## Reference agent inspection runs

We ran the [frozen driver](https://github.com/h1km4t1ll0/ratchet/tree/342b4d9049feaa6c78fbf0933faddd0a82bff7e4/tests/live)
on separate fresh drives. The original dataset reached the six-round
limit after 1,527.249 seconds. The proxy counted seven model requests.
Six `read_file` calls succeeded. None of the retained paths identifies
a fixture, so we cannot say which files were read. All input hashes
remained unchanged. No `review.txt` appeared. The trace contains no write
or readback. The final text was a round-limit warning. This is a
scored attempt with no pass on any of the three criteria.

The changed dataset reached the 1,800-second cutoff. The proxy recorded
five model requests. The partial trace contained four successful
`compact_context` calls. All three input hashes were unchanged and
there was no output. The timeout has **no final grade**. We retain the
partial evidence without substituting an answer or counting a failure.

The earlier Ratchet run passed all three checks on both datasets.
Only the original has a scored result from each harness.

## Reproduce

See [the protocol](AGENT_TASKS.md#protocol) for the shared llama.cpp
settings, isolation and six-step budget. The harnesses used the same
single local model slot in sequence. Other work, including isolated
Rattle verification, shared CPU time. Elapsed times do not provide a
controlled performance comparison. These prompts are regression cases
after development use. They do not establish broad superiority.

```sh
sh tests/live/run.sh reference --changed pickup
sh tests/live/run.sh reference inspection
sh tests/live/run.sh reference --changed inspection
sh tests/live/run.sh ratchet inspection dispatch
sh tests/live/run.sh ratchet --changed inspection dispatch
sh tests/live/run.sh ratchet pickup sorting restock maintenance release handoff returns invoice incident
sh tests/live/run.sh ratchet --changed pickup sorting restock maintenance release handoff returns invoice incident
python3 -B -m unittest discover -s tests/live
```

For the prior Ratchet runs use separate checkouts at the recorded revisions.
Build each engine with the pinned Rattle toolchain. At the fixture revision
run `dispatch pickup inspection` together, original then changed. At the
intermediate revision run `inspection` alone, changed then original. The
record groups turns by variant. The final commands above cover the retry
and the full regression suite.

The [recorded runs](inspection-runs.json) include the requested text,
file hashes, synthetic changes, tool outcomes, receipts and model replies.
The [replay tests](../tests/live/test_records.py) reconstruct the files and
check the observed evidence independently of the live services.
