# Can the checker catch a wrong answer before running the program?

In this example, both implementations say that zero is empty. One also accepts seven. A successful demonstration on zero cannot distinguish them.

```rattle
#[total]
fn empty(n: usize) -> bool
    ensures { result ≡ eqb n 0 }
{ n == 0 || n == 7 }
```

[Try this example](GUIDE.md#check-a-rattle-program) in a new Ratchet chat. The contract says that the answer is true exactly when the argument is zero. Rattle rejects the implementation during the theorem step. No preview process starts for that program.

## Results

The test starts with a new Ratchet workspace and a cold runner. It uses no model. We ran [Ratchet 78ec7ee](https://github.com/h1km4t1ll0/ratchet/commit/78ec7ee29d2b5f92a82de450961b4b1bc6b6d2c2) with [Rattle 3237c14](https://github.com/anthropics/rattle/tree/3237c1496bb7566637d2bacf51c67d8c984d4e56) and two functions from [Ouroboros 7.13.3](https://github.com/razzant/ouroboros/tree/6c21473b74007d93dcd2b13f58215c66f116f217) with Python 3.12.14. The rows appear in test order. Each Python execution checks a runtime assertion and the exact printed answer.

| Program | Ratchet before execution | Ouroboros Python syntax check | Python runs on 0, 1, 7 |
| --- | --- | --- | --- |
| First run, correct equality | Verified | Accepted | Pass, pass, pass |
| Missing right operand | Rejected | Rejected | Skipped |
| Inverted equality | Rejected | Accepted | Fail, fail, fail |
| Accepts both zero and seven | Rejected | Accepted | Pass, pass, fail |
| Restored original equality | Verified | Accepted | Pass, pass, pass |

**Ratchet caught both logic errors before execution.** The Python syntax check caught neither. That check uses Python’s `compile`, which accepts syntactically valid code with a failing runtime assertion. With all three example inputs, the Python runtime checks also detected both errors. With only 0 and 1, they missed the second error.

## What this measures

* [The Ratchet test](../tests/compare.mjs) submits complete scripts to `verifyScript` and `previewScript`. It requires a named open goal for each wrong implementation. Both endpoints must reject the program. The corrected program must produce the original executable digest and sample output. A second verified script probes all three inputs.
* [The Python test](../tests/compare_preflight.py) extracts the pinned [Python syntax checker](https://github.com/razzant/ouroboros/blob/6c21473b74007d93dcd2b13f58215c66f116f217/ouroboros/tools/skill_preflight.py#L198-L210) and [exact output matcher](https://github.com/razzant/ouroboros/blob/6c21473b74007d93dcd2b13f58215c66f116f217/ouroboros/tools/verify.py#L189-L203) after verifying the source file digests. It invokes the original functions in isolation. The test driver runs the fixed Python examples and checks their exit status. It never imports the rest of the agent.
* The repair in this table is a deterministic source replacement on both sides. [Separate Ratchet tests](../tests/drafts.mjs) use scripted model replies and a real verifier to exercise automatic repair. We did not measure the ability of a model to invent a correct fix.
* The comparison covers two specific checks in different languages. Ouroboros also supports [agent-declared checks and recorded results](https://github.com/razzant/ouroboros/blob/6c21473b74007d93dcd2b13f58215c66f116f217/ouroboros/tools/verify.py#L1-L11). We did not run its full review, approval or installation flow. This experiment gives no ranking for general agent reliability, setup time, speed or usability.
* The result depends on the explicit `ensures` clause. A missing or incorrect contract can leave a wrong result unchallenged. See [proof scope and assumptions](ARCHITECTURE.md#what-rattle-checks).

## Reproduce

Use the [development setup](DEVELOPMENT.md#build-and-test) and Python 3.10 or later. Run from the repository root with a local Docker database. The test reads the exact Git blobs from a separate checkout.

```sh
./ratchet up
ouro=$(mktemp -d)
git -C "$ouro" init -q
git -C "$ouro" fetch --depth=1 https://github.com/razzant/ouroboros.git 6c21473b74007d93dcd2b13f58215c66f116f217
RATCHET_COMPARE_OUROBOROS="$ouro" ./ratchet test
```

Look for five `COMPARE` lines. Each records preflight acceptance and Python results in input order. To run just the Python arm, use `python3 -I tests/compare_preflight.py "$ouro"`. The ordinary test suite needs no Ouroboros checkout.
