# Hex’s plan

Open **From Hex** in the sidebar. **Hex’s plan** collects work and reminders for your account in this workspace. An admin or operator can enable each source separately. All three start empty. The running engine works in the background. Results appear in Ratchet with a ready count, including when you return later. The optional [Telegram bridge](TELEGRAM.md) can relay new Radar results to your private chat. You can also [preview personal sources](CONNECTIONS.md) before replacing the private calendar.

If a goal changes, you can [pause its Radar topic from another chat](#correct-a-topic-from-another-chat). Use the controls on a task to pause that particular task.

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

### Pause or resume a task

Preparations may have a goal, priority and up to three steps. Expand the task to see its sources and each finished step. A later step receives the previous results for that task. The total budget stays at three preparation requests including retries. **Pause** stops further work and invalidates a pending result. **Resume** uses the saved steps and the remaining budget. A request that already reached Codex still counts.

The planner can pause outstanding work when it recognizes a stop request in the originating chat. Check **From Hex** to confirm the status. Use the buttons on a specific task for precise control. **Delete** removes it.

Run `sh tests/mission-soak.sh --initiative` for a scripted two-step plan, an interruption, a restart and a stale reply.

## Hex Brain

To see why Hex sent a specific result, expand **Why this matched** in **From Hex** and select **View search in Hex Brain**. The matching check opens even if Hex has searched again. Follow **Memory map** to find the conversations behind that topic. If the check has fallen out of the last eight entries, Hex says so. The link keeps your topic, title and delivery time out of the address bar.

Open **Hex Brain** in the sidebar. On the **Memory map**, pick a topic to trace the link between the original messages and the search. Each quote opens the source chat. The map shows private interests in this workspace. The shared knowledge base is separate.

### What happens if I change my mind?

For a new interest, try “I love climbing. Keep this off Radar.” The local Rattle extractor checks the whole message before saving a candidate or suggesting it in **Review past chats**. It recognizes specific English and Russian phrases. The message remains in chat and follows your usual provider settings.

For an existing topic, open **Hex Brain → Memory map → Hex Radar**. **Stop web searches** leaves local checks available. **Forget topic** removes the topic. A [recognized correction in another chat](#correct-a-topic-from-another-chat) pauses both kinds of check and keeps earlier results. Manage separate tasks in **From Hex**.

To change how feedback affects ranking, use **Use my ratings to rank results** in Hex Brain. **Learn from skipped suggestions** has its own switch in **From Hex**. [See how the two signals work](RECOMMENDATIONS.md).

The **Activity log** shows up to eight completed checks per topic, starting with the newest. Select **Last checked** to focus on one topic. Expand a row to compare the original phrase and any retry, the candidate count, how many links got through and the reason for the top match. The count includes candidates handed to the ranker on both attempts, which may include duplicates. A check with zero matches sent no new message. Failed requests cannot produce a completed entry. Deleting a topic also removes its activity.

For a delivered result, **Additional ranking points** shows how related concepts, comparisons between ratings, similar results and exploration changed the order. [How Radar ranks recommendations](RECOMMENDATIONS.md) explains the numbers and the limits of the synthetic evaluation.

Turn off **Use my ratings to rank results** to stop using your votes across topics. This preserves existing messages, ratings, title rules and search permissions. New ratings are still saved. Turning it back on allows the most recent 30 votes to influence the order again. To erase a topic and its ratings, forget it in Radar.

### Correct how Hex ranks a topic

Open **Hex Brain → Memory map**, select a confirmed topic and check the quotes that led to it. Under **Private title rule**, choose **Set up**. For example, if you want street photography tips for night walks, enter `night`, select **Rank higher** and choose **Save rule**. The rule applies only to future results for that topic. You can also change it while the topic is paused.

Use one whole word of 2–32 letters or digits. Matching ignores case. For example, `film` matches “Film cameras” and skips “Filmmaking”. Choose one action.

- **Rank higher** adds 32 points to matching titles.
- **Rank lower** subtracts up to 32 points. A matching result can still win.
- **Hide matches** removes matching titles, including alternatives. Hex skips the second search attempt for this topic while this rule is active.

The [ranking policy](../gate/src/preference.rt) applies after relevance, freshness, duplicate and negative feedback checks. Open **Activity log** for the selected result’s explanation and the count of eligible candidates hidden by a rule. The log does not store a copy of the rule. Older deliveries keep their original explanation.

The rule stays in your private Radar profile until you edit it, choose **Remove rule** or erase the topic. Hex uses it on the server after fetching results. It does not add the word to a browser request or planner prompt, change the approved search phrase, enable web access or resume a paused topic. A request already in progress may still reach its destination. Changing the rule prevents its old result from being published.

[Ratings](GUIDE.md#teach-hex-what-is-useful) lose half their weight after 14 days. **Learn from skipped suggestions** is a separate opt-in under **From Hex**. After a day without a response, a viewed suggestion can have a small effect on the order. The effect drops after a week and expires after 30 days. Switching it off clears the view timestamps.

When a later chat pauses a topic, Hex leaves it out of related interests, the local “my interests” answer and the topic list for **Ask Codex**. The original source links and the reason for the pause remain available in the map while Hex has access to that evidence. Asking Codex about an old delivery still shares that delivery.

## Remember my interests

In **From Hex → Set up**, enable **Tasks from chats** and **Remember my interests**. For public searches, open **Interests → Web alerts**. Choose **As soon as found** or **Daily web digest**. Either permission covers current and future topics, including interests that Hex learns later. Your existing daily schedule stays in place until you change it.

For example, you might mention practicing street scenes with your camera in one conversation and your evening photography walks in another. Hex can infer *street photography*, keep both quotes, then find a guide to low-light photography. Open the topic to check the phrase and both source chats. Rate the result in **From Hex**. A positive rating on a low-light guide helps other relevant guides with similar titles rank higher.

- **While planning**, Codex gets up to 20 active interest labels and counts of positive and negative ratings. These counts stay at zero while rating-based ranking is off. If you choose to learn from silence, it also gets counts of unanswered suggestions. The summary excludes URLs, article text, account IDs and the older source transcripts. The current planning messages still follow the rules above.
- **Before remembering**, [Rattle](../src/agenda/interests.rt) checks the proposed phrase against two distinct messages from different chats. Each must contribute a word. At least one message must be new. A plan can add one topic of two to five words. The topic and both quotes survive rotation out of the planner’s 20-message window. A model can still misread the connection.
- **During search**, the [isolated browser](GUIDE.md#let-hex-choose-where-to-look) receives the phrase and search mode. Public search providers see the phrase. Keep web alerts off if a personal topic should stay private. The [Rattle ranker](GUIDE.md#teach-hex-what-is-useful) compares the candidates with past ratings. An empty result produces no message.
- **To stop**, pause web searches for a topic or forget it in Radar. Turning off memory removes planner-learned topics, their ratings and their inbox results. This leaves your other Radar topics and their web settings in place. Turning off Radar clears all watches. Requests already sent cannot be recalled.

Run `sh tests/mission-soak.sh --interests` with a verified engine to replay the handoff from two conversations through a restart to a private result. The test scripts the model and browser and checks what each receives.

### Correct a topic from another chat

With the Codex provider, Radar, **Tasks from chats** and **Remember my interests** enabled, send one short, direct message in an ordinary chat. Hex recognizes a limited set of English and Russian phrases. Name the topic in full. For example, try one of these messages.

- “I already bought a Camry.”
- “My budget for a Camry is now 21000 USD.”
- “My goal for street photography has changed.”
- “Please pause tracking street photography for now.”
- “Please stop tracking street photography.”

Leave out the quotation marks. Questions, quoted statements, conflicting instructions and unclear references such as “I bought it” do not count as decisions. Exactly one confirmed topic in your own Radar must match. Some vehicle names also match searches with a make, location or price limit. Check **Hex Brain → Memory map** to see whether Hex paused the topic.

A matching message pauses checks and invalidates pending results. Hex keeps the original query and any existing results. The new amount or goal never becomes a search query. The message still goes to your ordinary chat provider and keeps the chat’s usual visibility. Requests already sent cannot be recalled.

Choose **Review pause** to compare the original query with the latest reason, exact quote, time and source chat. If you delete the correction or turn off memory, the evidence disappears. Surviving topics stay paused. A newer correction replaces the reason and invalidates an older confirmation.

- **Keep paused** makes no changes. You can also withdraw web access while paused.
- **Resume locally** compares the topic with a shared feed without sending the query to a search provider. It turns off web access and excludes this topic from Scout, even if you later re-enable web alerts for the account.
- **Resume web searches** appears only with a prior grant and an available search provider. It restores the original query under the existing permissions, including any authorized Scout retries. If the old terms no longer fit, leave the topic paused or forget it and create a new topic.

## Check for mail that needs attention

[Link a mailbox](MAIL.md) and enable **Check mail** in **Set up**. Every 30 minutes the reader checks up to five recent unread headers per linked mailbox. English and Russian subject rules look for requests such as invoices, schedule changes and deliveries. These rules can miss messages or flag irrelevant ones. The reader never replies or marks messages read. Turning off the check removes its tasks and keeps the connection for manual use.

## Import a calendar

Open **Calendar** and choose an `.ics` file up to 1 MiB. Review the preview and save to replace your previous snapshot. Ratchet uses up to 100 upcoming events. Your browser parses the file and sends event identifiers, titles and start and end times. The ready count includes an event 15 minutes before it starts. Delete the snapshot from **Calendar** or import a fresh export after a change.

This is a one-time import. Common recurrences, exceptions, all-day events and named time zones are supported. Complex recurrence rules and custom zones can fail to import. Check the preview for missing or shifted events. Mail and calendar processing work without a model. Neither source is attached to planning requests.

## Verify the boundaries

[The Rattle contracts](../gate/src/radar.rt) check dispatch permissions and bounds on source counts and task batches. [The engine](../src/agenda/planning.rt) validates the returned references. [PostgreSQL](../deploy/postgres/agenda_worker.psql) checks them against the claimed messages and requires fresh evidence for each task. These checks cannot establish whether a suggestion is useful or factually correct. Database operators and backups remain inside the trust boundary.

Run `sh tests/mission-soak.sh --agenda` after building the verified engine. The test uses disposable storage, synthetic mail and a scripted Codex peer. It covers two chats, an engine restart, task delivery, source deletion and withdrawal of consent.
