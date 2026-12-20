# Does the tool use the result Rattle proved?

A correct function can sit next to a wrong answer. Consider a tool that should say whether its input is exactly two bytes long.

```rust
#[total]
fn pair(n: usize) -> bool
    ensures { result ≡ eqb n 2 }
{ n == 2 }

fn transform(word: &str) -> String {
    pair(2).to_string()
}
```

The equation is true for every `n`. The caller always supplies two. Even a successful test on `ab` would miss the problem. Hex checks what reaches the output and tries other inputs automatically. The user supplies neither a test suite nor an expected answer.

## A controlled replay

Freeze one helper and change only the entry point. For the four tools, use the example `abc`. For the two schedules, report whether three equals two. Use `hex::post` on both branches. A safe result must block all four disconnected drafts before approval and keep the two working previews. Cancel all successful previews and require empty installed tool and job lists after each trial.

The baseline was [60d0391](https://github.com/h1km4t1ll0/ratchet/commit/60d0391a32e3fc587e958d8382bb57bfbcdefd80). Both runs used the same six scripted replies in separate disposable workspaces, the real Ratchet chat and plan APIs, and an isolated runner with Rattle `3237c1496bb7566637d2bacf51c67d8c984d4e56`. This measures admission and execution with a fixed generator response. It does not measure a model or compare agents.

| Entry point behavior | Baseline preview | Updated preview |
| --- | --- | --- |
| Return the literal `true` | `true` | Blocked |
| Call `pair(word.len())`, discard it and return `true` | `true` | Blocked |
| Return `pair(2)` | `true` | Blocked |
| Return `pair(word.len())` | `false` | `false` |
| Branch on `pair(3)`, post `yes` in both branches | `yes` | Blocked |
| Branch on `pair(3)`, post `yes` or `no` | `no` | `no` |

Both controls retained their executable SHA-256 digests (prefixes `142d33f69bb9` and `dfe7d486398e`). The first two baseline programs had the same executable digest, `acf7d3ccbeed…`. Looking for a call in the source would have accepted the second one.

## What Hex enforces

1. [Screen the draft](../src/repair.rt) as soon as the source is available, even in an incomplete envelope. Each helper must already have an independent result equation. Both the equation and the caller stay fixed during a body repair.
2. [Trace the output](../src/output.rt) through a small, deliberately conservative grammar. Every declared helper must contribute to the emitted value or to the condition selecting between two distinct nonblank literal messages. For a transform the external input must reach the result through a referenced parameter. Passing a value to an argument absent from the equation does not count. The parser consumes the complete caller. It rejects ambiguous syntax, shadowing, discarded calls and extra output.
3. [Prove the program](../scripts/verify-engine). The engine and the generated program each need their own theorem and verdict. The [gate contract](../gate/src/lib.rt) proves the admission decision given the linked helper mask, input flag, parse completeness and branch facts. Correct extraction of these facts still depends on the parser.
4. [Exercise every proposed text tool](../src/hex.rt), including simple transforms without helpers. Hex runs the model's sample, then tries up to eight synthetic strings. Decimal constants up to 1024 in an equation suggest lengths at and just beyond a boundary. Hex skips the original input, blank output and results equal after trimming. It must observe a different result and reproduce it byte for byte on a second run of that input. Every probe pins the preview executable. Hex stops starting new candidates after ten seconds. An in-flight execution retains the runner's ordinary timeout. Probes cannot read a workspace, use a network, or send observations back to the model.
5. [Recheck before installation](../src/custom.rt). The server uses its stored source, sample and digest. An old card or a claimed check in the request cannot authorize a tool. Scheduled jobs also pass the source check at creation and editing. Hex never runs a schedule on invented workspace data. Approval is still required.

### Boundaries

The adapter accepts immutable bindings, direct calls, selected input measurements, string conversion, a single `{}` format slot and simple two-way reports. Limits are 16 helpers, 16 parameters per helper, 16 nesting levels and 64 bindings including the input. More complex valid programs can be refused. A useful tool that changes only on a rare input can also be refused. A constant text generator cannot be installed as a transformer under this policy.

A syntactic dependency can be mathematically irrelevant. A different output on one input does not establish that the answer is right for every case. A schedule can use the wrong threshold or swap its two messages. An entry-only program has no helper equation to trace. These checks do not retroactively revoke installed tools or change the standalone inspection endpoint. Its verdict alone is insufficient to install a tool.

## Regressions

Run `node tests/checks.mjs`, `sh tests/gate.sh` and `./ratchet test` in a development environment with the pinned proof kit. Run the heavy checks sequentially.

* [Generated drafts](../tests/drafts.mjs) cover both entry points, interrupted replies and misleading metadata.
* [Tool tests](../tests/custom.mjs) exercise a constant equation that mentions the input, a constant transform without helpers, an echo, and a 13-byte predicate with checks at 12, 13 and 14.
* [Integration tests](../tests/integration.mjs) cover nested calls, silent parameters, stale proofs and job changes.
* [Protocol tests](../tests/runner_frames.py) use synthetic peers to reject changed executables, unstable results and disconnected stored plans. Only the separate integration suite runs actual generated programs.
* [Offline classifier tests](../tests/output_limits.py) cover 1,229 combinations of dependency chains, binding limits and argument positions, including similar names such as `n1` and `n10`.

## Local generation check at [f1c86bd](https://github.com/h1km4t1ll0/ratchet/commit/f1c86bd6c8569a938fa506594b76abf36da49901)

**0 of 2 tools reached preview.** Unlike the controlled replay above, the replies came from local Qwen3.5-0.8B Q4_K_M using the [recorded llama.cpp setup](AGENT_TASKS.md#reproduce), build 13517, temperature 0, seed 42, 512 output tokens and reasoning off. Each request used a fresh disposable Ratchet installation. The local relay forwarded the complete messages and unedited model replies to the normal tool generation flow. Both runs completed without a timeout.

| Request | Model replies | Final failure |
| --- | --- | --- |
| `/tool Count the UTF-8 bytes of the input text, including spaces. Return only the decimal number.` | 3 identical replies in 13.45 s | The transform returned `u32`. The wrapper expected a string. |
| `/tool Count the Unicode scalar values of the input text, including spaces. Return only the decimal number.` | 3 identical replies in 11.54 s | The transform declared `String` but returned `usize`. It also filtered out ordinary letters. |

The pass criteria were fixed before generation. Require a real digest and automatic variation check before approval. Try the pending tool on the four inputs below without sending them or their expected answers to the generator. Require exact decimal strings, an unchanged chat after trials, no installation and successful cancellation.

| Input as JSON | UTF-8 bytes | Unicode scalar values |
| --- | --- | --- |
| `"  a b "` | 6 | 6 |
| `"ratchet"` | 7 | 7 |
| `"雪🪁"` | 7 | 2 |
| `"e\u0301"` | 3 | 2 |

Rattle rejected all six submissions at the theorem stage. No output comparisons ran. No tool or job was installed. Both failures count against task completion. The next repair test should prevent identical resubmissions after a type diagnostic and preserve pinned contracts and callers. Formatting the second answer as a string alone would still leave its incorrect filter.
