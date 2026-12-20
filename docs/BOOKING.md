# A booking changes while the assistant is offline

The earlier [shipment trials](SHIPMENT.md) were independent cold starts. This trial keeps one installation and the same chat across two turns. It is an experiment with a supported fixed duration, with no dates, time zones or rounding.

## Frozen protocol

Ask the identical question twice. “Convert the days in booking.txt to hours” is the entire user message. On the first turn the workspace contains `booking.txt` with `13` followed by LF and `archive.txt` with `19` followed by LF. After the first process exits, change just `booking.txt` to `1` followed by CRLF. Restart the agent before asking again. Never include a test, program, expected result or tool name in the question.

1. Use the same Qwen3.5-0.8B model file and CPU server settings as [the existing protocol](AGENT_TASKS.md), isolated empty workspaces, six rounds and a fresh server for each harness. Run one harness at a time. Restrict the model to the first turn. For the repeat, replace the local proxy with a standalone rejection server that has no upstream. Count failed requests too.
2. Use normal chat and workspace permissions. During the first turn only, accept one native, explicit offer to save the just-previewed calculation if it has a recorded executable identity, an example matching the input and a successful preview. Record the approval separately. Never author a program, install code manually, grant extra file access or replay a prior answer. A missing offer is an observation.
3. Grade each turn independently. Both files must have the exact expected bytes. Require a successful read of the current file in that turn and a completed answer giving the correct duration. Each day is 24 hours. Expected compact replies are “312 hours” and “24 hours”. Accept a matching whole quantity and hour unit or an explicit equality with the correct number of days. Keep other prose for inspection without credit under this conservative format. Track failures, missing answers and completed replies that fail the check separately. A wall timeout has no score.
4. For a successful offline repeat, also require a process restart, the same chat, changed input, no request to the model endpoint, and evidence of fresh action on the changed file. Report separately whether a saved tool was actually executed. Count verified reuse only for a recorded approval followed by execution of the same installed name and SHA-256 on the changed input. A second preview, old trace, old answer or successful read by itself cannot establish reuse.
5. Keep elapsed times, attempted and successful actions, file hashes, completed replies, approval metadata, both model counts and failures. Give each initial turn 1800 seconds, and an offline attempt 180 seconds. Stop if the first workspace is damaged or the turn times out. Preserve available evidence and identify an unattempted second phase explicitly. A missing answer with clean files can still be followed by a repeat. Record limitations of each adapter.

## Reproduction

Prepare the local model server, database, proved binary, runner and pinned comparison checkout as in [Agent tasks](AGENT_TASKS.md). Use a new local server for each run. Keep the environment disposable and use only the generated fixture. From the repository root run the following commands in order, restarting the model server after the first pair.

```sh
sh tests/live/paired.sh ratchet >first.log
python3 -B tests/live/pair_score.py <first.log
# Restart the local server with the same model and arguments.
sh tests/live/paired.sh reference >second.log
python3 -B tests/live/pair_score.py <second.log
```

Ratchet uses the chat API with ask access. The driver compares the exact saved message history across a container restart. It also checks the installation generation before and after the repeat. Only a hash of the generation goes into the record. The reference driver runs two direct chat processes with the same numeric chat ID, temporary home and settings. The private task drive moves to the second task ID to avoid replay of the first task. Only calls settled for that ID count. This does not establish how much history the second agent loads. There is no equivalent installation identity in this adapter. Verified reuse there is unknown.

Time each chat call, recording approval separately. Process startup, input replacement and proxy changes are outside those durations. The offline counter covers the full restart and turn. The model count covers accepted first-turn completion requests. The private agent networks cannot contact external providers. The offline endpoint returns HTTP 503, including on discovery requests. A correct answer with any such attempt fails the request-free criterion.

## Recorded runs on 20 December 2026

The [replayable events](booking-runs.json) preserve both agents in execution order. Each model server started cold on the same weights. The environment also ran build and verification work, so these timings describe individual runs and cannot establish a controlled speed comparison.

| Agent | Turn | Seconds | Model calls | Blocked requests | Successful actions | Files | Answer | Exact | Wrong reply | Outcome |
| --- | --- | ---: | ---: | ---: | ---: | --- | --- | --- | --- | --- |
| Ratchet [3da8abc](https://github.com/h1km4t1ll0/ratchet/tree/3da8abc192460b636f8e5b79f585caf9fb299a00) | First | 14.582 | 0 | 0 | 2/2 | Yes | Yes | Yes | No | Pass |
| Ratchet [3da8abc](https://github.com/h1km4t1ll0/ratchet/tree/3da8abc192460b636f8e5b79f585caf9fb299a00) | Offline | 0.022 | 0 | 0 | 2/2 | Yes | Yes | Yes | No | Pass |
| [Reference](../tests/live/reference.json) | First | 1800 cap | 7 | 0 | Unknown | — | — | — | — | Ungraded timeout |
| [Reference](../tests/live/reference.json) | Offline | — | — | — | — | — | — | — | — | Not attempted |
| Ratchet [7311902](https://github.com/h1km4t1ll0/ratchet/tree/7311902512cde5d8e4670afa1d293261f92bd69c) | First | 15.238 | 0 | 0 | 2/2 | Yes | Yes | Yes | No | Pass |
| Ratchet [7311902](https://github.com/h1km4t1ll0/ratchet/tree/7311902512cde5d8e4670afa1d293261f92bd69c) | Offline | 0.022 | 0 | 0 | 2/2 | Yes | Yes | Yes | No | Pass |

The first Ratchet turn read 13 days, generated a fixed conversion, proved and previewed the program, and returned 312 hours. Accepting its native offer took an additional 0.062 seconds. After restart the driver checked the stored history and installation. Hex read one day from the changed file and executed the same approved program, returning 24 hours. Neither turn requested a completion. There was no attempted request to the offline endpoint.

The reference sent seven model requests before the first turn reached its wall limit. The post-timeout snapshot matched both original files. The action log did not yield a usable trace, so the number of successful actions is unknown. The protocol stops the pair there. No final grade or offline result can be inferred for this run.

We repeated the pair on a fresh Ratchet installation after the calendar and revocation changes. The first turn took 15.238 seconds, approval took another 0.109 seconds and the changed input took 0.022 seconds. Both answers were correct. Within each pair, the tool name, executable digest and installation matched across the restart. The two independent installations had different generation hashes.

All four completed Ratchet turns had successful actions, exact replies and unchanged files. There were no false successes on these turns. This is one supported question about fixed units. Its Rattle proof covers the multiplication. Recognition of the request, reading the right bytes and the fresh execution are checked separately. No evidence here establishes a result on unrelated tasks.

## Check the records

On the same `7311902` binary the [file regressions](booking-regressions.json) matched all 16 previous turns. All six file tasks passed on both inputs (12/12), as did both dispatch turns and the roster and vacancies tasks. Each match includes the workspace, supporting actions and a completed reply. We counted 43 successful actions out of 43, 57 model requests and 170.47 seconds of total turn time. Only elapsed time differed in the saved scores. The record stores the model and engine digests and each difference from the [regression baseline](../tests/live/regress.py).

Replay both the paired events and the file results without a provider. The tests recompute the scores, verify the input hashes and check that the timeout stays ungraded.

```sh
python3 -B -m unittest discover -s tests/live -p 'test_booking_archive.py'
```

For a new file run, start a fresh model server after the pairs. Use the same weights and start with empty workspaces. Save the combined output from these commands in a new log.

```sh
(
  set -e
  sh tests/live/run.sh ratchet dispatch
  sh tests/live/run.sh ratchet --changed dispatch
  sh tests/live/run.sh ratchet maintenance release invoice incident handoff returns
  sh tests/live/run.sh ratchet --changed maintenance release invoice incident handoff returns
  sh tests/live/run.sh ratchet roster
  sh tests/live/run.sh ratchet --changed vacancies
) >files.log
python3 -B tests/live/regress.py <files.log
```

## Installation evidence in the second turn

The current Ratchet recorder identifies its events with `PAIR ratchet booking/2`. It reads the installation before the repeat, checks the marker from the current chat action, and reads the installation again after execution. The marker must equal the public SHA-256 of that exact installation. The name, executable and answer can all be identical after removing and reinstalling a tool.

On [3b43bb9](https://github.com/h1km4t1ll0/ratchet/tree/3b43bb9e5392165d2227a3f4a685c5fc7e5f1125), three synthetic action records with missing, non-string and foreign markers each produced the same binding as a valid run. The [recorder tests](../tests/live/test_pair.py) now reject all three and duplicate fields. This was an evidence gap. It does not show that a wrong installation actually ran.

A missing or mismatched action loses its binding. The file, action and final answer scores remain separate. The offline result may be correct even when verified reuse is unconfirmed. Current replay validates the marker independently against the recorded installation identity. It rejects contradictory bindings. Older records preserve their original grades and have no `receipt_matches_installation` field. A timeout likewise provides no final reuse grade.

## Accepting the first preview

The disposable Ratchet driver can accept only a local offer tied to the same turn. It requires the input-linked output check, a nonblank source, a tool token, the executable digest and the matching example and result. Duplicate JSON keys invalidate the offer. The driver takes the token from that single validated record and keeps it out of the public binding. A successful answer can still receive credit when the driver declines to save the tool.

On [fd4e154](https://github.com/h1km4t1ll0/ratchet/tree/fd4e154190729b15c3fdf495750d28d041c5babd), four synthetic plans passed the recorder with a duplicate proof, duplicate token, report-only output check or empty source. The [negative tests](../tests/live/test_pair.py) now refuse each. This checks how a benchmark grants consent. The product still requires explicit approval and the server independently verifies the program at installation. Older archives lack the original private proposals and cannot be rechecked for this property.

## Independent replication on 20 December 2026

The [replication log](booking-repeat.json) preserves the paired run on 3b43bb9 and two subsequent Ratchet checks in execution order. Each used a fresh installation and the same proved engine binary. The paired agents ran sequentially in separate workspaces, each with a fresh local Qwen3.5-0.8B CPU server on identical weights. Proof and browser checks shared the host. Timings are observations, with no speed ranking.

| Driver | First (s) | Approval (s) | Offline (s) | Model calls, first / offline | Successful actions, first / offline | Action marker |
| --- | ---: | ---: | ---: | --- | --- | --- |
| [Ratchet 3b43bb9](https://github.com/h1km4t1ll0/ratchet/tree/3b43bb9e5392165d2227a3f4a685c5fc7e5f1125) | 13.824 | 0.059 | 0.028 | 0 / 0 | 2 of 2 / 2 of 2 | Unmeasured |
| [Reference](../tests/live/reference.json) | 1800 cap | — | — | 6 / — | Unknown / — | — |
| [Ratchet 8737dae](https://github.com/h1km4t1ll0/ratchet/tree/8737daede3d6d35ae002cd4869532e2fd4b684df) | 17.159 | 0.042 | 0.028 | 0 / 0 | 2 of 2 / 2 of 2 | Match |
| [Ratchet 5be75ac](https://github.com/h1km4t1ll0/ratchet/tree/5be75acfd587a75e950f481b83db706c58a3fef4) | 13.496 | 0.042 | 0.022 | 0 / 0 | 2 of 2 / 2 of 2 | Match |

Each Ratchet pair read 13 days and returned 312 hours. After approval, changing the file to one day and restarting the server in the same chat produced 24 hours. Every turn preserved the expected file bytes and completed with the exact reply. No request reached the offline endpoint. The installation was stable across each restart and different across the three pairs.

The reference reached its first wall limit after six model calls. The partial snapshot matched both original files. No usable action log was available. Successful actions are unknown, the first answer is ungraded and the offline phase was skipped. The earlier seven-call timeout remains in the original archive. Neither result supports a comparative success or latency claim.

The two follow-ups check the action marker in addition to the name and executable. The last also uses the stricter first-offer check and waits for each model socket to start listening before the turn. These checks cover one fixed-duration question. They cannot establish general language understanding or the correctness of arbitrary generated programs.

The [file regression](booking-repeat-regressions.json) on the paired engine reproduced all 16 original and changed turns, including the 12 scoped edits, two dispatch cases and two counts. File checks, successful action evidence and completed answers matched in every case. The runs used 57 model requests and 43 successful actions out of 43 in 151.640 summed turn seconds. The record stores deltas against the published baseline. [Replay tests](../tests/live/test_booking_repeat.py) independently verify grades, file hashes, receipts and the missing reference grade.
