# Matched file tasks

The [CLI](bench.py) measures Ratchet and the [pinned reference agent](../tests/live/reference.json) on the same 30 inputs. Run it from the checkout root with Python 3.10+ on Linux or macOS.

```sh
python3 -I -B benchmarks/bench.py plan
python3 -I -B tests/test_benchmark.py
```

These commands work offline with the Python standard library. The plan lists both agents, prompts, input hashes, order and limits. Tests use synthetic transcripts. Neither command measures agent performance.

Without a live model, import original matched logs from both drivers and run `report`. Without logs, leave the comparison unmeasured. [Reproduction and grading](../docs/BENCHMARK.md) covers setup, private evidence, the live runner, offline imports, costs and regression checks.
