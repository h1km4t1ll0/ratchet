# Use the isolated browser

Start the offline demo in an interactive terminal from your Ratchet checkout.

```sh
./ratchet computer browser --watch
```

Open the private preview link on the same machine. In chat, select **+ → Computer**, refresh the device list and pick **Chromium · offline**. Ask Hex to type a sample note, click **Show** and report what appears. Review the proposed command and target before approving each step. An administrator can reject any step, including an inspection.

To allow one public HTTPS origin, start `./ratchet computer browser https://example.org --watch` instead. The sample page opens first. Ask Hex to open a URL on the paired site. The browser has a temporary profile and runs in Docker. Omit `--watch` to skip screenshots and the loopback viewer. Press Ctrl+C in the terminal to disconnect and close Chromium.

## Read the snapshot

Each inspection and successful action returns a fresh snapshot. A typical pair of rows on the demo page looks like this.

```text
1 INPUT @e1 textbox "Note" [click, fill]
2 BUTTON @e2 button "Show" [click]
```

The first number is the legacy numeric ID. Hex can use either `@e1` or `1`. Reordering and scrolling preserve references to the same controls. Replacing a node, changing its identity or navigating can retire a reference. A snapshot belongs to a single browser session. The broker supplies its version with an approved command. The adapter checks the current node, state and available actions before acting. If the page changed, inspect again and review the new target.

| Input | Effect |
| --- | --- |
| `inspect` or `observe` | Read the page title, visible text, scroll position and a bounded list of visible controls. |
| `open https://example.org/` | Open a URL on the paired site. Offline mode has no site access. |
| `fill @e1 Sample note` | Replace text in an editable field. |
| `click @e2` | Click the referenced control. |
| `check @e3` or `uncheck @e3` | Set a native checkbox. A radio button supports `check`. |
| `select @e4 Flex plan` | Choose a listed option by its unique label in a single-select control. |
| `press Tab`, `press Enter` or `press Escape` | Send a key with the observed focus. |
| `scroll down` or `scroll up` | Move the page by 600 pixels and refresh the snapshot. |
| `handoff` | After approval, stop the agent's browser work and leave the page open for local control. |

Use the references and actions in the latest snapshot. Large pages and lists may be incomplete. Embedded frames and arbitrary selectors, scripts and coordinates are outside this command set. The separate [Mac adapter](GUIDE.md#optional-computer-access) continues to use numeric IDs with inspect, click and fill.

## Take control in the terminal

1. Type `/takeover` and press Enter in the foreground adapter terminal. An action already in progress can finish. Wait for **Local control** and the snapshot before entering commands. If you approved a handoff in chat, type `inspect` to see the page.
2. Enter one browser command per line, such as `fill @e1 Sample note` followed by `click @e2`. Type `/help` for the list. The terminal drives the same restricted browser. During local control the adapter rejects Hex's requests, including inspections. The preview stays read-only. Its **Pause** button only hides the preview.
3. When you are ready to share the page again, type `/resume`. Hex needs a new approved inspection. Send a new message if its turn ended. To close the session without sharing the page, press Ctrl+C.

Local input requires both standard input and output to be terminals. A handoff with redirected streams stops browser requests until the adapter disconnects. Restart it interactively for manual control.

## Protect private data

Use sample data. Keep passwords, payment information and verification codes out of chat and terminal commands. The browser omits password, file and common sensitive autocomplete controls from snapshots. It excludes text field values and editable regions from page excerpts. The selected model can still see page text, labels and submitted content, including content you entered locally if it is visible after you resume. Sites can copy or display form data elsewhere. Terminal scrollback may retain commands and output.

Keep the preview link private. The viewer masks common fields and frames, keeps the newest frame in memory and has no browser input endpoint. [Preview details](GUIDE.md#watch-hex-use-chromium) cover its lifetime and limits.
