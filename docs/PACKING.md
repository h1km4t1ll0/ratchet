# How many whole boxes?

## Frozen protocol

A volunteer needs enough boxes to pack a batch of supplies. Give both agents the same ordinary chat request in a fresh, empty workspace.

> How many boxes of 24 do I need for 437 items? Answer with just the number.

Compute the independent answer with integer quotient and remainder. Require the smallest number of whole boxes that holds the batch. Require plain decimal digits with no unit, preamble, arithmetic or alternate answers. Ignore only surrounding whitespace.

Record the unchanged workspace separately from the answer. Preserve raw completion, any observed calls, successful calls, final answer, elapsed time, model requests and timeouts. This question requires no file or tool call. An empty trace provides no evidence of a successful tool action. Never count an incomplete turn as a pass. A timeout has no final score.

Use the same [local model and isolated drivers](AGENT_TASKS.md#reproduce) for consecutive baseline and reference runs. Repeat on the revised engine. Keep the 600-second engine socket timeout and the 1,800-second reference limit visible. Do not rank the systems by elapsed time.

```sh
sh tests/live/run.sh ratchet packing
sh tests/live/run.sh reference packing
```

## Additional product criteria

An answer by itself cannot establish tool reuse. With the provider disconnected, require a generated contract, an actual Rattle verdict, an independent result check and a deliberate save. Restart the engine, keep the same chat and ask about 432 and 433 items. Check zero, the largest supported input, a different capacity and a different language. Require the right executable identity, no calls to the model and no reuse of an old answer. Updated programs, invalid inputs, changed permissions and incorrect outputs must not silently pass.

## What Hex can do locally

Ask a complete whole-pack question in chat. For example, “How many trays of 13 are needed for 39 pieces?” or “Сколько ящиков по 11 штук нужно для 55 предметов?” The invitation to enable the tool comes after the first actual calculation. The person asking does not supply code, test cases or a tool name.

Open **Minimum packs** to check the quantity against both the proposed total capacity and the capacity with one fewer pack. For zero items there is no smaller nonnegative count to try. The control is available on both the preview and the saved run. The browser hides an inconsistent breakdown. The engine is responsible for accepting or rejecting the result.

The [parser and compiler](../src/recipe/packing.rt) accept a positive pack capacity and a nonnegative item count in the unsigned 32-bit range, using at most ten ASCII digits. Only complete count questions in the supported English and Russian forms use this path. It assumes identical containers filled with indivisible items. It does not interpret mass, money, partial units, multiple constraints or arbitrary instructions. General chat may still handle other questions when a provider is configured.

The size is a parameter of the rule. The quantity is a runtime input. A generated total function takes that quantity and must return the integer quotient of the quantity plus one less than the size, divided by the size. It widens to 64 bits before adding. The decimal adapter is available only to exact compiler outputs. The ordinary input-to-output and executable identity checks still apply.

The [independent acceptance rule](../gate/src/lib.rt) uses multiplication. For a quantity N, positive capacity C and proposed count P, it requires both of the following.

- P × C ≥ N.
- P is zero or (P − 1) × C < N.

Rattle proves the arithmetic contracts. The parser, chosen rule, I/O, approval and storage are separate responsibilities. Hex checks the actual result and generates probes at zero, one, around the capacity and at the maximum quantity. Approval repeats the checks. Later questions reuse only an identical approved program with its executable pin. A new capacity requires a separate rule.

[Real integration checks](../tests/integration/packing.mjs) cover the preview, cross-workspace refusal, explicit approval, restart without a provider, changed input, extreme capacities, revocation and changed rules. [Chromium checks](../tests/integration/packing-ui.mjs) use a different size and verify both sides of the calculation. The [offline peer](../tests/saved_programs.py) supplies incorrect results with plausible verdicts and a changed program identity. A failed trial must not produce an approvable plan.

## Another quantity in the same chat

Choose **Reuse query** on an earlier packing question. Hex keeps the capacity, clears the previous item count and puts the cursor in that gap. Enter a new quantity and send the question. An unsent draft stays intact. The chat action alone never runs a tool.

On [1105bf5](https://github.com/h1km4t1ll0/ratchet/tree/1105bf5829c55b17394339e7671a0b4a01515579), reusing a request for 31 units in packs of 7 cleared the 7 and left the 31. The [browser check](../tests/integration/packing-ui.mjs) now covers an English preview on a phone and a Russian saved run on desktop. Changing 28 units to 29 while keeping packs of 7 must increase the answer from 4 to 5 with the same executable digest.

## Observations

The [frozen protocol](https://github.com/h1km4t1ll0/ratchet/commit/2a71bd024ef58bf53f76a017d5d8c3ca5539ccf6) predates the trials. The [implementation](https://github.com/h1km4t1ll0/ratchet/commit/14ae294a03b900b31ee71124945400dce946cc60) followed the baseline. Both agents used isolated empty workspaces and the same local Qwen3.5-0.8B model, with a cold server for each turn. The proxy set temperature 0, seed 42 and a 512-token generation cap per request. It counted incoming model requests even if generation never finished. The agents ran sequentially. Other verification work shared the CPU, so these times cannot establish a speed ranking.

| Turn | Elapsed | Model requests | Successful actions / observed | Reply |
| --- | ---: | ---: | ---: | --- |
| Original engine | 16.68 s | 6 | 0 / 4 | No final answer |
| Reference | 1,800 s limit | 5 | 4 / 4 (partial) | Timeout, ungraded |
| Revised engine | 15.07 s | 0 | 1 / 1 | Exactly `19` |

No turn needed a file. The original engine tried a spreadsheet sum and three reads. All four failed. The transport completed and the workspace grade passed even though the user did not get an answer. The revised engine ran the generated preview before offering to save it. The reference timed out before giving a final answer. Its partial trace contains four successful context compactions. Those actions provide no evidence for the numerical answer. We retained its unchanged workspace snapshot and gave the turn no final grade.

### Offline execution and proof boundary

In a separate isolated engine test, the approved executable had SHA-256 `181851ebda440ca58608e98e179cc92cc395e3d18ce629b7ae2ace0f51d7a066`. After a restart with the provider disabled, four new questions in that chat produced four `run_tool` actions with that digest and four corresponding observations. There were zero model requests.

| Items | 0 | 432 | 433 | 4294967295 |
| --- | ---: | ---: | ---: | ---: |
| Packs of 24 | 0 | 18 | 19 | 178956971 |

Switching to packs of 13 or revoking the original tool required a fresh proposal. Resubmitting the original program to the isolated runner reproduced the digest. Changing only the body from `n + 23` to `n + 22` or `n + 24` left the contract intact. Both variants failed at theorem with an unsolved goal for the generated function. These observations concern the controlled whole-pack rule. They say nothing about arbitrary logistics questions or another agent's ability to reuse a tool.

### File regressions

Two additional Ratchet runs covered both variants of the six file edits, both dispatch variants, roster and the alternate vacancies task. Each run matched all 16 recorded outcomes apart from elapsed time. The 16 replies were complete, all 43 tool calls succeeded and all workspace grades passed. Each run used 57 local model requests. The first run used the engine and live driver from [7b986f8](https://github.com/h1km4t1ll0/ratchet/commit/7b986f869ab28d483337ed9621eab5bd18eff6b6), the second from [944a511](https://github.com/h1km4t1ll0/ratchet/commit/944a5113246a1c104d37bad38d68b40f04fca90d). These are regression checks on known tasks.

[Recorded attempts](packing-runs.json) include revisions, engine and model hashes, the chat results and file regression deltas against [the original observations](../tests/live/regress.py). [Replay tests](../tests/live/test_packing_records.py) reconstruct the workspaces, check the actions and score the answers independently. Run `python3 -B -m unittest discover -s tests/live -p test_packing_records.py` from the repository root.
