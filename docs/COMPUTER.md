# Use the isolated browser

Start the offline demo in an interactive terminal from your Ratchet checkout.

```sh
./ratchet computer browser --watch
```

Open the private preview link on the same machine. In chat, select **+ → Computer**, refresh the device list and pick **Chromium · offline**. Ask Hex to type a sample note, click **Show** and report what appears. Review the proposed command and target before approving each step. An administrator can reject any step, including an inspection.

To allow one public HTTPS origin, start `./ratchet computer browser https://example.org --watch` instead. The sample page opens first. Ask Hex to open a URL on the paired site. By default, the browser runs in Docker with a temporary profile. Omit `--watch` to skip screenshots and the loopback viewer. Press Ctrl+C in the terminal to disconnect and close Chromium.

## Keep a dedicated browser profile

In chat, open **+ → Computer → Connect a device → One website** and turn on **Save a browser profile**. Enter the domain and a short local name. Copy the generated command to a private terminal in the Ratchet checkout. The picker never asks for a passphrase or starts a process. Select **Delete local profile** to see the separate removal command.

Use `--profile` to keep site data across adapter and container restarts. Choose a trusted site and a tenant whose administrators you trust. **Sharing lets Hex act as the signed-in account with the usual per-action approvals.** A grant covers the tenant’s administrators. It cannot be limited to a single Ratchet user, chat, provider or model.

Run from your Ratchet checkout in a private interactive terminal.

- Use a running Docker Compose installation on a local Unix socket, npm and Python 3.10+ with `hashlib.scrypt`. The first run may download browser dependencies.
- Replace the example with a lowercase HTTPS hostname that resolves to public IPv4 addresses. Omit paths, custom ports and IP literals.
- Choose a name of 1–32 lowercase letters, digits, underscores or hyphens, beginning with a letter or digit. Profiles and checkpoints are separate modes. Omit `--watch` to skip the private read-only preview.

```sh
RATCHET_TENANT=default ./ratchet computer browser https://example.org --profile work --watch
```

As soon as you pair, tenant administrators can see the site and a fresh pairing code in the device label. The profile name stays local.

1. **Unlock locally.** Check the profile name, tenant and origin in the terminal. Create and confirm a separate passphrase of at least 12 characters at the hidden prompts. There is no recovery. On subsequent runs enter the same passphrase.
2. **Open the site.** Every profile starts on the demo page under local control. Hex cannot inspect or act. Enter `inspect`, then `open https://example.org/`. Check the account shown on the site. Only sign-ins compatible with the [existing commands](#read-the-snapshot) and one origin can work. Password fields and cross-site sign-in redirects are unavailable. Keep credentials and codes out of commands and chat.
3. **Share only if needed.** Enter `/share`, review the warning and type `/confirm share` within 60 seconds. In chat, match the site and pairing code to your terminal before approving a fresh inspection. For up to five minutes, tenant administrators and the selected model can receive authenticated page content through approved requests.
4. **Take control.** Type `/takeover` to stop sharing early. An action in progress can finish. Previously shared content may remain in chat. Each new grant requires another review with `/share`, even if chat suggests `/resume`.
5. **Save and close.** Under local control, enter `/save-exit`, then `/confirm save-exit` within 60 seconds. Wait for **Encrypted browser profile saved**. Use `/cancel` to cancel either review. Repeat the launch command and open the site to continue. Sites can expire sessions and session-only data may disappear on close.
6. **Sign out.** Use the site's sign-out control, verify the result and repeat step 5 to keep the signed-out state.

Ctrl+C or a crash before saving discards local changes. This leaves any completed actions on the site in effect. If a save was interrupted, check the account before sharing again. A pending write can block reuse until you forget the profile.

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

1. Type `/takeover` and press Enter in the foreground adapter terminal. An action already in progress can finish. Wait for **Local control** and the snapshot before entering commands. If you approved a handoff in chat, type `inspect` to see the page.
2. Enter one browser command per line, such as `fill @e1 Sample note` followed by `click @e2`. Type `/help` for the list. The terminal drives the same restricted browser. During local control the adapter rejects Hex's requests, including inspections. The read-only preview shows who has control with each fresh frame. Its **Pause** button only hides the preview. Use the terminal message to confirm that Hex has stopped.
3. To share the page again, type `/resume` in temporary or checkpoint mode. For a [dedicated profile](#keep-a-dedicated-browser-profile), review `/share` and enter `/confirm share`. Hex needs a new approved inspection. Send a new message if its turn ended. To close the session without sharing the page, press Ctrl+C.

Local input requires both standard input and output to be terminals. A handoff with redirected streams stops browser requests until the adapter disconnects. Restart it interactively for manual control.

## Protect private data

Use sample data. Keep passwords, payment information and verification codes out of chat and terminal commands. The browser omits password, file and common sensitive autocomplete controls from snapshots. It excludes text field values and editable regions from page excerpts. The selected model can still see page text, labels and submitted content, including content you entered locally if it is visible after you resume. Sites can copy or display form data elsewhere. Terminal scrollback may retain commands and output.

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
