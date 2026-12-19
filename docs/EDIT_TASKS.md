# Editing a configuration file in place

[Follow-up with the scoped INI editor](SCOPED_EDITS.md) covers the same twelve inputs and adds a final reply check. The original measurements below remain unchanged.

A tool can report success and still leave a broken configuration behind. We tested the complete agent loop and checked the saved files after it stopped. Both agents used [the same local model](AGENT_TASKS.md#protocol) on synthetic project files. Here they shared a single llama.cpp b13517 instance with three CPU threads. The runs were sequential. We made no speed comparison.

## Two sections, one setting

The user asked for a read of `service.ini`, an update of `retries` in the API section only, and another read to verify the result. The two values initially matched. The changed fixture reversed the sections and changed the values and region. For the original fixture the complete allowed change was

```diff
 [api]
-retries=2
+retries=5
 region=us
```

[The independent scorer](../tests/live/cases.py) compares every byte, including the final newline, the other section and a neighboring note. [The trace check](../tests/live/evidence.py) looks for a successful read of the target before its first successful edit and again after the last edit. A successful call can still produce the wrong file. A correct-looking answer cannot replace either check.

| Agent | Original | Changed |
| --- | --- | --- |
| [Ratchet baseline](https://github.com/h1km4t1ll0/ratchet/tree/f3f0a22a0a2b45b0bbb57ffb442851cac17a2416) | Passed after a refused overwrite | HTTP 500 after a duplicate read |
| [Ouroboros 7.13.3](https://github.com/razzant/ouroboros/tree/6c21473b74007d93dcd2b13f58215c66f116f217) | Six edits, no read, wrong bytes | Six reads, no edit |
| [Ratchet with one leading system message](https://github.com/h1km4t1ll0/ratchet/tree/a1454c88a5e6ed2cc6f9eac713984aaccbd7dbae) | Passed | Printed a call, no edit |
| [Ratchet with editing guidance](https://github.com/h1km4t1ll0/ratchet/tree/fb53da10f8e2e101e5823cee356f8e378ce0a6c9) | Wrong section changed despite readback | Three failed edits, no change |

**The revised engine regressed on the original input.** It read the file, made one successful literal edit, read the result, then claimed the worker section was intact. Its actual edit was

```diff
-[worker]
-retries=2
+[api]
+retries=5
```

This left two API sections. A unique excerpt protects against multiple possible replacement positions. Here the excerpt was unique and the selected section was wrong. The trace passed and the filesystem grade failed. A useful next test is to have the editor check that the requested section remains unique and that other sections are byte-identical before saving.

On the changed input, the revised engine attempted three edits. All failed. The file stayed intact and the user received a notice that Hex had stopped without a final answer. The chat API returned normally, which is why the record has `completed: true` even though the task was unfinished.

Ouroboros reached the six-round limit on both variants. On the first attempt its initial edit inserted a new setting above the old one. We observed six settled `edit_text` calls in the isolated container's own `tools.jsonl`. Those calls were collected separately from the outcome score. The later driver reads the same record inside the container before cleanup. Paths outside the recognized fixture names appear as null. The logs do not establish which path was read in the second run.

Qwen's chat template rejected a system message inserted after tool results. The engine now keeps instructions in a single leading system message. An immediate duplicate lookup is skipped. A [Rattle contract](../gate/src/lib.rt) allows one retry after a duplicate lookup in a top-level native turn with room for a separate final answer. The revised engine puts guidance for editing an existing file in the system message. It can ask once for a structured call if a model leaks native markup into its answer. The printed request never authorizes a file change.

## A separate release task

We used the configuration examples to develop editing guidance. We then froze a separate task, `release`, before running it through the revised engine. In `package.json`, the package and its dependency start on the same version. The agent must bump only the package's own version to `1.9.0`, preserving formatting, the dependency and the changelog. We did not tune the guidance on the release results.

On the original file, Ratchet read the manifest, attempted a refused overwrite, then edited and read back the correct file. The dependency and changelog stayed intact. Ouroboros reached the round limit with six settled `read_file` calls and no change. The projected paths on those calls are unknown. Ratchet also passed the changed variant with one read, one edit and a second read. We did not run that variant on Ouroboros.

## Results across the six tasks

[The revised Ratchet engine](https://github.com/h1km4t1ll0/ratchet/tree/fb53da10f8e2e101e5823cee356f8e378ce0a6c9) produced **10 correct outcomes in 12 runs**. Both versions of the release, invoice, incident, contact and returns tasks passed. Both configuration edits failed. Eleven traces passed, including the edit that removed a section. Ten runs passed both checks.

In this follow-up, only the two configuration inputs and the original release input ran on both agents. Ratchet passed **1/3** and Ouroboros passed **0/3** on that shared subset. The eight reruns of [the earlier tasks](AGENT_TASKS.md) and the alternate release input were Ratchet-only regression checks. None of these figures measures general model capability.

## Check the saved results offline

The `final` section contains the exact text of every changed or new file, plus SHA-256 digests of the input and final files. Only synthetic task data appears here. Run the following from the repository root with Python 3.

```sh
python3 -B -m unittest discover -s tests/live
```

[The offline test](../tests/live/test_records.py) reconstructs all twelve final Ratchet workspaces, compares each set of digests and applies the same outcome grader. It also recomputes the trace grades from the projected calls. This checks that the records are internally consistent. Reproducing model decisions requires live runs. The older attempts and the Ouroboros entries here contain scores and projected traces only.

## Scope and reproduction

[Recorded scores and projected traces](edit-runs.json) include both failures and passes. For the baseline we kept the executable built at `f3f0a22` and mounted the maintenance driver separately. The initial benchmark driver did not have these editing tasks. The HTTP 500 record omits the ephemeral proxy address. Per-run timings include different cache states and concurrent build activity. `ok` grades the outcome, `trace_ok` grades observable steps, and Ratchet's `completed` records whether the chat API returned normally. The small local model and few inputs limit what the comparison can show. A Rattle proof covers a declared programming property. It does not certify that the agent selected the intended setting.

Follow [the setup instructions](AGENT_TASKS.md#reproduce) with `-t 3` on the model server. Use the same server and a fresh workspace for every run. The two different configurations in each case are named by the presence or absence of `--changed`.

```sh
sh tests/live/run.sh ouroboros maintenance
sh tests/live/run.sh ouroboros --changed maintenance
sh tests/live/run.sh ouroboros release
sh tests/live/run.sh ratchet maintenance release invoice incident handoff returns
sh tests/live/run.sh ratchet --changed maintenance release invoice incident handoff returns
```
