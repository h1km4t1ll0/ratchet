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
