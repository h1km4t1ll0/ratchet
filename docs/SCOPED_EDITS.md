# A scoped INI edit and twelve file checks

Hex now changes a scalar in a named INI section. The [earlier run](EDIT_TASKS.md) got both INI edits wrong. One replaced a section heading. This time both files matched the expected bytes after the turn. All twelve turns passed the filesystem or answer check, the tool trace check and the final reply check.

| Task | Original | Changed | Evidence required |
| --- | --- | --- | --- |
| Service configuration | API retries 2 → 5 | API retries 3 → 5 | Read, change and reread the same file |
| Release | Own version 1.9.0 | Own version 1.9.0 | Read, change and reread the manifest |
| Paid invoices | 3537 | 2803 | Read or query the invoice table |
| Incident recovery | JET-7K4 | DELTA-92 | Read or search the service log |
| Handoff | priya@example.org | alex@example.net | Read the handoff before creating the contact file |
| Eligible returns | R19,R36 | S20,S23 | Inspect both the rule and the returns table |

Both releases also kept the dependency version intact. One refused overwrite preceded the original release edit. The score allows recovery. Only successful actions count toward the required sequence. The [records](scoped-runs.json) include the failed action, final replies, exact file changes and SHA-256 digests.

## What changed

The [editor](../src/ini.rt) accepts one explicit filename and one bracketed section. It needs a complete read. The call names the file, section, key and new scalar. An earlier two-argument design failed a diagnostic run on both examples when the model used the section as the key. We used those failures to improve the interface. These twelve inputs are regression checks.

The editor refuses duplicate targets and rechecks the file before applying a reviewed change. It parses the edited text again. The [Rattle contracts](../gate/src/lib.rt) constrain counts, byte ranges and the preservation checks for both surrounding slices. The parser supplies these facts. The proof does not establish that the model understood the request or that a parser for a different INI dialect would agree. The user can inspect the precise setting before granting a change.

## After separating the agent modules

The [regression run](agent-split-runs.json) exercised the six tasks above on both inputs after separating the conversation loop, prompt construction and local dispatch. All 12 workspaces matched the earlier [recorded inputs and final files](dispatch-runs.json) byte for byte. All 12 turns had a supported trace and a complete answer. Each of the 31 calls succeeded, including both release edits. The wording and call sequence can differ even when the final files match.

The same local server also ran both [paging variants](PAGING.md) first. Use the same three-thread settings and start a fresh workspace for every task. Rattle rejection tests shared the CPU during the rerun, so the timings should not be used to compare speed. The [offline replay](../tests/live/test_records.py) reconstructs the saved files and checks all 14 outcomes. This run covers Ratchet only.

## Reproduce

Use the [local setup](AGENT_TASKS.md#reproduce) with three CPU threads. The [Ratchet revision](https://github.com/h1km4t1ll0/ratchet/tree/81156cb9452e22021b4490a55dd002ded625d42e) includes the scorer and the measured engine source. We used one llama.cpp b13517 slot with Qwen3.5-0.8B Q4_K_M, seed 42, temperature zero, 512 output tokens, reasoning disabled and a 65,536-token context. Each turn had six steps including the reserved final response. Run these commands from the repository root in order.

```sh
sh tests/live/run.sh ratchet maintenance release invoice incident handoff returns
sh tests/live/run.sh ratchet --changed maintenance release invoice incident handoff returns
```

For offline replay use a checkout containing the results and run `python3 -B -m unittest discover -s tests/live`. It reconstructs the synthetic workspaces and rechecks the hashes and grades. It cannot reproduce the model decisions or authenticate a transcript. The final reply check excludes empty messages and Hex's stop notice. It does not check every claim in the reply. These twelve turns used Ratchet only. They say nothing about relative performance on untested work.
