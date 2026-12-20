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
