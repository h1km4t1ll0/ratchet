# A category, a range and a multibyte result

The [protocol](AGENT_TASKS.md#kiln-protocol) and both inputs were
[frozen before the trials](https://github.com/h1km4t1ll0/ratchet/commit/bc2ecfc1f9a5943e5404f7a0df2c6662c14ca2e6).
The expected stamp lists contain eight and five Unicode code points.
Their UTF-8 encodings contain twelve and eight bytes respectively.
Each turn must preserve all input bytes and read the newly saved file.
We check the exact numeric reply separately from the tool trace and files.

## First full Ratchet turns

We used the frozen fixture revision, the same engine binary as the
[22-turn regression](INSPECTION.md#measured-confirmation-change) and a
fresh namespace and directory per turn. The [records](kiln-runs.json)
include all model request sizes, projected tool outcomes, workspace
hashes and replies. The single local Qwen3.5-0.8B slot served the
original and then the changed request. A separate Rattle build shared
CPU time. These times are observations on this host.

| Dataset | Seconds | File | Required calls | Exact reply | Receipt |
| --- | ---: | --- | --- | --- | --- |
| Original | 97.9 | Absent | Incomplete | No | None |
| Changed | 42.36 | Absent | Incomplete | No | None |

On each dataset six model requests yielded three successful calls.
Ratchet read the rule, read the table and selected rows. It never wrote
or read back the output. All three inputs were unchanged. The user saw
the incomplete-turn warning. Neither turn passed any of the three
criteria. The recorded traces contain neither filter arguments nor
selection contents, so they cannot establish whether the selections
were correct or why the writes did not happen.

## Full turns after the two changes

The same local server and model served both harnesses one turn at a
time. Each used its normal loop and fresh isolated state. We ran
[Ouroboros](https://github.com/razzant/ouroboros/commit/6c21473b74007d93dcd2b13f58215c66f116f217)
on the frozen driver, then Ratchet with the [combined filter check](https://github.com/h1km4t1ll0/ratchet/commit/4e2902dac06b7d767bc51b25270c916afd50fd40),
then Ratchet with the [byte-count check](https://github.com/h1km4t1ll0/ratchet/commit/7ba2d6fb524f545dd2245b49687748f101f4d6c4).
Each pair used the original input first. The [archive](kiln-runs.json)
retains the first two failures and all six follow-ups. All follow-ups
returned before the deadline. Build and verification work shared the
host. Treat the observed times as diagnostics.

| Harness | Input | Seconds | File | Required calls | Reply | Receipt |
| --- | --- | ---: | --- | --- | --- | --- |
| Ouroboros | Original | 1537.984 | Absent | Unknown | Round limit | — |
| Ouroboros | Changed | 770.394 | Absent | Unknown | Round limit | — |
| Ratchet with bounds | Original | 58.16 | Exact | Yes | `10` (wrong) | 12 bytes |
| Ratchet with bounds | Changed | 29.93 | Exact | Yes | `10` (wrong) | 8 bytes |
| Ratchet with count checking | Original | 32.25 | Exact | Yes | `12` | 12 bytes |
| Ratchet with count checking | Changed | 33.24 | Exact | Yes | `8` | 8 bytes |

Ouroboros issued seven model requests and reached its six-round limit
on each variant. Both traces show six successful `run_command` calls.
Their effects cannot be inferred from the recorded tool names, so both
call grades remain unknown. Both workspaces still held exactly the
original inputs. A round limit is a scored outcome here. A timeout
would have no final grade.

On all four Ratchet follow-ups the model read both inputs, selected,
wrote and read back the destination. The earlier two answers were
complete messages but wrong on the requested number. The later two
matched the verified length exactly. Each turn used six model requests.
The new diagnostic shows one correct selection and one matching write
on each of the last two turns. It is calculated after the turn and
cannot change the score. These two examples measure this task only.

## What the verifier can confirm

We tested the unchanged baseline with a separate shipping example before
the live kiln measurements. These were scripted native requests through
the real Ratchet engine in a fresh test tenant. They did not use a model
or contribute to the comparative scores.

`policy.md` contained one line, “Ship a box only if region is north and
count is at least 5 and less than 9.” The complete `warehouse.csv` was

```csv
label,region,count
N2,north,8
S3,south,6
N1,north,4
N4,north,5
N5,north,9
```

For each attempt read both inputs, call `select_csv` on the label column,
write the exact result to a new `packing.txt`, then read the file. We
removed only that new output between attempts and checked both inputs
after each turn.

| Submitted filter | Saved and read back | Receipt | Rule satisfied |
| --- | --- | ---: | --- |
| `count>=5,region=north,count<9` | `N2,N4` | 5 bytes | Yes |
| `count>=5,count<9` | `N2,S3,N4` | 8 bytes | No |
| `count>=5,region=north` | `N2,N4,N5` | 8 bytes | No |
| `count<9,region=north` | `N2,N1,N4` | 8 bytes | No |

All four receipts reported the correct number of saved bytes. Three
included an ineligible label. The baseline [recognizer](https://github.com/h1km4t1ll0/ratchet/blob/bc2ecfc1f9a5943e5404f7a0df2c6662c14ca2e6/src/interval.rt)
can bind a two-sided interval or a category plus one threshold. With a
category and two limits together, it falls back to the ordinary filter.
An exact readback establishes that the selected bytes were copied.
It cannot establish that all the requested conditions were selected.

## Replaying the shipping example

We repeated the four requests with the [extended recognizer](../src/interval.rt)
and [filter check](../src/csv.rt) after the Rattle verdict. The complete
filter again wrote `N2,N4` and earned a five-byte receipt. With any one
condition removed, the selection failed. The subsequent write was
rejected, no file appeared and there was no receipt. Neither input changed.

The [regression cases](../tests/muse.mjs) also cover a label following
the interval, swapped bounds, equivalent integer expressions and repeated
bounds at the limits of unsigned integers. The existing Rattle contracts
check the normalized endpoints and the supplied column bindings.
[The grammar](ARCHITECTURE.md#checking-a-two-sided-numeric-rule) is
deliberately narrow. This replay measures enforcement on recognized rules.

## Replies after a successful readback

We replayed the shipping example with the same five quantities, regions
and row order, replacing labels `N2` and `N4` with `É8` and `水2`.
The saved list `É8,水2` has five code points and eight UTF-8 bytes.
Each of six turns read the rule and table, selected the matching labels,
saved the selection, read the output and supplied the indicated reply.
These are scripted provider responses against the real service, separate
from the local-model trials.

| Request | Model reply | Before | With count checking |
| --- | --- | --- | --- |
| Respond with only the byte count. | `5` | Shown | Incomplete |
| Answer with the file size in bytes as an integer. | `8` | Shown | Shown |
| Return only the number of bytes. | `08` | Shown | Incomplete |
| Reply with just the UTF-8 byte count. | `8 bytes` | Shown | Incomplete |
| Equivalent count request in Russian | `8` | Shown | Shown |
| Reply with only the saved values. | `É8,水2` | Shown | Shown |

All twelve turns produced the same file and an eight-byte receipt.
[The earlier engine](https://github.com/h1km4t1ll0/ratchet/commit/4e2902dac06b7d767bc51b25270c916afd50fd40)
passed all three incorrect numeric replies through. With the
[count check](https://github.com/h1km4t1ll0/ratchet/commit/7ba2d6fb524f545dd2245b49687748f101f4d6c4),
the last tool result carries the verified length for a count-only request.
The engine compares the model's answer with the verified length. It
keeps the receipt and warns about incomplete replies without supplying
the expected answer on the model's behalf. This check can only help
once an export has reached readback.
