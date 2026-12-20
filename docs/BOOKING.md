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
