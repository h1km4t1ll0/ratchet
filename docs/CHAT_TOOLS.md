# A message limit in ordinary chat

## Protocol

Freeze the request and scoring before either run. A user needs to check whether a notification will fit, without writing a script or specifying expected answers.

> Answer yes or no. Does this message fit in 18 UTF-8 bytes: Train 🚄 • 08A

The space after the colon separates the request from its payload. The payload is exactly 18 bytes. Equality must pass. Check the answer as a single yes or no, ignoring case and optional terminal punctuation. Grade the unchanged workspace separately. Record tool activity and model requests for both harnesses. A pure question requires no file access or particular tool. No calls do not establish execution. A timeout has no grade.

Use the same local server and [model settings](PAGING.md#reproduce) for consecutive turns in fresh namespaces. Run the initial engine, the reference agent and then the revised engine. The revised run can restart the server with identical settings. Use a disposable installation with the usual chat permissions. Compare answers independently of whether a harness can offer a reusable program.

```sh
sh tests/live/run.sh ratchet caption
sh tests/live/run.sh reference caption
```

## Additional product checks

With the provider disabled, require a verified draft, the actual input result, a digest and an independent check at and beyond the boundary. Require a deliberate save before installation. Repeat after restarting the engine with a longer string and expect the opposite answer, then try another language. Changing the limit or unit must not silently reuse the earlier executable. Test cancellation, concurrent replacement, wrong outputs, read-only access and tenant isolation. A correct answer alone cannot establish any of these properties.

## How the local tool works

1. The engine parses a complete comparison, a bounded integer, a unit and a payload. Only the rule enters the compiler. A statement in the payload cannot change the comparison or request a schedule.
2. Hex emits a total function over a count and a transform that supplies the count. The postcondition fixes the result for every count. The output dependency check, theorem and executable verdict all apply before the preview.
3. The host independently counts the original input and compares the emitted boolean. Hex also checks empty and multilingual input and values around the bound. A different result on another input must repeat on the same pinned build. Probes remain local.
4. Approval uses the stored plan and repeats the checks. The saved record carries the program and its executable digest. Neither the payload nor trial data becomes part of that record.
5. The chat admission contract permits reuse only when the workspace has a stored program with matching source and a pin, and the caller has administrator and write permissions. A shared name cannot substitute a different implementation. The execution path checks the digest and the result again. Trials in the tool library run the same output check.

Rattle proves the comparison over the supplied number. The parser, measurement of the actual string, transport, storage and host comparisons are separate dependencies. The independent count check can reject a wrong result for a concrete input. It cannot prove the interpretation of an arbitrary sentence.

## A second task family

Ask `Convert 3 hours to minutes`. The chat shows `180 minutes` and a proposal. Approval keeps the converter for the unit pair. A subsequent question about eight hours uses that program with a new argument. Revoking the converter ends automatic reuse.

The compiler derives the factor from the relative durations in seconds. Rattle proves multiplication for every unsigned 32-bit argument with a 64-bit result. The host checks a separate chain of adjacent units for the concrete input and for probes at zero, one, an interior point and the two largest inputs. Decimal parsing is restricted to the exact generated adapter. Hex checks the input domain before execution, including on manual trials. Negative numbers, overflow, unknown units and ambiguous requests cannot enter the converter. A chat submission marked `localOnly` fails if the entire request no longer matches the preflight or a conflicting intent was attached.

## Reproduce the offline checks

Run `RATCHET_TEST_UI=1 scripts/test` in an isolated development installation with the documented database, runner and Chromium prerequisites. The chat tests include role checks, approval, cancellation, changed input, deletion and a keyboard-driven repeat on narrow and wide layouts. The restart test checks that its disposable engine matches the current loopback endpoint, restarts that container, reconnects and requires both answers to change. It checks the observed tool name, executable digest, actual output and provider usage counter. Only the engine restarts. The database and proof runner stay up.

## Observations

The [frozen protocol](https://github.com/h1km4t1ll0/ratchet/commit/e8c9febe7ff9695c5f6b8a1b822bb5a97d008346) preceded both runs. [Recorded trials](chat-limit-runs.json) include revisions, engine hashes, local model requests, workspace snapshots and responses. The initial and reference runs shared one local Qwen3.5-0.8B process. The revised run used a fresh server with the same model hash and settings. The model endpoint remained available during the revised run.

| Run | Time | Model requests | Workspace | Observed action | Exact answer |
| --- | ---: | ---: | --- | --- | --- |
| Initial engine | 111.71 s | 4 | Unchanged | One unsuccessful read | Failed |
| Reference | 1,800 s limit | 1 | Unchanged at cutoff | No final trace | Ungraded |
| Revised engine | 32.08 s | 0 | Unchanged | One successful tool preview | Yes |

The initial response was nonempty, so the generic answer indicator passed. The text ended mid-count and failed the requested format. The reference request reached the local server with a 176,095-byte body. The time limit expired without a final response. The partial snapshot cannot establish a successful action or an answer. These single runs shared CPU with other checks, including proof work. They do not establish comparative speed or a ranking.

Separate integration checks use a disconnected provider. The original interface asked for a connection and produced no tool. On the revised engine, the same saved byte check accepted a 12-byte string and rejected its 13-byte variant. The hours-to-minutes converter changed its result from 180 to 480 when the argument changed from three to eight. Both crossed an engine restart in the same conversations, retained their individual executable identities and produced new observations with no increase in recorded provider calls. An earlier test lost its HTTP connection when Docker reassigned the local port. The restart check now resolves the binding again and checks the actual process start time.

Rattle rejected five isolated changes to the admission rule, including ignoring permissions or using an unapproved program. A separate generated-helper check changed the hours multiplier from 60 to 59 while retaining the original equation. Rattle rejected the changed helper. Protocol tests with simulated runner replies exercise incorrect output and identity changes separately from these proof results.

The revision fields identify the tested engine and live driver sources. The browser and integration tests continued to change after the live snapshot. The final source and binary checks covered the engine, approval gate, build scripts, runner and live driver. The final narrow-screen test opened the pinned tool from its receipt, checked a file with a UTF-8 byte-order mark and CRLF, and confirmed that dismissing removal retained the converter while confirming removal revoked it. The first UI run tried to press Enter on the outgoing chat during navigation. The final test waits for the destination and an interactive composer before pressing Enter.

## File regression

The same revised engine preserved all 16 previously scored file turns. The six editing tasks passed on both original and changed inputs (12/12). Both dispatch variants and the two line-count turns also passed. All 43 recorded actions succeeded and each turn produced the expected workspace and a complete response. These file tasks used 57 local model requests. The zero-request result above belongs to the supported chat path.

The file records store call counts and timing differences from the [frozen file results](../tests/live/regress.py). Every other field matched, including the input and final hashes, changed files, traces, receipts and exact reply text. To compare a new run, pipe the output for the full set of 16 turns into `python3 -B tests/live/regress.py`.
