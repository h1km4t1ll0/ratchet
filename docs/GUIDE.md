# Hex · Your Rattle agent

[Quick start](../README.md#quick-start) · [Scheduling](#schedule-a-script) · [Models](#connect-a-model) · [Development](DEVELOPMENT.md)

## Your first chat

After `./ratchet up`, visit [Ratchet](http://127.0.0.1:7341). The first account becomes the administrator of the `default` tenant. Choose a password of at least 12 characters and at most 72 bytes. The language selector is available before sign-in. Language preferences stay in your browser.

When you switch chats, Hex waits for the new messages before moving your draft or changing where **Send** goes. If the conversation fails to load, the current chat and its draft stay open. Drafts are local to this tab and can be lost on reload.

Try a file task before connecting a model. From the repository root, create a sample inside the workspace.

```sh
printf '%s\n' 'Review the migration plan' > workspace/example.txt
```

Open a new chat. Send each of these commands separately.

```text
/list
/read example.txt
/search example.txt migration
```

Use `/help` for the tools available to you. Use `/links` as an administrator to get links to the knowledge base, skills, schedules and other pages. Links like `#/knowledge`, `#/skills/review`, `#/scripts/ID` and `#/chats/ID` require a session in the right tenant.

When Hex requests a file edit, the permission panel highlights the changed fragment. Common context may be shortened. Expand **JSON** to review both complete strings, including spaces and line endings, before granting one-time permission. The same comparison stays on the action in chat. Read the result below it to see whether the edit succeeded.

### Search logs and calculate totals offline

Use `/search service.log timeout` to scan a UTF-8 workspace file up to 4 MiB. Matching is case-insensitive. Hex returns numbered matching lines up to about 8 KiB and marks a truncated result. A normal `/read` is limited to 64 KiB.

With **Read a file** enabled, open **+ → CSV · Sum a column** or **CSV · Filter rows** in an empty composer. Pick a workspace file, enter a column and optionally filter the rows. Check the command preview and choose **Use in chat**. You can edit the command before sending. Neither command needs a model.

Choose **Build filter** for a row of controls with a column, comparison and value. **Add condition** narrows the result to rows that match all the conditions. Use **Edit as text** for a single expression. Bare values such as `books` stay in text mode because the correct column depends on the file. The editor builds the command locally without opening the file. The engine checks the actual headers, cells and permissions when you send it.

For example, write this file in the workspace.

```sh
printf '%s\n' 'sku,category,price' 'A,books,20' 'B,food,7' 'C,books,9' > workspace/catalog.csv
```

| Command | Result |
| --- | --- |
| `/sum_csv catalog.csv price category=books` | `29` |
| `/select_csv catalog.csv sku category=books,price<=10` | `C` |
| `/select_csv catalog.csv sku price<20` | `B,C` |
| `/sum_csv catalog.csv price price>7,price<20` | `9` |

Use `<` for fewer than and `>` for more than. Use `<=` or `>=` to include the threshold.

Use a simple UTF-8 table of at most 64 KiB with commas, unique column names, an equal field count on each row and no quoted fields. Paths and result column names in slash commands cannot contain spaces. Surrounding whitespace is ignored. Totals and ordered comparisons require nonnegative integers. Invalid rows and overflow abort a calculation. Combine up to 16 conditions with commas or use uppercase ` AND ` throughout. Equality is case-sensitive. A bare value must occur in exactly one column. Prefer explicit names such as `category=books`. Expand the action in chat to compare the command and its raw result with the answer. Administrators can click the table icon beside the command, adjust a filter and insert the revised command into an empty composer. Sending it runs the calculation directly.

#### Ask Hex to save a filtered list

With a native model and **Ask** mode, try this request on the example catalog.

> Read catalog.csv. Create books.txt with the sku values for category=books, comma-separated in file order. Read books.txt back and confirm.

Before approving, check the destination, source table, rule filename if present, selected column, filter and exact values. An empty filter is labeled **All rows**. The comparison list explains the submitted filter and leaves the raw text visible. You should see `A,C` in the file. Check the filter in the chat as well. A matching readback shows that the selection reached the file. It cannot tell whether the model chose the right condition.

Specify the file format and the reply separately. End a request with `Confirm when done.` to ask for the filename and readback status. Use `Reply with only the saved values.` when you want the list in chat. Check the receipt independently of the model's wording.

For a numeric reply, ask `Reply with only the byte count.` Hex passes the verified UTF-8 length to the final turn. For example, `É8,水2` takes eight bytes. If the model says `5` or `8 bytes`, Hex flags the incomplete answer. The receipt and saved file remain available. Ask for the list and the count in separate turns if you need both.

Look for **Saved and read back** in the chat. The card shows the destination and byte count even if the model only replies with a list of IDs. Open it with a click or Enter to review the saved text and filter. The copy button copies that snapshot without re-running the query or opening the current file.

With file reading enabled, an administrator can choose **Reuse query** in the expanded card. Start with an empty message field. Review the columns and filter, then choose **Save skill** if enabled or **Use in chat** to prepare a draft. Only sending that draft runs the selection on current data. It does not repeat the earlier file write. If you stopped before readback, check the file before retrying a save.

To save the selection while writing a message, expand the receipt and choose **Prepare skill**. Review the instruction, give it a name and save it. Your message stays in the composer. The skill contains the source path, column and filter. It omits the selected rows and destination file. This shortcut requires file reading and skills, and appears only for queries that fit into one unambiguous command. To rerun the query on the latest data, open **+**, select the skill and review the draft before sending.

For a single output field, try `Create result.txt containing only product codes, comma-separated.` If the table has a unique `code` column, Hex can check that the tool returns codes even when the rule filters a different column. Review the query when a field name is ambiguous.

For a two-sided integer range, name the column exactly in the policy file. For example, `Select a batch if count is at least 4 and less than 7.` Hex can check that both numeric limits are preserved. If the tool reports a mismatch, review the filter in the trace. In this example the matching integers are 4, 5 and 6. Review any other conditions separately.

To combine a category and a limit, try `Select an item if category is books and price is at most 15.` in a rule file for the example catalog. The matching SKU is `C`. Check the exact spelling of the category in the table. For this form Hex requires both conditions and rejects extra filters. A change to either input before readback prevents a receipt. If the save already succeeded, inspect the output before retrying.

This workflow supports one input CSV, one optional rule file ending in `.txt` or `.md`, and one new output. Use simple relative filenames without spaces. Name the file directly after “create”, “write” or “save” and request a comma-separated list. The parser also recognizes common Russian equivalents. Each input must fit in one observation (8,192 characters). Allow five steps, or six with a separate rule file, including the final reply. If there are no matches, Hex will not write a file in this mode.

#### Save a query for next time

An administrator can choose **Save skill** in the CSV editor. Check the command and give it a name. The skill stores the query text, including any filter values, so remove sensitive details before sharing it with the tenant. It contains no result rows or permissions.

Select the name from **+** with an empty draft. A single `/sum_csv` or `/select_csv` line in the editor's format reopens the form with the saved path, column and filter. Adjust the fields for this run. **Use in chat** inserts the command for review. Send it to query the current file. Reopening the form requires permission to read files. An existing chat draft stays intact.

When a query is immediately followed by a matching write and read, expand the query to see which file matched. This compares the recorded bytes at the time of the read. It says nothing about later edits or whether the filter reflects the intended rule.

### Reuse instructions

Open **+** or press **Ctrl+/** (**⌘/** on macOS) in chat. Search by name, localized label or command, for example `/use word_count` or `sum_csv`. Search runs locally over the options available to you. It does not read skill contents. Use ↑ and ↓ to select, Enter to choose and Esc to clear the query or close the menu. Choosing a saved skill or Rattle tool leaves the draft unsent.

An administrator can save instructions under **Skills** or click **Save skill** beside a question in chat. The latter opens an editable draft with the original prompt. Remove private details and choose a new name before sharing it with the tenant. With the skill tool enabled, pick a name from **+** or choose **Use in chat** on the skill. For ordinary instructions Hex inserts a labeled copy above your draft. Review the text and edit it before sending. A skill is a prompt. It has no Rattle verdict. The shield in the same menu identifies a Rattle tool.

Search by name in **Skills**. Choose **Edit** to see the saved instruction and the UTF-8 byte count. **Save a copy** opens a new draft containing your edits. Give the copy a new name before saving. Saving over an existing name requires the original text to still match. If someone edited the instruction in another tab, you can still save your draft as a copy. Deletion shows the current instruction for review and checks it again when you confirm.

If scheduled reports use this skill, **Edit** and **Delete** show how many will stop, including paused reports. Saving identical text leaves the reports in place. To keep them running while you try a different instruction, use **Save a copy**. If someone changes the linked reports while the editor is open, Hex keeps your draft and refuses to stop the new reports. Reopen the original to review the current count.

## Connect a model

Click the model below the composer or use **Settings → Model**. With no saved configuration, Ratchet tries MLX and then the local API. Choose a discovered model, or enter a model ID manually for a custom server. The connection check sends a short request and may incur charges.

| Provider | Setup |
| --- | --- |
| Local API | The default endpoint is `http://host.docker.internal:11434/v1/chat/completions`. Set `RATCHET_URL` in `.env` and rerun `./ratchet up` to change it. |
| MLX | Start the [Mac model server](../tests/MLX.md) separately. Override `RATCHET_MLX_URL` if needed. |
| OpenAI, DeepSeek or OpenRouter | Enter a provider key and select a model. Switching providers requires entering the corresponding key. |
| Operator | A person or a local client can answer model requests. Inspect the proposed context before sending replies. |
| Offline | Use direct commands and deterministic scripts. |

For a **Local API**, **Tool calls → Auto-select** uses native OpenAI-style functions for Qwen3.5 and Muse-Glimmer-1.5-30B. Other models default to JSON in chat. Choose **OpenAI · tool_calls** to enable functions for a compatible server or **JSON** for a chat template without them. Muse requires native calls. In native mode Hex never executes a tool request printed as ordinary text.

Only use plain HTTP on a trusted network. Files, retrieved notes, chat history and tool output can enter model requests. The reasoning control is a provider hint. Supported models can show a separate reasoning stream. The browser keeps up to 32 blocks in tab memory until reload. Ratchet excludes these blocks from shared chat history and subsequent model requests.

## Permissions and people

The administrator configures tools for the tenant. The composer applies a second limit to the next message.

| Mode | Effect |
| --- | --- |
| Read only | Inspect visible resources without writing. |
| Ask | Review proposed model changes before execution. |
| Auto | Allow the model to remember notes. Other changes still need review. |
| Full access | Also allow enabled workspace file writes and moves. Plugins, project organization, computer actions and source proposals have separate checks. |

Auto and Full access reset to Ask after sending. Direct slash commands are explicit requests and may act immediately. An account menu lets administrators add members, change roles and revoke sessions. Operators can run read-only tasks. Viewers can inspect shared information. The default administrator can create separate tenants.

## Workspace and project root

Relative paths refer to the tenant workspace. Enable the corresponding tools to use `/mkdir docs`, `/write draft.txt Example` and `/move draft.txt -> docs/draft.txt`. A move fails if the destination exists.

To organize a host directory, set `RATCHET_PROJECT` in the local `.env` to its absolute path and run `./ratchet up`. This gives the optional project service a writable mount. Keep the scope narrow. The default tenant administrator can enable **list** and **organize**.

- Use `/project` to inspect the connected root. `/list .` still shows the workspace.
- Use `/organize` to review moves into docs, images, archives, logs, reports and media. Hidden entries, symlinks, existing destinations and protected project files are skipped. A changed plan requires another review.
- A batch can stop after some moves. Read the report before retrying. Remove the setting and restart to disconnect.

### Change one INI setting

Give Hex a relative filename, one section in square brackets, a key and a new value. For example, “Read `client.ini`. In `[payments]` set `timeout` to `45`. Save and read it again.” Enable both read and edit. In **Ask** mode the approval shows the file, section, key and both values. Check the target before choosing **Allow once**. Expand the action later to review the same values and the server response.

This editor handles existing single-line `key=value` entries. Use simple letters, digits, underscores, dots or hyphens for the section, key and scalar. Keep the file small enough for a complete read in one observation (8,192 characters). Duplicate targets, changed files, quoted values and multiline changes are refused. A prompt with an INI filename and a bracketed section uses the scoped editor for model edits. Split changes to multiple files or sections into separate requests.

## Count a workspace file

Choose **+ → Count in a file** or press **Ctrl+/** (**⌘+/** on macOS) and search for `/count`. Pick a unit and a workspace file, then choose **Use in chat**. The command stays in the composer until you send it. This works offline with read access. An operator can use it without write permission.

```text
/count lines notes.txt
/count blank reports/Shift 03.txt
/count nonblank reports/Shift 03.txt
/count words notes.txt
/count bytes notes.txt
/count scalars notes.txt
```

The first argument selects the unit. Everything after the next space is one relative path. Use plain names with letters, digits, spaces, dots, hyphens or underscores. The limit is 512 UTF-8 bytes for the path and 64 KiB for the file. Hidden entries, links and paths outside the workspace are refused.

* `lines` counts lines separated by LF or CRLF. A final newline ends the last line. An empty file has zero lines.
* `blank` counts empty lines and lines containing only whitespace. `nonblank` counts the rest.
* `words` counts runs of non-whitespace characters. `bytes` measures UTF-8 length. `scalars` counts Unicode code points, so a combining mark counts separately.

**Count checked locally** shows the file, byte size and unit. **Reuse query** lets you change the path or unit. Sending it checks permission again and reads the current file. Earlier results stay in the conversation. The direct command uses no model. Its path, number and receipt appear in chat, and the file text stays out of the conversation.

With both reading and skills enabled, an administrator can choose **Save skill** in the count editor. Review the instruction and give it a name. The saved command includes the unit and path. It carries no file contents, previous answer or permission. Choosing the skill reopens the editor. You can point it at another file before inserting the command. A multiline instruction remains an ordinary skill.

For a natural-language request, try `Count nonblank lines in notes.txt. Return only the number.` With native model tools and reading enabled, recognized requests offer a single read of that relative path. The model sees the request, including the path. On this path the read contents stay out of chat and model feedback. Other requests, such as a custom filter or an explanation, may use ordinary file reading and send observations to the configured model.

## Check a message before sending it

Type a question and put the text after a colon. With administrator access in a writable chat, try **Check a text limit** on the welcome screen. It inserts an editable example. You can also paste your own question.

* `Does this fit in 120 UTF-8 bytes: The train leaves at 09:15 🚆`
* `Is this at least 3 words: Meeting moved online`
* `Is this exactly 2 code points: é`

Hex also understands Russian questions. The first regular space or line break after the colon is the separator. Any further spaces, line breaks and punctuation are part of the text. A word is a run of non-whitespace characters. A final newline ends the last line. Code points count combining marks separately and can differ from the number of visible characters.

The first answer comes with a verified tool proposal. Open **Code** to see the generated comparison and **Verified by Rattle** to see the executable digest. Choose **Enable** once to keep it. Cancelling leaves the answer in the chat and installs nothing. Use **Reuse query** next to the question to start again with just the rule. A new question with the same comparison, limit and unit uses the saved executable on the new text. A changed rule requires its own approval. Remove a saved tool in **Tools** to stop automatic reuse.

The supported checks work with the provider disconnected. This is a closed set of English and Russian question forms with whole-number limits through 4,096. A minimum starts at 1. Hex accepts at most 16 KiB for the entire message. It does not interpret additional filters such as excluding punctuation. Other questions use ordinary chat behavior and may go to your selected provider. The local check and its result stay in chat history on the server. They are omitted from later model context. The saved program contains the rule, never the message.

## Convert a duration offline

Ask `How many minutes in 3 hours?` or `Convert 12 days to seconds` in a writable administrator chat. Hex answers in the requested unit and offers the verified converter. Choose **Enable** to keep it. The next time you need that conversion, ask again with a different value. **Reuse query** clears the previous number and places the cursor where the new one goes. In the tool library, use the number alone as input.

Hex recognizes English and Russian questions about fixed weeks, days, hours, minutes and seconds, going from a larger unit to a smaller one. A day means 24 hours. Use one to ten decimal digits from 0 through 4,294,967,295. Calendar months, partial units, rounding and extra instructions fall outside this local path. With a model connected, these other questions can go to the provider. The same chat history, approval and removal rules apply as for text limits.

## Build a tool in chat

As an administrator, connect a model and ask Hex to build a reusable tool. For example, “Make a tool called word_count that counts words separated by whitespace.” To request a draft directly, use **+ → Create tool** or send `/tool` followed by your description.

Hex runs the example in isolation once Rattle has verified the program. A new tool can take longer to preview while Rattle checks its proofs. An incomplete draft, a compiler error or a failed proof can trigger a repair within the remaining step budget. Hex makes at most three attempts in total. If the model repeats code that the compiler already rejected, Hex returns the diagnostic to the model without repeating the build. If an uncontracted draft substitutes a familiar counter for an unrelated operation, Hex can request one correction within the same budget. An explicit unit mismatch or a changed contract stops the draft.

When repairing a failed proof, Hex keeps the first draft's contract. The tool name and example must also stay the same. For a scheduled task, Hex checks the title and schedule. A change to these fields stops the repair before a preview appears. Start a new request to change them. If a replacement changes the contract, edits the caller or uses syntax that Hex cannot compare safely, the draft stops. Try a new request with a small, pure helper and an explicit postcondition.

To choose a name, use a separate sentence such as `Call it byte_size.` A valid explicit name takes priority over a different suggestion from the model. The same workspace, reserved-name and duplicate checks apply.

For a simple count, try `/tool Count UTF-8 bytes in the input text.` Hex can check UTF-8 bytes, Unicode code points, whitespace-separated words and lines. The preview shows the unit next to **Actual output** when this check applies. For example, `猫` occupies three UTF-8 bytes and contains one code point. Hex checks the sample, empty text and a mix of scripts and whitespace automatically. You do not need to supply an expected answer.

Try `/tool Count non-blank lines. Call it filled_rows.` to skip rows made up entirely of whitespace. For the opposite filter, use `/tool Count blank lines.` A final newline ends the last line. It does not create an extra empty one. [How Hex checks filtered counts](COUNT_SCOPE.md)

Inspect the input, output and **Code** in the chat. **Run original example** uses the exact stored input, even after you type a different value. **Example matched** means the new output equals the sample, including whitespace. A mismatch blocks approval. Cancel the draft and request a new one.

Empty strings and examples with edge spaces or control characters are shown as JSON strings. The editable field starts blank if a browser would change the input, such as a Windows line ending. Open **Try your own input**, paste a few lines and click **Test run**. Ratchet uses the stored draft directly. Trial data stays out of the model and chat history. If a trial disproves a checked count, Hex closes the draft across tabs. Only the reason appears in the chat. Successful trials leave the conversation unchanged.

Choose **Cancel** to discard the draft or **Enable** to make it available across chats in the same tenant. Enabling repeats the original example and checks the result against the preview. For checked counts, Hex also repeats the automatic tests and checks each subsequent result on the actual input.

Test runs and installation require the same verified executable you reviewed. If Hex reports that the program changed since preview, generate a new draft and review the code and example again. In this tab, the rejected card loses its previous verification badge and sample. You can still cancel it. For a scheduled task, use **Edit** to request a new draft.

Hex remembers which executable was approved when you install a tool or save a schedule. If a later build differs, Hex blocks the run. Pausing, resuming or changing the time cannot approve a replacement. A deliberate code change requires a new successful check. Programs saved before this feature still go through Rattle, but their original executable identity is unknown.

Try `/use word_count one two three` in another chat. The direct command runs without a model. You can also pick the tool from **+** or ask Hex to use it by name. Remove it under **Tools → Rattle tools**.

A link such as `#/tools/word_count` opens the installed source for review. Following the link never runs it. To inspect an installed tool, open **Tools → Rattle tools** and click its shield. Review the stored source, then choose **Verify without running** or enter text and choose **Test run**. If the stored code changed while the panel was open, reopen the tool and review it again. A test does not send the input to a model or append it to the conversation.

After a saved tool runs in chat, choose **Try your own input** on its receipt. Hex checks the current executable against the original digest before opening the inspector. If another program has taken that name, review it separately in **Tools**.

To check text from your device, select **Choose text file** in the inspector. Pick one UTF-8 file up to 16 KiB without null bytes. The browser shows the byte count and text, including a byte-order mark and original line endings when present. Review the content before sending it. **Verify without running** sends no file text. **Test run** sends the text to the Ratchet server without the file name. The program has no access to the rest of the device. **Detach file** restores your previous typed input. File trials are excluded from downloadable examples.

For a calendar export, ask “How many seconds are in 9 minutes?” and enable the verified tool. Inspect it in **Tools** or from its chat receipt. Choose **Minutes from calendar (.ics)** and select one exported event. Check the two UTC timestamps and the number of minutes. **Test run** sends only the decimal minutes as tool input. For example, 23:50 to 01:10 the next day gives 80 minutes and the tool returns 4800 seconds. Hex shows the [exact tool input](EVENT_INPUT.md) next to the elapsed minutes. For an hours-to-seconds tool, a two-hour event gives an input of 2. A meeting of 80 minutes cannot be represented in whole hours. Use a minutes-to-seconds tool for that meeting. Calendar import appears only on approved fixed-duration conversions. After a successful calendar test, **Copy** puts just the displayed quantity and unit on the clipboard, for example “7200 seconds”. The button requires a deliberate click or keypress. Paste into the app you choose.

The [reader](../frontend/hex/event-duration.ts) accepts a single nonrecurring iCalendar 2.0 event with a UTC start and a positive whole number of minutes. Use either a UTC end time or an explicit time span such as `DURATION:PT1H35M`. For a span, check the calculated UTC end shown before testing. The same UTF-8 and 16 KiB limits apply. Export just one event without alarms or time zone components. The browser does not open links, request calendar access, attach the original file, or add the event to chat or examples. Detach to discard the selection. Rattle verifies the installed program. It does not certify the export or the browser's interpretation of its times.

After a **Test run** with typed input, choose **Add to test cases** to copy the input and result into an editable example. Check the expected output before running the tests. The tool may have made a mistake. This action stays in the panel, preserves unfinished rows and sends no request. The button appears for a new input when a slot is available and the output can be represented exactly in the text box.

For a set of examples, expand **Test cases**. Enter the input and the exact expected output. Choose **Add** for another row, up to six, then **Run tests**. For a word counter, try `one two` → `2` and `one two three` → `3`. Whitespace matters. A mismatch shows the actual output as a quoted string so trailing spaces and line breaks are visible. Choose **First difference** to jump to the first changed character in the expected output. The position counts lines and Unicode code points from one. The two character codes show differences even when they look identical. When one value ends early, the editor marks the end of the shorter text. Enter at least one non-space character in the expected result. Closing the panel clears its examples.

Choose **Download tests** to keep a local JSON file before closing the panel. This file includes the tool name, inputs and expected outputs. Review it for private data before sharing it. To reuse it, inspect the tool again, expand **Test cases** with one blank row and choose **Open test file**. Only files for the same tool name are accepted, with up to six examples and a 1 MiB file limit. Loading examples never replaces a draft, runs a tool or imports a verdict. Review the rows and choose **Run tests** to check the currently installed version.

Each test uses the installed source. The panel checks that all returned executable SHA-256 values match the first one it received. If a binary changes, reopen the tool and review it again. A Rattle verdict covers program safety and declared contracts. The separate pass count measures only the examples you entered.

These tools transform text and perform calculations. They cannot read workspace files, access the network, call models or run other tools. Only administrators outside read-only mode can create or invoke them. Each tenant can keep up to 32 tools. For a recurring file report, [schedule a script](#schedule-a-script). For changes to the engine itself, request a source patch and review it separately.

## Check a Rattle program

As an administrator, choose **Verify Rattle code** in a new chat. Paste a script with `fn run()` or try the included example. **Verify without running** checks the program without executing the script, reading workspace files or calling a model. **Test run** checks the same source and executes it in isolation. **Schedule a task** opens the schedule editor with the same code. If you have already verified it, the badge and digest follow the unchanged source. Changing the title or schedule keeps the badge. Saving still requires the server to check the script.

If Hex replies with a complete code block labeled `rattle` or `rt`, administrators can open it in the same editor with **Verify Rattle code**. The first click copies the source into the editor and keeps your unsent chat draft. It sends no program to the runner. Choose **Verify without running** to request a proof. Review any data access before choosing **Test run**.

To try a proof failure offline, click **Try a bug** in the built-in example. Both versions of `empty` accept zero, but the changed version also accepts seven. Click **Verify without running**. Rattle should report an open goal on `empty` before execution. Expand **Compiler details** for the diagnostic. Click **Fix example**, then verify again. Changing the code clears the previous result. The example controls disappear when you type your own program.

Expand **Verified by Rattle** on a script or tool draft to see the proof stages and the SHA-256 digest of the resulting executable. Editing a script clears the result. A failed proof shows the compiler diagnostic. Older drafts may lack a recorded digest. Every execution still requires a successful Rattle verdict. The Rust dialect allows runtime errors and nontermination. Check that the declared contracts and examples cover what you need.

## Schedule a script

Send `/cron Every weekday at 9, report changes in my workspace`. Hex proposes a title, cron expression and source. Review the preview and next runs. Request a revision, use **Test run**, or click **Enable**. Rattle checks every edited script before it runs. If a proof fails, the script cannot run. A preview can consume model tokens. It does not activate a job or advance the saved snapshot.

**Run** executes a saved task once without changing its schedule. Hex confirms the outcome of that specific run. If a scheduled agent runs out of steps and requests another tool instead of returning a report, the run is marked as failed. If it cannot confirm the result, check **Reports** before trying again.

Hex reserves a scheduled occurrence before it starts. While you see **Waiting for report**, Hex is trying to deliver the previous result. A recorded result can appear as **Report recovered** after a restart. **Outcome unknown** means the action might have taken place. Hex does not repeat it automatically. Check the original destination before choosing a separate run.

Both **Run** buttons refer to the displayed version of the task. If another session changes the task or a run starts, the old button refreshes the card without starting a second action. Look at the current program and its latest report before deciding to start another run. See [recovery and retries](SCHEDULE_RECOVERY.md).

If the task changed in another tab, Hex shows a comparison and keeps both versions. For example, your new title can be combined with a schedule updated elsewhere. If the same field changed in both tabs, choose **Draft** or **Saved** for that field. **Back** returns to your original draft. **Apply to draft** lets you review the result and test the script. Only **Save** updates the task. Pausing the task or reaching its next run does not cause a conflict.

In chat, **Run** uses the saved program and leaves the editor open. Switching languages updates the controls and dates while keeping your draft, proof and comparison choices. Navigating away or reloading the page can discard the draft.

When you save a task, Hex checks the schedule and UTC offset before sending the script to the runner. If a scheduled time passes during verification, Hex skips it and waits for the next one.

Changing only the time preserves the program check against the saved preview. If you edit the code, review it again and use **Test run** to inspect the new behavior before enabling the schedule.

For a deterministic report, open the schedule editor, choose Rattle and try this script with `0 9 * * 1-5`.

```rattle
fn run() {
    let names = hex::files(".");
    let count = names.lines().count();
    hex::post(&format!("Workspace entries: {count}"));
}
```

| SDK | Result |
| --- | --- |
| `hex::files`, `hex::load`, `hex::diff`, `hex::memory` | Read a directory, file, changes or matching notes as a string. Up to eight reads per script. |
| `hex::list`, `hex::read`, `hex::changes`, `hex::recall` | Append results directly to the report. The initial scan is the baseline. |
| `hex::post`, `println!` | Append text. |
| `hex::ask` | Analyze the collected report with a final model call. |
| `hex::agent` | Run a standalone read-only task instead of collecting data first. |

**Verify without running** can pass for a script that reads a file and prints nothing. For local scripts, **Test run** and saving a new script require a report. Use `hex::post` or `println!` to show the result, including a short message when there are no matches. If a scheduled script finishes with only whitespace, Hex records a failed run.

Open **Edit schedule** to set a weekly routine. Select the days and enter a time. For example, start with **On weekdays**, turn off Monday, Wednesday and Friday, turn on Saturday and set **Run time** to 07:45. The preview lists three runs with weekday, year and 24-hour time at the task’s fixed UTC offset. Check the dates before saving. One or more days must stay selected. The picker only appears for a single daily time without a month or calendar date restriction. A complex schedule keeps its expression until you edit it or choose a preset.

Cron accepts five numeric fields with lists, ranges and steps. Sunday is 0 or 7. The UTC offset is fixed at creation. Review schedules after daylight saving changes. Manual runs leave the next scheduled time intact. The schedule page lets you pause, edit, resume or delete a task. Results and errors appear in its own chat.

## Hex Radar

Open the orbit icon in the chat header and choose **Turn on Radar**. Each account chooses separately. From then on, Radar considers your ordinary messages across all chats in this workspace, including conversations you return to later. The active thread does not limit the search. It ignores model replies and messages sent under other accounts. The original conversation still has its usual workspace visibility.

Try “How do I learn street photography?” in one chat and “What is street photography?” in another. The first question leaves a private clue. A second distinct question within seven days starts a watch. A direct statement such as “I love street photography” can start one immediately. Hex uses [English and Russian phrase patterns](../src/radar/interest.rt) with an open vocabulary. It can miss indirect references or guess the wrong phrase. Review the quotes and open either source chat from the map.

For example, ask “Что думаешь про Toyota Camry?” in one chat. In another, say “По Camry бюджет до 2,5 млн в Москве”. The [vehicle matcher](../src/radar/vehicle.rt) can connect a named budget to a single matching car from the past seven days. It keeps both sources. A bare amount in another conversation cannot update a watch. If more than one car could match, Hex leaves them alone.

To bring in an earlier interest, choose **Review past chats**. Hex looks for phrases in stored user turns across the workspace and shows the matching quotes. No model or search provider sees this preview. Older messages lack reliable authorship and may lack action metadata. Review only your own statements and choose **Follow** on each one you want. The server rereads that event and checks the account, chat and Radar revision before saving it. The account-wide web permission, if enabled, covers these new topics too.

Radar checks a common feed of up to 100 Hacker News stories through [Algolia](https://hn.algolia.com/api). It compares topics locally. No account data or topic is sent to that feed. A match must be at most 48 hours old with at least five points. A new match appears in a private notice in chat. Unread results stay on the map when you are away.

### Reply to Hex

Open **From Hex** in the sidebar. Hex posts new Radar matches there even while you are away. The thread belongs to your account in this workspace. The original chats keep their existing visibility. Admins and operators can use this feature.

Expand a suggestion to see the source messages, search phrase and related interests. Hex compares terms in your active watches across chats. Choose **Reply** on a result. Try “why?”, “my interests”, “more like this” or “less like this”. On a current Drom result, “up to 2 million” changes the ceiling for subsequent searches and preserves the original card. These short English and Russian replies run locally.

With the Codex provider, **Ask Codex** sends one question, the recommendation, up to four previous exchanges about that suggestion and your watched topic names across chats. The answer has no tools and cannot update a watch or vote. The checkbox starts off each time. Hex keeps up to 50 suggestions and ten exchanges per suggestion. Forgetting the underlying topic also removes its conversation.

**Learn from skipped suggestions** is optional. The app records a view after at least half the suggestion is visible for four continuous seconds in the focused window. Only views recorded with learning enabled count. After 24 hours without a link click, reply or vote, similar results can move down slightly in the ranking. The [Rattle rule](../gate/src/radar.rt) gates this adjustment. It never removes an eligible result on its own. A late response cancels the signal. Turning the option off clears the view timestamps.

[Hex’s plan](AGENDA.md) can connect your new messages across chats and prepare a useful follow-up. Choose **Set up** for optional planning through Codex or background checks on linked mailboxes. Choose **Calendar** to preview and import an iCalendar snapshot.

The envelope opens [Mail](MAIL.md). Connect a mailbox with an app password and check up to five unread headers on demand. Mail stays separate from Radar, web searches and Codex.

### Search the web for one topic

On a Docker Compose installation, start the optional browser alongside Ratchet with `./ratchet discovery`. The first run may download the pinned Chromium bundle and its system libraries. The browser has no published port, workspace, host browser profile or database connection. Kubernetes and custom installations need a separately provisioned browser. The service stays optional.

1. Open a confirmed topic and choose **Add web search**. Read the search phrase, which can differ from your original words.
2. Confirm only if you want to send that phrase to Google News and English or Russian Wikipedia on future checks. The browser uses new read-only contexts. It searches news, requests encyclopedia entries and tries to read the first article. It never receives your chat, votes, session or model credentials. Providers can see the phrase and network address.
3. Choose **Stop web searches** to revoke that topic's permission. A request already in flight cannot be recalled. Its response is discarded. `./ratchet discovery off` stops the browser for the installation. Saved permissions remain and apply again when the service restarts.

The [browser](../runtime/computer/discovery.mjs) returns up to 12 candidates. News must be less than seven days old. Reference articles may be undated. Results are untrusted text. Hex cannot use them to trigger commands or instruct the model. Opening a result takes you to the source in your own browser.

### Let Hex choose where to look

To let Hex discover new subjects from indirect mentions, enable [Remember my interests](AGENDA.md#remember-my-interests) in **From Hex**. These topics join your other watches. The schedule and the web permission below also apply to them.

Open **From Hex → Interests → Web alerts → Set up**. If you already receive a daily digest, choose **Edit** beside it. Pick a mode and confirm. This permission covers current and future confirmed interests. Existing digests keep their schedule until you change it. Single-topic grants stay separate. A lone question stays private.

- **As soon as found** queues a first search immediately. Hex checks eligible topics about every 30 minutes and posts a useful result to **From Hex** as soon as the check finishes. The scheduler polls twice a minute and handles queued topics in turn. This is an in-app message. You can close the tab and read it later.
- **Daily web digest** checks each eligible topic once per local day after your chosen hour (19:00 by default). Check the time zone. A late start can catch up that day. An empty successful search ends that day's check.

In the first mode, if no result qualifies, [Rattle](../src/radar/rewrite.rt) can try one more phrase without a model call. For example, “latest lunar eclipse news” becomes “lunar eclipse”. For short topics Hex can append “news” or “новости”. If a specific subject word drops out of the query, the title or excerpt must still mention it. Hex keeps vehicle searches and numeric constraints intact. The database checks the new phrase against the approved one and authorizes it once. Both phrases can reach public providers.

For immediate alerts, articles and news need a publication timestamp less than seven days old. Future dates and undated pages drop out. Hex also screens for explicit past dates in English and Russian. A recent publication can still contain outdated information. Drom listings get a live availability and filter check instead.

Try “Думаю купить Toyota Camry” and then “В Москве до 2,5 млн от 2018 года” in the same chat. A short purchase statement can start a watch on its own. [Hex](../src/radar/vehicle.rt) can add one follow-up to a single open car search in that chat within an hour. It keeps both quotes on the map. Include the model name when continuing in another chat. A phrase you previously approved individually stays fixed.

- For supported car searches, Hex translates make, model, city, price, year and mileage into [Drom filters](../runtime/computer/drom.mjs). It checks individual listings before delivery. A limited catalog covers common Russian cities and models. Unsupported filters can leave a search empty. Hex never contacts sellers.
- For other topics, [Hex](../runtime/computer/scout.mjs) looks for relevant Bing results, checks pages from up to four distinct sites and falls back to Google News if it finds no usable pages. The daily digest can also include Wikipedia. The search provider receives the phrase, potentially including your budget and city. Sites see requests and your server's network address. On networks using synthetic DNS, the browser checks discovered hostnames via Cloudflare DNS.
- The [Docker browser](../runtime/computer/scout-transport.mjs) reads public HTTPS documents in disposable contexts. It blocks redirects, private addresses, sign-ins, scripts and subresources. Pages requiring JavaScript, authentication or challenges may yield no matches.

A message contains up to three links for one topic. Open the map to inspect the quotes, original topic, successful search phrase and sources. Ratings apply to the first result. Hex waits for you to read or rate a message before checking that topic again. It remembers recent links per watch. Immediate alerts also compare article titles across your topics. Failed requests can retry after five and then fifteen minutes.

Stop one topic to exclude it from automatic searches until you resume it. Stopping web alerts restores any separate single-topic permissions. Turn off and erase Radar to withdraw both.

### Teach Hex what is useful

For interests learned from two chats by the optional planner, Hex drops a result if its negative preference score outweighs its positive score by 18 points or more. A close match to a recent downvote can therefore stay out of the digest entirely. Unanswered suggestions can change the order when passive feedback is on. Only explicit ratings count toward this threshold.

**Useful** and **Not for me** rate the displayed story, clear it and queue the next search. **Mark as read** keeps it without training. For example, rating a story about film cameras can change which photography article wins next. There is one current result per watch. An unanswered suggestion stays put.

The [Rattle ranker](../src/radar/rank.rt) compares the candidates with your 30 most recent ratings across topics. Shared title terms outside the search phrase carry more weight than the site or topic alone. Recent votes count more. A new account starts with topic match, source quality signals and freshness. A [Rattle contract](../gate/src/radar.rt) checks permission, ranking and inclusive price and year limits on the supplied inputs. The parser and the website supply those inputs. It cannot prove the phrase captures your intent or that a story is accurate. Neither matching nor ranking makes a model call.

For each title term, the ranker starts with one positive and one negative example as a neutral prior. A rating loses half its weight after 14 days. The strongest favorable and unfavorable terms contribute separately. Source and topic carry smaller weights. If you opt into passive feedback, an unanswered exposure counts less after a week and stops influencing ranking after 30 days.

After two ratings on a topic in 28 days, the ranker can give a qualifying article with a new angle four extra points. [Rattle](../gate/src/radar.rt) checks the bonus requires sufficient quality and no negative or ignored signal. This can change the order of close results. It cannot admit an excluded article. Car listings do not get the bonus. The [activity log](AGENDA.md#hex-brain) shows the explanation for the selected item.

Run `sh tests/mission-soak.sh --recommend` to replay the ranking decisions with a scripted search service. The test simulates age and passive signals.

The scheduler checks for work roughly twice a minute. Outside account-wide web alerts it revisits unmatched topics after 15 minutes. A failed search leaves the previous check time unchanged. A two-minute database lease prevents concurrent browser requests for the same watch. Each account has up to 20 topics. Unconfirmed clues expire after seven days. Up to 256 URL fingerprints per watch prevent repeats beyond the training window.

Deleting either source chat removes the linked watch and feedback. **Forget topic** does the same and mutes the topic with a fingerprint (up to 20). **Turn off and erase Radar** also removes the mute list. Database administrators and backups remain inside the trust boundary.

Run `sh tests/mission-soak.sh --radar` with the verified engine to replay opposite ratings against identical candidates in a disposable database. Run `node tests/discovery.mjs --live` after provisioning the browser to test real public sources with sample topics.

## Personal suggestions

Open your account, select **Personal suggestions** and choose **Enable**. This optional view ranks four starter prompts for planning, follow-ups, comparisons and decisions. **Copy** puts a prompt on your clipboard. It never sends a message or starts a task.

Choose **Useful** or **Less relevant** to change the order for your account. Only explicit votes count. Reading, copying and ignoring a suggestion have no effect. Ratchet uses no chat history, model calls or background jobs here. Workspace prompts, permissions and mission priorities stay unchanged.

PostgreSQL stores the two counters per prompt on your account. A vote applies once to the version you saw. If the connection drops, **Refresh** reads the latest state. Each counter stops at 255. **Turn off and erase votes** clears all eight counters after confirmation. Other workspace members cannot read your votes through Ratchet. Database operators and backups remain part of the trust boundary.

The [Rattle comparator](../gate/src/lib.rt) compares the ratios `(useful + 1) / (useful + less relevant + 2)` by integer cross multiplication. Ties keep the original prompt order. The contract checks the comparison. User satisfaction, the database and the web interface are outside that proof.

## Memory and feedback

Click the database icon on an answer, edit the proposed note and save. This administrative action needs no model call. Each line is a separate note. Start a line with `!` to prioritize it. The limit is 4 KiB per note and 64 KiB per tenant. The knowledge base retrieves up to eight distinct notes using local character trigram similarity. One- and two-character terms such as Go and CI match whole words regardless of case.

**Version history** keeps the last 12 versions of the whole knowledge base, including agent edits. Restoring preserves the current version for undo. To remove an old note from the journal, save the edited memory and clear history. Original conversations and backups are separate.

Click **Improve** to give feedback such as *“Start with the decision and put the evidence below it.”* Inspect the example, edit the rule and save it if it helps. You can roll back the last instruction change. For code changes see [reviewing proposals](DEVELOPMENT.md#review-a-code-proposal).

## Optional computer access

Run one foreground adapter from the repository root. Set `RATCHET_TENANT` for a different tenant. Python 3 and Docker are required. The browser uses npm and the Mac adapter uses Swift.

```sh
./ratchet computer browser
./ratchet computer browser https://example.org
./ratchet computer mac com.apple.TextEdit
```

The first command starts an offline test page. The second uses a temporary Chromium profile for a single HTTPS origin. The third controls a selected application and requires macOS Accessibility access. Select the device in chat and confirm each action. Visible text goes to the selected model. Keep sensitive windows closed. Press Ctrl+C in the terminal to disconnect.

### Watch Hex use Chromium

In chat, open **+ → Computer → Connect a device**. Choose **Offline demo**, turn on **Show a live preview** and copy the command. Run `./ratchet computer browser --watch` from the Ratchet checkout. The first run may download dependencies. Open the private link printed in the terminal on the same computer.

Select **Refresh** in the dialog, choose the connected Chromium device and ask Hex to type a sample note and click **Show**. Approve the actions you want. For a live site, choose **One website**, turn on the preview and replace the example origin in `./ratchet computer browser https://example.org --watch`. Switching targets turns the preview option off. The Mac adapter has no viewer.

The viewer shows the current browser viewport at most once per second. It has no input controls for the remote browser. **Pause** hides the preview and stops fetching frames in that tab. Hex can continue working. Stop the adapter with Ctrl+C to end capture and close the local viewer.

The browser runs inside Docker. The viewer listens on loopback and keeps only the latest frame in memory. Treat the link as a secret. Its key is removed from the address bar on load, so reloading requires the original link. Common form controls and embedded frames are masked, but text on the page, including a submitted note, can be visible. Use sample data and avoid sensitive pages. Without `--watch` the adapter never takes screenshots.
