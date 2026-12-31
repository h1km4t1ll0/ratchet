# Review personal sources in Hex

Run `./ratchet personal` from the repository root with Python 3.10+. Choose how data enters **From Hex → Hex’s plan**.

- [Preview once](#start-with-one-source) in a private terminal. No Ratchet login, scheduler, extra package or model is required. Saving a selection [replaces the manual calendar snapshot](#save-a-private-snapshot).
- [Keep one source in sync](#keep-one-source-in-sync) with an optional host process. Each source has separate consent and storage. Sync leaves manual imports, mail and other sources alone.

## Start with one source

Choose only the sources you want to inspect. Supply a separate, short-lived, read-only access token at each hidden prompt. Keep secrets out of command arguments, configuration files and chat. Folder IDs and repository names appear in your shell history if you type them on the command line.

### Google Calendar

```sh
./ratchet personal --calendar --days 14
```

Use a Google OAuth access token with these two scopes.

- `https://www.googleapis.com/auth/calendar.calendarlist.readonly` for the [calendar list](https://developers.google.com/workspace/calendar/api/v3/reference/calendarList/list).
- `https://www.googleapis.com/auth/calendar.events.owned.readonly` for [events on calendars you own](https://developers.google.com/workspace/calendar/api/v3/reference/events/list).

Use your approved OAuth client. For manual testing, Google's [OAuth 2.0 Playground](https://developers.google.com/oauthplayground/) can authorize the listed scopes and exchange the authorization code. Use the access token only. This one-time preview never requests a refresh token.

Review the first page of up to 250 owned calendars. Type `READ 1` to preview the first calendar or replace the number with your choice. Enter alone skips it. Google expands recurring events into instances. The preview includes ongoing and upcoming events in the selected window of 1–90 days, up to 100 on one page. It requests IDs, status, titles and start/end fields. Attendees, descriptions and conference links stay out of the request.

The preview shows UTC. All-day events use the calendar's named time zone at each midnight, including daylight saving changes. The ending date is exclusive. A missing time zone database or invalid timestamp stops the import. Check the preview before saving.

### Google Drive

```sh
./ratchet personal --drive FOLDER_ID
```

Replace `FOLDER_ID` with the folder identifier from Drive. Use a separate Google OAuth token with `https://www.googleapis.com/auth/drive.metadata.readonly`. That permission can cover metadata beyond the selected folder. The client requests [folder metadata](https://developers.google.com/workspace/drive/api/reference/rest/v3/files/get) first. Check the name and ID. Type `READ` to view [direct children](https://developers.google.com/workspace/drive/api/reference/rest/v3/files/list), up to 20 files ordered by modification time. The reader excludes folders, shortcuts and trashed entries. It never downloads documents or follows links.

### GitHub

```sh
./ratchet personal --github OWNER/REPO
```

Use a [fine-grained personal access token](https://docs.github.com/en/graphql/guides/forming-calls-with-graphql) scoped to the intended repository with read access to Issues and repository metadata. Verify the repository name and ID, then type `READ`. A second read-only [GraphQL query](https://docs.github.com/en/graphql/reference/repos) asks for up to 20 recently updated open issues in that exact repository. It requests identifiers, titles, issue numbers and update times. It excludes issue bodies, comments and repository contents.

## Save a private snapshot

**This replaces the entire manual Calendar snapshot in From Hex**, including any previous ICS import. Synchronized entries stay separate. Hex's read API omits the original event identifiers and end times needed to merge earlier snapshots reliably. Keep the original calendar or export if you will need it again.

Choose one or more sources in the same run. Replace the example account with your own operator or administrator account. Check that the selected port belongs to your trusted Ratchet server.

```sh
./ratchet personal --calendar --days 7 --drive FOLDER_ID --github OWNER/REPO \
  --save --tenant default --username alice --port 7341
```

1. At each source preview choose row numbers separated by spaces, type `ALL` for all displayed rows or press Enter to skip. The reader never fetches later pages. For each selected Drive file or GitHub issue, supply a future start with a UTC offset such as `2027-01-21T10:00+05:00`. These become 15-minute calendar reminders. The combined selection must contain 1–100 distinct entries.
2. Check the destination tenant, username and local address before entering your Ratchet password. The client signs into a dedicated session at `127.0.0.1` and checks the account and agenda revision.
3. Review the complete proposed snapshot. The final review shows the selected and displayed counts for each included source and flags any later pages the provider reported. Hex removes any events in the previous manual snapshot that you leave out of the new one. If it replaces four events with one, the confirmation is `REPLACE 4 WITH 1`. Any other input cancels. The reader rechecks each selected source and the destination. A change to a preview or revision cancels the write.
4. Open **From Hex → Hex’s plan**. The client verifies the returned count and changed revision. A lost response can follow a committed write, so it never retries a replacement automatically. Check the saved calendar before repeating an interrupted command.

Only the selected titles, timestamps and derived 32-character identifiers enter Hex through its [private calendar](AGENDA.md#import-a-calendar). Stable identifiers let Ratchet retain done or dismissed status when you repeat an import. No permission is granted to shared chat, MCP or a model. No Google or GitHub data is modified. Provider access tokens and the local session cookie stay in process memory and go only to their respective services. The client attempts to log out when it exits. Use the provider's account settings to revoke access, and **Calendar** in From Hex to erase the local snapshot.

## Keep one source in sync

Use a trusted POSIX host running the matching Ratchet server with agenda support. Verify which service owns the port before providing a password. The worker signs in over HTTP on `127.0.0.1` as an operator or admin and contacts the provider over HTTPS. It runs outside Compose. Start one worker per source, up to six sources per Ratchet account including stopped sources.

### Guided setup

1. Gather the [read-only provider credentials](#provision-credentials) and the calendar ID, Drive folder ID or GitHub owner/repository. The setup command does not obtain OAuth credentials for you.
2. In a private terminal, run `./ratchet personal sync setup`. Choose a local name such as `work` and an interval in minutes (default 15, minimum 5). A calendar uses a rolling 14-day window.
3. Review the destination. Typing `SAVE` prepares three **plaintext** files in a new private folder, with hidden prompts for the Ratchet password and provider credentials. Use only a trusted local home directory outside shared folders, backups and cloud sync. Setup does not contact the provider or start polling.
4. For the name `work`, set `store="$HOME/.ratchet-sync-work"` and continue to [authorization](#authorize-and-check-the-first-import).

### Prepare a private directory manually

Choose a fresh location outside the checkout and cloud storage. Use an absolute path without symlinks. The worker must own the directory (0700) and each single-link regular file (0600).

```sh
umask 077
store="$HOME/.ratchet-sync-work"
mkdir -m 700 "$store"
```

Create `config.json` there. Replace the sample source and destination with yours.

```json
{
  "service": "calendar",
  "identifier": "work@example.org",
  "days": 14,
  "interval": 900,
  "tenant": "default",
  "username": "alice",
  "port": 7341
}
```

`interval` is optional (300–86400 seconds, default 900). Only calendars accept `days` (1–90, default 14).

| Service | Required identifier | What appears in Hex |
| --- | --- | --- |
| `calendar` | Explicit ID of an owned Google Calendar, excluding the `primary` alias | Ongoing and upcoming event titles, starts and ends in the rolling window, including recurring instances |
| `drive` | Explicit Google Drive folder ID, excluding `root` | Direct file names and modification times, excluding trash, subfolders and shortcuts |
| `github` | `OWNER/REPO` on GitHub.com | Open issue numbers, titles and update times |

Drive and GitHub entries use the last change time. The worker never downloads file contents, issue bodies or comments.

### Provision credentials

Use a secret manager or private editor with history and backups disabled to write two **plaintext** JSON objects directly into the directory. Use exactly the keys below with string values. Protect the disk, host account and backups. Never put secrets in command arguments, environment variables, unit files, chat or `config.json`.

- `ratchet.json` contains only `password` for the configured local account.
- For Google, `provider.json` contains `client_id`, `client_secret` and `refresh_token`. Enable the corresponding API and use your approved OAuth client’s [authorization code flow with offline access](https://developers.google.com/identity/protocols/oauth2/web-server#offline) to obtain the grant separately. Ratchet refreshes access and checks the [Google account ID](https://developers.google.com/identity/openid-connect/openid-connect). Use separate grants with exactly the scopes below. Missing or extra scopes in the refresh response block import. These permissions can cover more than the chosen source.
  - [Calendar](https://developers.google.com/workspace/calendar/api/auth) requires `openid`, `https://www.googleapis.com/auth/calendar.calendarlist.readonly` and `https://www.googleapis.com/auth/calendar.events.owned.readonly`.
  - [Drive](https://developers.google.com/workspace/drive/api/guides/api-specific-auth) requires `openid` and `https://www.googleapis.com/auth/drive.metadata.readonly`.
- For GitHub, `provider.json` contains only `token`. Create an expiring [fine-grained token](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens) for the selected repository with read-only **Issues** and **Metadata**. The worker checks the viewer and repository IDs. You control the token’s permissions and rotation.

### Authorize and check the first import

1. Run `./ratchet personal sync enable "$store"` in a private terminal. Type `READ` to allow account checks. Check the Ratchet destination, provider account and source ID before typing `ENABLE`. This replaces any previous consent for that account and source. It imports nothing and starts no worker.
2. Run `./ratchet personal sync once "$store"` to import **all** eligible entries for this source. Check the count with `./ratchet personal sync status "$store"` and review Hex’s plan. Status contacts only the local server.
3. Run `./ratchet personal sync run "$store"` in the foreground or use the supervisor below. Keep the directory, including generated `grant.json` and `state.json`, for restarts. Only one worker can hold its lock.

After a successful scan, expect `local` and `server` to be `enabled`, `matches` to be true and `result` to be `ok`. Check `stored` for the number of retained items, including dismissed or expired entries. Check `checked` for the last accepted scan (Unix milliseconds) and `next` for the scheduled poll (Unix seconds). Use the process supervisor to check whether the worker is running.

Each poll checks consent, reads the source twice and submits matching results against the current source version. An accepted complete scan updates changed entries and removes missing ones, including closed issues and events outside the window. An empty scan clears that source. Done and dismissed states survive updates while the item remains in scope.

Incomplete, inconsistent or oversized scans (over 100 items) fail as a whole. Titles must fit within 180 characters including any added prefix. A scan older than five minutes is discarded. Two matching reads can still reflect a provider's stale view. The next poll reconciles later changes. After an interrupted write, check status because the server may have committed it. If the reply to `enable` was lost, local polling stays off. Verify both accounts and repeat interactive approval before managing the grant.

Ratchet stores titles, timestamps, service labels, hashed identifiers and sync state in private PostgreSQL rows. Protect database access and backups. Sync grants no access to shared chats or models and makes no provider edits.

### Review or stop a source in Hex

Open **From Hex → Account sync**. Match the eight-character label to the `hint` in the terminal status. Review the stored item count and the last accepted scan. **Sync allowed** describes consent. Check the timestamp before relying on freshness, since the host can be offline.

**Stop** blocks new uploads and keeps existing items. **Delete** removes this source and its mirrored items from the private agenda. Both actions require confirmation. An in-flight provider read may finish, but its result cannot update a revoked source. Stopping in the UI does not delete local files or revoke access at the provider. See [cleanup](#stop-or-remove-a-source).

### Restart automatically on macOS

After enabling a source and checking the first scan, stop its foreground worker. Generate a [user LaunchAgent](https://developer.apple.com/library/archive/documentation/MacOSX/Conceptual/BPSystemStartup/Chapters/CreatingLaunchdJobs.html) and inspect the paths. Use a separate label and filename for each source. The generated job runs only the polling command. It never grants access.

```sh
job="$(mktemp)"
./ratchet personal sync launchd "$store" > "$job"
plutil -lint "$job"
plutil -p "$job"
```

If the definition matches your trusted checkout, Python interpreter and private directory, install it for your macOS login.

```sh
label="$(plutil -extract Label raw "$job")"
agent="$HOME/Library/LaunchAgents/$label.plist"
mkdir -p "$HOME/Library/LaunchAgents"
test ! -e "$agent" && install -m 600 "$job" "$agent" && launchctl bootstrap "gui/$(id -u)" "$agent"
launchctl print "gui/$(id -u)/$label"
```

Use `launchctl bootout "gui/$(id -u)" "$agent"` and remove that specific plist to uninstall the job. Stop the grant separately. Regenerate the definition if you move the checkout or change the Python interpreter. A Mac that is asleep cannot poll.

### Restart automatically on Linux

For a checkout at `~/ratchet`, save this [systemd user service](https://www.freedesktop.org/software/systemd/man/latest/systemd.service.html) as `~/.config/systemd/user/ratchet-work.service`. Adjust the executable and directory paths. Stop any foreground worker first.

```ini
[Service]
ExecStart=%h/ratchet/ratchet personal sync run %h/.ratchet-sync-work
UMask=0077
Restart=on-failure
RestartSec=60

[Install]
WantedBy=default.target
```

```sh
systemctl --user daemon-reload
systemctl --user enable --now ratchet-work.service
systemctl --user status ratchet-work.service
```

The unit starts with the user manager. For operation across logouts and from boot, review [user lingering](https://www.freedesktop.org/software/systemd/man/latest/loginctl.html) with the host administrator. Transient errors trigger increasing delays with jitter. Restarts and `once` respect pending retries. If sync suspends after an authorization failure, check credentials and consent, repeat `enable` interactively and start the worker again.

### Stop or remove a source

- For the example unit, run `systemctl --user disable --now ratchet-work.service`. Stopping the process alone leaves consent in place.
- Run `./ratchet personal sync stop "$store"` to disable sync and retain entries. Check `status` for confirmation. If the server was offline, repeat the command once it returns.
- Run `./ratchet personal sync remove "$store"` to delete this source’s entries, consent and generated grant and retry state. Keep the original directory until removal succeeds. Your three input files remain. Remove the old grant before reconfiguring this directory, even to change the polling interval or calendar window.
- Revoke access separately at [Google](https://support.google.com/accounts/answer/13533235?hl=en) or [GitHub](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens#deleting-a-personal-access-token). Remove the private files when no longer needed. Revoking a provider grant alone leaves existing Hex entries in place.

### Mail runs separately

[Connect a mailbox](MAIL.md) through **Mail** and opt into **Check mail** in **From Hex → Set up**. The separate mail worker checks up to five recent unread headers per linked mailbox every 30 minutes. Use **Mail → Disconnect** and revoke the app password separately. Personal sync commands leave mail settings unchanged.

## Offline tests

```sh
python3 -B -m unittest discover -s tests -p 'test_personal*.py'
```

These offline tests use synthetic HTTP responses and temporary private directories to exercise all three providers, account changes, deletion, restart, interrupted writes, backoff and file permissions. They do not verify live provider access or supervisor startup. Run [the database fixture](../tests/agenda_sync.sql) only on a disposable PostgreSQL instance after applying [the schema](../deploy/postgres/init.sql).
