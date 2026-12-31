# Hex’s plan

Open **From Hex** in the sidebar. **Hex’s plan** collects work and reminders for your account in this workspace. An admin or operator can enable each source separately. All three start empty. The running engine works in the background. Results appear in Ratchet with a ready count, including when you return later. There are no system push notifications.

## Let Hex prepare something from a conversation

1. Connect the [Codex bridge](CODEX.md) with `./ratchet codex` and select Codex as the workspace provider. Keep the bridge running.
2. Open the orbit icon in chat and choose **Turn on Radar**.
3. In **From Hex → Hex’s plan → Set up**, check the time zone, enable **Tasks from chats** and choose **Save**.
4. Talk normally in any chat. In one thread you might mention that your camera bag hurt your shoulders on a hike. In another you might describe a rainy photo walk and list the equipment you own.

Hex can put those clues together and prepare a lightweight packing list. A clear upcoming obligation with a date can become a reminder. Open an entry to read the result, inspect each quote and jump to its source chat. Choose **Done** to keep it in the history or **Delete** to remove it. Hex can also leave the plan empty. Check inferred details and dates before relying on them.

### What gets sent

- Planning uses your last 20 eligible **new** messages across chats in this workspace since you opted in. It skips replies, commands, automated turns, local requests and messages longer than 500 characters. Some sensitive patterns are filtered. The filter can miss secrets. Avoid posting sensitive information. Original chats retain their usual visibility.
- The planner receives those messages with local timestamps, temporary conversation numbers, local time, time zone and up to 30 active task titles. Earlier conversations are excluded. [Review past chats](GUIDE.md#hex-radar) lets you follow older topics separately.
- A preparation request sends the task, its brief and one to four quoted messages to Codex. The writer has no tools. The planner cannot make purchases, contact people, perform searches, run scripts or modify the calendar. [Web searches](GUIDE.md#hex-radar) have their own permissions.
- Ratchet waits about 45 seconds for related messages before the first plan. Subsequent plans are at least five minutes apart. The limit is 12 planning attempts per day and per rolling 24 hours. Each can add up to two tasks. Each preparation can use up to three additional Codex requests, including retries. Reminders use no extra generation. The Codex account paired to this workspace bears the usage.

Ratchet keeps up to 50 chat tasks. Turning off **Tasks from chats** or Radar erases the planner’s context and chat tasks. Deleting a source chat removes the tasks citing it. Revoking access prevents publication of a late result. It cannot recall data already sent to a provider.

## Check for mail that needs attention

[Link a mailbox](MAIL.md) and enable **Check mail** in **Set up**. Every 30 minutes the reader checks up to five recent unread headers per linked mailbox. English and Russian subject rules look for requests such as invoices, schedule changes and deliveries. These rules can miss messages or flag irrelevant ones. The reader never replies or marks messages read. Turning off the check removes its tasks and keeps the connection for manual use.

## Import a calendar

Open **Calendar** and choose an `.ics` file up to 1 MiB. Review the preview and save to replace your previous snapshot. Ratchet uses up to 100 upcoming events. Your browser parses the file and sends event identifiers, titles and start and end times. The ready count includes an event 15 minutes before it starts. Delete the snapshot from **Calendar** or import a fresh export after a change.

This is a one-time import. Common recurrences, exceptions, all-day events and named time zones are supported. Complex recurrence rules and custom zones can fail to import. Check the preview for missing or shifted events. Mail and calendar processing work without a model. Neither source is attached to planning requests.

## Verify the boundaries

[The Rattle contracts](../gate/src/radar.rt) check dispatch permissions and bounds on source counts and task batches. [The engine](../src/agenda/planning.rt) validates the returned references. [PostgreSQL](../deploy/postgres/agenda_worker.psql) checks them against the claimed messages and requires fresh evidence for each task. These checks cannot establish whether a suggestion is useful or factually correct. Database operators and backups remain inside the trust boundary.

Run `sh tests/mission-soak.sh --agenda` after building the verified engine. The test uses disposable storage, synthetic mail and a scripted Codex peer. It covers two chats, an engine restart, task delivery, source deletion and withdrawal of consent.
