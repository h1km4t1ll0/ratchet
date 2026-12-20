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
