# Background tasks in chat

Use a background task when Hex needs several passes over a question. For example, ask it to compare two release checklists, find unresolved items and verify each finding against the original files.

1. Connect a model. As a workspace administrator, open **Background task** from the chat tools or type `/task` followed by your goal.
2. Choose **2 to 12 phases** and select **Start task**. The goal can contain up to 8,192 UTF-8 bytes.
3. Keep the tab open to watch progress or return to the same chat later. The Rattle engine keeps working after the browser disconnects. The server and model provider must stay available.

Already typed a goal in chat? Open **Background task** and choose **Insert draft**. Review the text before starting. Copying is local. **Start task** sends the goal to the configured model. If you cancel, change the goal or hit an error, the original stays in the composer.

The shortcut is available for plain messages with no active schedule or device. Hex skips slash commands and possible local tool inputs, including drafts with a colon after the first character. You can always type a goal directly in the form.

If you switch chats, the header shows how many phases have finished. A check mark means the final answer is ready. A pause icon means the task stopped, failed or was interrupted. Select the count to open the chat and review the result. This shortcut stays in the current tab until you view the result, reload the page or replace the task. Opening it never resumes a task.

If a phase finishes while you open the chat, Hex checks that the saved reply accompanies the phase count. It can fetch the messages again without calling the model. If progress keeps changing during recovery, Hex keeps your original chat open. Select the updated count to try again. The chat view includes the latest 256 records, so older reports can fall outside this window.

The first phase gathers evidence. Intermediate phases investigate open questions. The last phase summarizes the findings and unresolved issues. Each phase gets the configured model step limit, including a final turn reserved for an answer. A three-phase task with a six-step limit can use up to 18 model steps in one uninterrupted run. Resuming a partially executed phase can incur additional calls.

## Follow the plan

For tasks with at least three phases, Hex asks the model to include a plan in its first report. The card shows the current phase title while working and the next title when paused. Expand the title to see the full list. After completion, open **Phases** to review it. A check mark means Hex saved a report for that phase. Review the report to judge the result.

The plan travels with the task in the tenant database. If you resume after a restart, Hex uses the saved title for the next phase even when the first reply has left the model's context. Titles are suggestions. They cannot change the phase count, enable a tool or authorize an action.

Hex recognizes one numbered line per phase in order, followed by a blank line and the first findings. Each title can use up to 160 UTF-8 bytes. If the model skips the plan or gives an incomplete list, the task continues with ordinary phase numbers. Planning adds no separate model call.

## What Hex can access

Background tasks run with a read-only role in the originating tenant. Hex can use enabled workspace lookups and chat context. It cannot change files, create tools, publish schedules, operate a computer or use the administrator's connected project root. As in chat, the configured model may receive conversation history and data retrieved by the agent.

The chat shows the goal, phase numbers, tool history and replies. The engine sends its phase instructions to the model separately from the visible chat header. If an earlier result no longer fits in the chat context, Hex can use the first 1,024 characters of the last completed report as an excerpt. For a first report with a plan, the excerpt starts at the findings. The original report stays in the chat.

Select a number under **Reports** to jump to that phase's answer. Select **Background task** below the answer to return to the controls. Both shortcuts stay in the chat and preserve your draft. Numbers appear only for completed phases whose replies are loaded. If a phase ran twice after an interruption, the shortcut leads to the latest attempt.

Only one background task can run per tenant. A phase holds the workspace lock during execution and releases it between phases. Other tenants can run independently. If the workspace stays busy for about a minute between phases, the task pauses with an error.

## Stop and resume

**Stop** requests cancellation. A report saved before cancellation still counts toward progress. If the HTTP model has gone quiet, Hex checks for cancellation every half second while waiting for headers or reply data. It closes the connection and discards any partial reply. **Resume** starts with the first unfinished phase.

The provider may continue computing after the connection closes. Connecting, sending a request, running a tool and saving progress can still delay a stop. A slow reply alone never causes Hex to resend the request. The idle timeout for model replies is two minutes.

| Status | What to do |
| --- | --- |
| Working | Follow the phase count or choose **Stop**. |
| Stopping | Wait for the active phase to release the workspace. |
| Stopped | Check the last reply and choose **Resume** to continue. |
| Failed | Resolve the reported error, then resume. |
| Interrupted | Review the chat before resuming. The worker no longer owns the run. |
| Done | Read the final answer. A new task starts a separate run. |

After an engine restart, opening a chat or checking status never restarts a phase. **Resume** requires the original run ID and the completed count you saw. If progress changed, refresh and check the new result. The next attempt starts at the first phase without a saved checkpoint.

If the engine stopped after saving the answer but before updating progress, Hex looks for a report from that exact attempt. It can recover one phase without another model call. A recovered final answer marks the task **Done**. A pending stop becomes **Stopped**. Other unfinished tasks stay **Interrupted** until you choose **Resume**.

The answer and checkpoint still use separate database writes. Recovery needs the tagged answer in the recent chat history (up to 256 records and 4 MiB on PostgreSQL). Older versions wrote untagged answers. If the answer is missing, untagged or still in transit, check the last reply before resuming. Work without a confirmed checkpoint can repeat.

Starting another task replaces the current task's resume information. The server checks the run and completed count shown in the replacement warning. A stale tab cannot silently discard a newer checkpoint. Earlier replies remain in their original chat. Stop an active task before deleting that chat.

## Verification

The [Rattle contracts](../gate/src/tasks.rt) check phase admission against run identity, running state and budget. They also require an administrator, matching identity, resumable state and matching progress for a resume. These checks operate on the inputs supplied by the [engine](../src/tasks.rt). Workspace ownership relies on the same tenant file locks as other Ratchet operations. Use one engine per database namespace.

The recovery contract requires an active attempt, matching run and attempt identities, and the same completed count the worker started from. The engine compares identifiers and checks the stored answer at runtime. The [restart tests](../tests/task_checkpoint.py) interrupt the database write after the answer is visible. They cover stale controls, a concurrent stop, an unrelated tenant and replies that must leave the count unchanged.

The [offline HTTP tests](../tests/background_tasks.py) exercise the compiled server with a disposable database peer and scripted provider. They cover cancellation, rejected writes, independent tenants and a provider failure. One test kills the server during phase two after a report too long for ordinary chat history. On resume, it checks that the model gets the first 1,024 characters and that the full report appears once in chat. The tests do not grade the factual accuracy of a model's answer.

Run `./ratchet prove` for the contracts. After [building the engine](DEVELOPMENT.md#build-and-test), run `sh tests/offline-engine.sh` for the HTTP tests.
