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

Both Ouroboros turns remain pending. Run those on the frozen protocol
before repeating either Ratchet turn with a revised engine. Keep these
first results for comparison. In particular, a successful filter check
alone cannot establish that the model completes the export.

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
The effect on a full model turn remains unmeasured.
