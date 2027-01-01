# Use the isolated browser

Start the offline demo in an interactive terminal from your Ratchet checkout.

```sh
./ratchet computer browser --watch
```

Open the private preview link on the same machine. In chat, select **+ → Computer**, refresh the device list and pick **Chromium · offline**. Ask Hex to type a sample note, click **Show** and report what appears. Review the proposed command and target before approving each step. An administrator can reject any step, including an inspection.

To allow one public HTTPS origin, start `./ratchet computer browser https://example.org --watch` instead. The sample page opens first. Ask Hex to open a URL on the paired site. By default, the browser runs in Docker with a temporary profile. Omit `--watch` to skip screenshots and the loopback viewer. Press Ctrl+C in the terminal to disconnect and close Chromium.

## Keep a dedicated browser profile

In chat, open **+ → Computer → Connect a device → One website** and turn on **Save a browser profile**. Enter the domain and a short local name. Copy the generated command to a private terminal in the Ratchet checkout. The picker never asks for a passphrase or starts a process. Select **Delete local profile** to see the separate removal command.

Use `--profile` to keep site data across adapter and container restarts. Approved actions can use the site's signed-in account. Choose a trusted site and workspace. To limit access to one administrator session, use [named sharing](#share-with-one-administrator-session). **Confirming `/share` or `/share N` without a username gives every workspace administrator access to the device and its approvals.** In both modes, the selected model can receive page text and chat history can include results.

Run from your Ratchet checkout in a private interactive terminal.

- Use a running Docker Compose installation on a local Unix socket, npm and Python 3.10+ with `hashlib.scrypt`. The first run may download browser dependencies.
- Replace the example with a lowercase HTTPS hostname that resolves to public IPv4 addresses. Omit paths, custom ports and IP literals.
- Choose a name of 1–32 lowercase letters, digits, underscores or hyphens, beginning with a letter or digit. Profiles and checkpoints are separate modes. Omit `--watch` to skip the private read-only preview.

```sh
RATCHET_TENANT=default ./ratchet computer browser https://example.org --profile work --watch
```

The profile device appears only while shared. The device list updates on the next heartbeat and refresh. The device label shows the site and a short identifier. The profile name stays local.

1. **Unlock locally.** Check the profile name, tenant and origin in the terminal. Create and confirm a separate passphrase of at least 12 characters at the hidden prompts. There is no recovery. On subsequent runs enter the same passphrase.
2. **Open the site.** Every profile starts on the demo page under local control. Hex cannot inspect or act. Enter `inspect`, then `open https://example.org/`. Check the account shown on the site. Only sign-ins compatible with the [existing commands](#read-the-snapshot) and one origin can work. Password fields and cross-site sign-in redirects are unavailable. Keep site credentials and sign-in codes out of commands and chat.
3. **Choose who can use the browser.** Skip to step 6 to stay local. For one administrator, [pair a session](#share-with-one-administrator-session). For **all workspace administrators**, enter `/share N` with 1–5 whole minutes. Plain `/share` means `/share 5`. Review the site, tenant and duration, then enter `/confirm share` within 60 seconds or `/cancel` to stay local.
4. **Select the device again for every grant.** In chat, open **+ → Computer → Refresh**, match the site and short identifier to the terminal and check the time left beside **Chromium profile**. Select it and approve a fresh inspection before any action. Review each subsequent request.
5. **Check or stop sharing.** Type `/status` for the remaining time in minutes and seconds (`mm:ss`). With `--watch`, the private preview also shows a countdown while live. Viewing, pausing or closing the preview never grants or revokes control. Enter `/takeover` in the terminal to withdraw access immediately, even while a request is pending.
6. **Save and close.** Under local control, enter `/save-exit`, then `/confirm save-exit` within 60 seconds. Wait for **Encrypted browser profile saved**. Use `/cancel` to discard the review. Repeat the launch command and open the site to continue. Sites can expire sessions and session-only data may disappear on close.
7. **Sign out when finished.** Under local control, use the site's sign-out control, verify the result and repeat step 6 to keep the signed-out state.

The timer runs even when idle. Expiry and takeover return control to you. Hex loses access to inspections and actions, and queued requests are discarded. If the chat is still waiting for a decision or relay reply, choose **Stop** in chat. **An operation already sent to Chromium can still finish.** Taking control cannot undo it. Wait for any pending operation, then check the page locally with `inspect` before retrying.

An individual profile request has a three-second deadline after approval. If it times out, the adapter discards the reply. Check `/status` and inspect again before deciding whether to repeat an action. A request timing out does not extend or restart the grant.

Grants never renew or survive a restart. To allow more time, wait for expiry or take control, then repeat steps 3–4. The `/resume` command cannot share a profile. Only a confirmed `/save-exit` saves changes.

Ctrl+C or a crash before saving discards local changes. This leaves any completed actions on the site in effect. If a save was interrupted, check the account before sharing again. A pending write can block reuse until you forget the profile.

### Share with one administrator session

1. In the private profile terminal, enter `/share N USER`, for example `/share 2 demo_admin`. Choose 1–5 whole minutes and the exact Ratchet username (2–40 characters from `a-z`, `0-9`, `_` and `-`). The browser stays under local control during the 60-second review.
2. In the tab where the administrator will use Hex, check the signed-in workspace and open **+ → Computer → Refresh**. Read the 16 lowercase hexadecimal characters beside **Chromium pairing**. **Do not select this row.** It only displays the code. A separate login as the same user gets a different code. Tabs sharing one login share its access.
3. Verify the administrator and read the code directly from the intended session. Enter `/confirm share CODE` in the private terminal within the review window. Keep the code out of chat and model prompts. Any other input, including `/status`, cancels the review.
4. After the next heartbeat, refresh the device list in that same session. Match the site and short identifier to the terminal, select **Chromium profile** and approve a fresh inspection. Only the paired session can use the device, approve or deny its actions and handle its pending relay requests. The server rechecks the session, workspace, administrator role and current grant at each of these steps. A revoked session loses access. Signing in again requires a new pairing.

An unmatched code grants no access, even if the terminal starts counting down. If the device does not appear after a refresh, enter `/takeover`, check the username and workspace, then repeat pairing with a fresh code. With an older broker that lacks named sharing, the terminal keeps local control. It never falls back to workspace-wide sharing.

### Try a one-minute grant without signing in

This exercise shares the device with all administrators in a test tenant. Use the profile command above with a new name. Pairing requires DNS. Stay on the built-in demo page, skip `open` and use only sample text.

1. Enter `/share 1`, then `/confirm share`. Check `/status` and the live preview. Leave the browser idle for one minute and check that `/status` reports local control.
2. Repeat both sharing commands. Refresh the device list, select the device and ask Hex to inspect the demo page. Approve only that inspection. Enter `/takeover`, check `/status` and refresh the list to verify the device disappears.
3. Enter `inspect` locally. Use the current references to fill **Note** with `Sample note` and click **Show**. Check the result in the preview. Press Ctrl+C to exit without saving.

### Check access with two administrators

On an isolated test installation, sign in with three separate test sessions. Use two administrators in the same workspace and one in another tenant. Start a new profile in the first workspace and stay on the demo page. Keep the private preview link to yourself.

1. Pair the first administrator's session by name. Refresh **+ → Computer** in all three sessions. Only the paired session should show the device. Request an inspection there and leave it pending. Reload Ratchet in the other sessions. Neither should show that approval. Choose **Deny** in the paired session.
2. Reselect the device and request another inspection. While approval is pending, enter `/takeover` or wait for expiry. Verify local control with `/status`, stop any waiting chat and refresh the device lists after the next heartbeat. The device should disappear. A fresh grant requires a new selection and inspection.
3. To test workspace-wide access on the same demo page, enter `/share 3` and `/confirm share`. Both workspace administrators should now see the device. Request an inspection in the first session and reload Ratchet in the second. The second administrator can choose **Deny**. The other tenant should still see neither the device nor its approval. End with `/takeover`.

### Storage and deletion

Ratchet opens a dedicated [Playwright persistent context](https://playwright.dev/docs/api/class-browsertype#browser-type-launch-persistent-context) on the container’s temporary `tmpfs` volume. It never imports a personal browser profile. A save can include persistent cookies, local storage, history and preferences. Tabs and session storage are excluded. Large profiles can fail to save. The archive limits are 32 MiB before compression and 16 MiB encrypted.

The passphrase stays on the host. The host derives a key with scrypt and passes it to the Docker adapter. The adapter encrypts the archive with AES-256-GCM and binds it to the OS account, checkout path, tenant, origin and profile name. The host stores it under `~/.ratchet-profiles/` with owner-only permissions.

Each tenant can pair one browser at a time. An open profile is locked against reuse and deletion. Use separate OS accounts for different people. Encryption protects the saved archive. Anyone controlling your host or Docker can access a running session.

To delete the saved profile and any interrupted write, close the adapter first. From the same OS account and checkout, run this command **before moving the checkout**. Deletion is immediate and works offline without Docker, DNS, a running engine or the passphrase.

```sh
RATCHET_TENANT=default ./ratchet computer browser https://example.org --forget-profile work
```

An empty lock file remains. Local deletion leaves backups and server-side sessions untouched. Revoke active sessions on the site if needed.

## Return to a public page after a restart

Use a checkpoint to continue reading a public page at the same vertical offset. Each checkpoint pairing starts with a fresh Chromium profile. **Sign-ins, cookies, site storage, form entries, screenshots and browser history do not carry over.** The adapter never replays clicks or submissions.

In an interactive terminal, choose a site you trust and set the tenant explicitly. Replace the example site with your own public HTTPS origin. Omit `--watch` if you do not want a preview.

```sh
RATCHET_TENANT=default ./ratchet computer browser https://example.org --checkpoint --watch
```

1. **Start locally.** Hex cannot inspect or act. Enter `inspect`, then `open https://example.org/`. Navigate on that site and use `scroll down` to reach a section you want to revisit.
2. **Save.** Enter `/save`. Check the full URL and scroll position shown in the terminal. Paths can contain private identifiers or access tokens. If the path is safe to keep, type `/confirm save` within 60 seconds. This replaces any previous checkpoint for this pairing. Use `/cancel` to discard the review. Ctrl+C closes the browser.
3. **Restore.** Run the same command again. The demo opens first. Enter `/restore` to review the saved destination. Only `/confirm restore` requests that page. It contacts the site and tries to scroll to the saved offset. Content can change. If navigation fails, redirects or cannot reach the offset, inspect the current page locally before continuing.
4. **Share when ready.** Check the page and type `/resume` to allow new requests from Hex. Select the new device in chat and approve a fresh inspection. To return to local control, type `/takeover`. Checkpoint commands work only in the foreground terminal under local control.

To delete the saved position, enter `/forget` followed by `/confirm forget`. This leaves the current page open. To remove the record after disconnecting or after an interrupted save, use the following command from the same checkout. It works without DNS, Docker or an engine connection and deletes immediately.

```sh
RATCHET_TENANT=default ./ratchet computer browser https://example.org --forget-checkpoint
```

### Scope and limits

- Each OS user, checkout path, tenant and HTTPS origin has one independent slot. The adapter writes the URL, scroll offset and a scope hash as **plaintext** in an owner-only file under `~/.ratchet-checkpoints/`. Moving the checkout changes the slot. Remove unwanted checkpoints before moving it. Local backups and terminal history may retain copies.
- The broker grants computer access by tenant and administrator role. It does not identify an individual Ratchet user to the adapter. Use a separate OS account for each person. After `/resume`, tenant administrators with the usual approvals can inspect the visible page. The checkpoint file stays on the host.
- Use a lowercase DNS name with a public IPv4 address. Checkpoints reject IP literals, synthetic DNS addresses, custom ports and private destinations. The adapter checks DNS on each pairing and pins one address. Checkpoints accept simple paths up to a total URL length of 1,024 characters. Each path component may contain ASCII letters, digits, dots, underscores, hyphens and tildes. Queries, fragments, escapes, duplicate slashes and `.` or `..` components are excluded.
- Without `--checkpoint` the adapter never reads or saves checkpoints. Offline demo mode and the Mac adapter have no checkpoint support.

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

1. Type `/takeover` and press Enter in the foreground adapter terminal. An action already in progress can finish. Wait for **Local control** and type `inspect` for the latest snapshot. Do the same after a handoff in chat.
2. Enter one browser command per line, such as `fill @e1 Sample note` followed by `click @e2`. Type `/help` for the list. The terminal drives the same restricted browser. During local control the adapter rejects Hex's requests, including inspections. The read-only preview shows who has control with each fresh frame. Its **Pause** button only hides the preview. Use the terminal message to confirm that Hex has stopped.
3. To share the page again, type `/resume` in temporary or checkpoint mode. For a [dedicated profile](#keep-a-dedicated-browser-profile), choose the intended administrators again and confirm a fresh grant. Reselect the device in chat. Hex needs a new approved inspection. Send a new message if its turn ended. To close the session without sharing the page, press Ctrl+C.

Local input requires both standard input and output to be terminals. A handoff with redirected streams stops browser requests until the adapter disconnects. Restart it interactively for manual control.

## Protect private data

The approval shows the proposed command and may include target text. Only a successful browser request supplies a fresh snapshot. The selected model receives that text. Named sharing limits the device, approvals and pending relay requests to the paired session. The provider configuration, chat transcript and history remain workspace resources. The chat records a generic observation, but prompts and answers can quote page content. Expiry and takeover cannot recall information already shared with the workspace, model provider or relay client.

Use sample data. Keep passwords, payment information and site verification codes out of chat and terminal commands. The browser omits password, file and common sensitive autocomplete controls from snapshots. It excludes text field values and editable regions from page excerpts. The selected model can still see page text, labels and submitted content, including content you entered locally if it is visible after you resume. Sites can copy or display form data elsewhere. Terminal scrollback may retain commands and output.

Keep the preview link private. The viewer masks common fields and frames, keeps the newest frame in memory and has no browser input endpoint. [Preview details](GUIDE.md#watch-hex-use-chromium) cover its lifetime and limits.

## Offline checks

```sh
python3 -I -B -m unittest discover -s tests -p 'test_browser_*.py'
node tests/computer-network.mjs
node tests/computer-checkpoint.mjs
node tests/computer-capsule.mjs
node tests/computer-profile-stdio.mjs
```

The Python checks cover local storage, offline deletion, terminal grants, simulated Docker processes and a loopback viewer. The Node checks use fixtures. With [Playwright and a test browser](DEVELOPMENT.md) installed, run the intercepted HTTPS tests. The profile checks cover synthetic sign-in, restart, mismatched keys and scopes, and saved logout. The host test also exercises the actual passphrase derivation, private adapter channel and offline deletion with a throwaway profile.

```sh
node tests/computer-agent.mjs
node tests/computer-profile.mjs
python3 -I -B tests/computer-profile-host.py
```

To repeat the profile checks across disposable containers, use a prepared Linux x86-64 browser bundle and a cached `ubuntu:24.04` image. Replace the bundle path if needed. The containers run without network access or real accounts.

```sh
node tests/computer-profile-docker.mjs .toolchain/computer
```
