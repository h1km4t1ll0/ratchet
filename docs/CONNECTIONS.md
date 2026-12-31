# Review personal sources in Hex

Run `./ratchet personal` from the repository root with Python 3.10+. Choose how data enters **From Hex → Hex’s plan**.

- [Connect in your browser](#keep-one-source-in-sync) with `./ratchet personal sync connect`. Choose one source and approve an optional host worker. Each source has separate consent and storage. Sync leaves manual imports, mail and other sources alone.
- [Preview once](#start-with-one-source) in a private terminal. No Ratchet login, scheduler, extra package or model is required. Saving a selection [replaces the manual calendar snapshot](#save-a-private-snapshot).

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

### Connect in your browser

Open **From Hex → Account sync**. If you have connections already, choose **Add**. Choose a provider and copy the command into a private terminal on the host. The **Check** button reads your existing Ratchet connections. It cannot grant access, contact your provider or start a worker.

Use a private terminal and the default browser on **the same trusted desktop**. Ratchet uses `/usr/bin/open` on macOS or `/usr/bin/xdg-open` on other POSIX desktops. For a headless host, private GitHub repository or an existing token, use [manual setup](#manual-setup).

Choose one command. The first asks which provider to use.

```sh
./ratchet personal sync connect
./ratchet personal sync connect calendar
./ratchet personal sync connect drive
./ratchet personal sync connect github
```

Have the client ID and secret for an approved OAuth app ready. There is no shared Ratchet client. Keep these values, tokens and callback URLs out of chat, command arguments, screenshots and logs.

#### Google Calendar or Drive

[Enable the Calendar or Drive API](https://developers.google.com/workspace/guides/enable-apis), [configure the audience and consent screen](https://developers.google.com/workspace/guides/configure-oauth-consent) and [create a Desktop app client](https://developers.google.com/workspace/guides/create-credentials). Your organization may restrict access and public apps may require verification. For an external app in Testing, add the account as a test user. These [refresh tokens expire after seven days](https://developers.google.com/identity/protocols/oauth2#expiration).

Use a separate grant per service. Browser sign-in requests offline access and [`openid email`](https://developers.google.com/identity/openid-connect/reference) for account information. This permits reading your email address and grants no mailbox access. Ratchet identifies your account by Google's stable ID.

- [Calendar](https://developers.google.com/workspace/calendar/api/auth) adds `calendar.calendarlist.readonly` and `calendar.events.owned.readonly`. These cover your calendar list and events on calendars you own.
- [Drive](https://developers.google.com/workspace/drive/api/guides/api-specific-auth) adds `drive.metadata.readonly`. This restricted permission covers file metadata beyond the chosen folder.

#### GitHub OAuth App

[Create a dedicated OAuth App](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/creating-an-oauth-app) with authorization callback URL `http://127.0.0.1/`. [GitHub accepts a temporary loopback port](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps#loopback-redirect-urls). Ratchet accepts only an [empty scope grant](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/scopes-for-oauth-apps) for public data. Do not grant `repo` or `public_repo`. Use a fresh app if an earlier grant included permissions. The worker keeps the OAuth access token and rechecks the owner and public visibility. If your app issues [expiring tokens](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps), [restore access](#restore-access) when the token expires. Ratchet does not store the GitHub client secret or renew this token.

#### Sign in and review

1. Enter the Ratchet workspace, username, port, polling interval (5–1440 minutes, default 15) and a fresh local name such as `work`. Review the destination and permissions. Type `CONNECT`, then enter the OAuth client ID and secret at the hidden terminal prompts.
2. Sign in with the intended provider account and review the app and permissions. Ratchet uses [desktop OAuth](https://developers.google.com/identity/protocols/oauth2/native-app) with PKCE and a one-time state value. The callback and source picker listen briefly on `127.0.0.1`. Each step allows three minutes. If a page expires, close it and run `connect` again.
3. Ratchet reads account and source metadata. Choose one visible calendar where Google reports the owner role, a Drive folder you can list, or a public GitHub repository you personally own with Issues enabled. Only eligible choices from the first page of up to 100 results appear. Select **Review in terminal** or **Cancel**. Use [manual setup](#manual-setup) if your source is missing.
4. Check the provider account ID, source, destination and interval in the terminal. To save, confirm the storage method below and enter your local Ratchet password at the hidden prompt. Ratchet checks the login and selection before saving. Keep the original directory and configuration in place. Browser connections bind the credentials to your OS account, directory, source and destination.
5. The terminal immediately offers a separate review. Type `READ` to recheck both accounts and the source. Review the IDs and type `ENABLE` to grant ongoing access. You can cancel here and enable later. **Saving and enabling import nothing and start no worker.** For the name `work`, set `store="$HOME/.ratchet-sync-work"` and [check the first import](#authorize-and-check-the-first-import).

#### Where credentials go

The provider credentials and local Ratchet password allow continued access. Use a private, owner-controlled home directory outside shared folders, backups and cloud sync. The directory (0700) contains local settings and source identifiers even on macOS.

- On macOS, `SAVE KEYCHAIN` stores credentials in the user's default Keychain. Access follows the Keychain permissions for the Python interpreter. Other code running under that interpreter and OS account may have access. If Keychain access fails, the browser flow stops.
- On other POSIX desktops, `SAVE FILES` explicitly permits **plaintext** storage in `secrets.json` (0600). Anyone with access to your OS account can read it.

Cancelling before confirming storage leaves no local connection. Provider authorization can survive a cancellation, timeout or failure. [Revoke it separately](#stop-or-remove-a-source). Cancelling after saving leaves local credentials until you use `forget`. If a Keychain write is interrupted, use `forget` on the saved directory before trying again.

Once you approve a connection, return to **Account sync** and choose **Check**. Match the eight-character identifier to the one in the terminal. Use the pencil to name the connection, for example `Studio calendar`. Clear the name to restore the provider label. This name is private to your Ratchet account and leaves your local directory, provider settings and permissions unchanged.

### Manual setup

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
- For Google, `provider.json` contains `client_id`, `client_secret` and `refresh_token`. Enable the corresponding API and use your approved OAuth client’s [authorization code flow with offline access](https://developers.google.com/identity/protocols/oauth2/web-server#offline) to obtain the grant separately. Ratchet refreshes access and checks the [Google account ID](https://developers.google.com/identity/openid-connect/openid-connect). For this manual method, use separate grants with exactly the scopes below. Missing or extra scopes in the refresh response block import. These permissions can cover more than the chosen source.
  - [Calendar](https://developers.google.com/workspace/calendar/api/auth) requires `openid`, `https://www.googleapis.com/auth/calendar.calendarlist.readonly` and `https://www.googleapis.com/auth/calendar.events.owned.readonly`.
  - [Drive](https://developers.google.com/workspace/drive/api/guides/api-specific-auth) requires `openid` and `https://www.googleapis.com/auth/drive.metadata.readonly`.
- For GitHub, `provider.json` contains only `token`. Create an expiring [fine-grained token](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens) for the selected repository with read-only **Issues** and **Metadata**. The worker checks the viewer and repository IDs. You control the token’s permissions and rotation.

### Authorize and check the first import

1. If you already typed `ENABLE` during `connect`, go to step 2. Otherwise run `./ratchet personal sync enable "$store"` in a private terminal. Type `READ` to allow account checks. Check the Ratchet destination, provider account and source ID before typing `ENABLE`. This replaces any previous consent for that account and source. It imports nothing and starts no worker.
2. Run `./ratchet personal sync once "$store"` to import **all** eligible entries for this source. Check the count with `./ratchet personal sync status "$store"` and review Hex’s plan. Status contacts only the local server.
3. Run `./ratchet personal sync run "$store"` in the foreground, or set up automatic startup on [macOS](#restart-automatically-on-macos) or [Linux](#restart-automatically-on-linux). Keep the directory, including generated `grant.json` and `state.json`, for restarts. Only one worker can hold its lock.

The worker rechecks consent before provider requests, including each new page. Each poll reads the source twice and submits matching results against the current source version. An accepted complete scan updates changed entries and removes missing ones, including closed issues and events outside the window. An empty scan clears that source. Done and dismissed states survive updates while the item remains in scope.

Incomplete, inconsistent or oversized scans (over 100 items) fail as a whole. Titles must fit within 180 characters including any added prefix. A scan older than five minutes is discarded. Two matching reads can still reflect a provider's stale view. The next poll reconciles later changes. After an interrupted write, check status because the server may have committed it. If the reply to `enable` was lost, local polling stays off. Verify both accounts and repeat interactive approval before managing the grant.

Ratchet stores titles, timestamps, service labels, hashed identifiers and sync state in private PostgreSQL rows. Protect database access and backups. Sync grants no access to shared chats or models and makes no provider edits.

### Review or stop a source in Hex

Open **From Hex → Account sync** and choose **Refresh**. Match the eight-character identifier to the `hint` from `./ratchet personal sync status "$store"`. **Sync allowed** records your consent. Check the foreground process or its supervisor to confirm that a worker is running.

To find the commands for a source, choose **Check status** on its card. Copy the command to a private terminal on the computer that runs sync. For example, `./ratchet personal sync locate a1b2c3d4` searches private `~/.ratchet-sync-*` directories for that eight-character identifier. The search runs offline, grants no access and installs nothing.

If one private directory matches, `locate` prints the `sync status` command for it. On macOS it also prints two labeled [startup commands](#restart-automatically-on-macos) for the same directory. `background preview` requires a successful scan and shows the proposed job. `background status` checks the current login job. Review the directory before running a suggested command. Short identifiers can collide. If there are multiple matches or none, use the original setup path.

The card shows the last reported outcome and the next expected check. The terminal flags a late report as soon as the expected time passes. Hex gives the worker five more minutes before showing **Sync report overdue**. Choose **Refresh** to get the latest report.

After a successful scan, expect `local` and `server` to be `enabled`, `matches` to be true and `result` to be `ok`. The `stored` count includes dismissed and expired entries. Use `checked` to see when Ratchet last accepted a complete scan, even if no items changed. Failed attempts leave this time and the stored items intact.

Ratchet accepts reports only for the current owner, grant and source version. The optional `health` report contains only `status`, `seen` and `next`. It excludes provider errors, URLs and credentials. Ratchet records the report time in `seen` and estimates the next attempt in `health.next`. Both times and `checked` use the server clock in Unix **milliseconds**. The terminal's top-level `next` uses the host clock in Unix **seconds** and is null when local sync is off.

| Report | What to do |
| --- | --- |
| Missing or null | Check the host if the terminal says `unknown`. Each approval starts without a report. Older workers and servers can still sync and update `checked` without reporting health. |
| `ok` | The server accepted a complete scan. A single `once` also reports success and then exits. Start `run` for continuing updates. |
| `retry` | The worker could not complete a scan. Leave `run` active to retry after the delay. |
| `blocked` | No attempt is scheduled (`health.next` is zero). The grant remains visible in Hex, but the server reports `off` to workers and refuses scans until you [restore access](#restore-access). |

The terminal shows `worker` as `recent` until the expected attempt. If that time passes without a new report, it shows `overdue`. Check the host, supervisor, network and local server. A stopped worker or unreachable server cannot refresh the report. If status is `unconfirmed`, verify the local server and your Ratchet login, then retry the check. If it says `mismatch`, a different grant is active. Verify the directory and account before changing anything.

After a temporary failure, the worker saves the next attempt locally even if it cannot report to Ratchet. The delay starts at the configured interval and doubles up to six hours. Longer intervals stay at their configured value. Each retry adds up to five minutes of random delay. Restarting `run` preserves the schedule. Even `once` respects a pending retry. Success restores the normal interval.

**Stop** blocks uploads, clears the report and keeps existing items. **Delete** removes this source and its mirrored items from the private agenda. Both actions require confirmation. If the connection changed, refresh and review it again before confirming. An in-flight provider read may finish, but its result cannot update a revoked source. Stopping in Hex leaves local files and provider access in place. See [cleanup](#stop-or-remove-a-source).

### Restore access

If provider access expires or the worker reports `suspended`, check the account and source before approving any further reads. A suspended worker stays off across restarts. Stop the foreground process and [turn off automatic startup](#stop-or-remove-a-source) before reconnecting. If `status` still shows `local` as `enabled`, run `./ratchet personal sync stop "$store"` first.

- **Browser sign-in** — Run `./ratchet personal sync reconnect "$store"` in a private terminal on the original desktop. Review the destination, type `RECONNECT` and use the same provider account and permissions. Ratchet checks the account ID before fetching metadata for just the original source. Verify that source before typing `SAVE KEYCHAIN` or `SAVE FILES` for the [original storage method](#where-credentials-go). Enter your Ratchet password at the hidden prompt. This replaces saved credentials only. It leaves local sync off. Cancelling before saving leaves local credentials unchanged, though the provider may retain the new authorization.
- **Manual setup** — Update the [private credential files](#provision-credentials) for the same accounts and source. Keep the existing configuration and file permissions. The browser reconnect command cannot update a manual connection.

If the server reports a different consent or the original source disappeared, recovery stops without replacing credentials. Review the current source in Hex. Use a separate directory and a new connection to switch accounts or sources.

To resume, run `./ratchet personal sync enable "$store"` separately. Type `READ`, check both accounts and the source, then type `ENABLE` only if you still want ongoing access. [Check the first import](#authorize-and-check-the-first-import) with `once` before restarting `run` or your supervisor. Neither credential replacement nor a supervisor can grant approval.

### Restart automatically on macOS

Use your regular macOS login and a private terminal on the host. A [user LaunchAgent](https://developer.apple.com/library/archive/documentation/MacOSX/Conceptual/BPSystemStartup/Chapters/CreatingLaunchdJobs.html) can keep one source in sync after you close Terminal and start it again when you log in. The Mac must be awake and the local Ratchet server must be reachable for scans to succeed.

1. [Approve the source and verify the first import](#authorize-and-check-the-first-import). The latest scan from `once` or `run` must have succeeded under the current `ENABLE` approval. Stop the foreground worker and unload any older manual job for this directory.
2. Run `./ratchet personal sync background preview "$store"`. Verify the paths to your trusted checkout, Python executable and private directory. Preview writes nothing.
3. Run `./ratchet personal sync background install "$store"`. Review the plan again. Type `INSTALL` to start the worker now and at login. Only after confirmation does Ratchet verify the active grant with the local server and recheck provider access, account identity and source metadata.

Check startup and sync separately.

```sh
./ratchet personal sync background status "$store"
./ratchet personal sync status "$store"
```

The first command checks the macOS job. The second checks the [last accepted scan and worker reports](#review-or-stop-a-source-in-hex). The job can be waiting for its next poll or retry.

- `running` means macOS reported a running process and a PID. `loaded` means the job is registered but a running process could not be confirmed. When available, `lastExitCode` describes the previous process. If the job stays idle, check login permissions and the original paths.
- `absent` means no managed job was found. For `interrupted`, `stale` or `unloaded`, remove startup as shown below, check your grant, then install again if desired. An unrecognized job or supervisor response stops the operation.

**To turn off automatic startup**, run `./ratchet personal sync background stop "$store"` and type `STOP`. The equivalent command is `./ratchet personal sync background remove "$store"`. Both unload the job and remove its startup file, including after an interrupted installation. They leave the sync grant, credentials, mirrored items and local poll schedule intact. Use [source controls](#stop-or-remove-a-source) to withdraw permission or delete data.

The worker uses the original paths and approval. Turn off startup before moving the checkout, changing the Python path or renewing access. If the checkout disappears, paths change or the grant expires, stop the old job, restore the trusted setup and install again. A stale job cannot approve or adopt a new grant. After [restoring access](#restore-access), verify another `once` before reinstalling. Never overwrite a conflicting job.

#### Manual LaunchAgent export

The legacy `./ratchet personal sync launchd "$store"` command prints a plist for manual review and installation. This job calls `sync run` with the directory's current grant. Use only one startup method per source. Before switching to managed startup, unload the manual job under your own login and remove only its verified plist from `~/Library/LaunchAgents`.

### Restart automatically on Linux

After [verifying the first import](#authorize-and-check-the-first-import), stop the foreground worker. Use a [systemd user service](https://www.freedesktop.org/software/systemd/man/latest/systemd.service.html) under the account that owns the private directory. Save the example as `~/.config/systemd/user/ratchet-work.service`. Use a separate filename for each source and adjust both paths. This example assumes a checkout at `~/ratchet` and a connection named `work`.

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

Configure this unit manually on Linux. Once enabled, it starts with your user manager and uses the directory’s current grant. Disable the unit before changing that grant. Keep credentials out of the unit file.

### Stop or remove a source

- Turn off automatic startup first. For a [managed macOS job](#restart-automatically-on-macos), run `./ratchet personal sync background stop "$store"`. For the example Linux unit, run `systemctl --user disable --now ratchet-work.service`. Stopping the worker alone leaves consent in place.
- Run `./ratchet personal sync stop "$store"` to disable sync and retain entries. Check `status` for confirmation. If the server was offline, repeat the command once it returns.
- Run `./ratchet personal sync remove "$store"` to delete this source’s entries, consent and generated grant and retry state. Keep the original directory until removal succeeds. Credentials and configuration remain.
- For a browser connection, stop the worker and any supervisor. After `remove`, or if you saved without granting sync, run `./ratchet personal sync forget "$store"`. Review the source and type `FORGET` to delete its local Keychain item or `secrets.json` and connection reference. This step works offline when there is no local grant. The directory and settings remain. To change the destination, source or interval, connect again under a fresh name.
- If the server stays unreachable and you must erase local credentials, stop the worker and run `stop` to disable the local grant. Run `forget` and confirm `FORGET LOCAL` only if you accept losing the local record. **Server consent and mirrored data can remain.** Delete the source in **From Hex → Account sync** when the server returns.
- For manual setup, remove the old grant before changing the configuration. Delete the private credential files yourself when finished. `forget` applies only to browser connections.
- Revoke access separately at [Google](https://support.google.com/accounts/answer/13533235?hl=en) or [GitHub OAuth Apps](https://docs.github.com/en/apps/oauth-apps/using-oauth-apps/reviewing-your-authorized-oauth-apps). For a [GitHub personal token](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens#deleting-a-personal-access-token), delete the token separately. Revoking a provider grant alone leaves existing Hex entries in place.

### Mail runs separately

[Connect a mailbox](MAIL.md) through **Mail** and opt into **Check mail** in **From Hex → Set up**. The separate mail worker checks up to five recent unread headers per linked mailbox every 30 minutes. Use **Mail → Disconnect** and revoke the app password separately. Personal sync commands leave mail settings unchanged.

## Offline tests

```sh
python3 -B -m unittest discover -s tests -p 'test_personal*.py'
```

These offline tests use synthetic HTTP responses and temporary private directories to exercise browser consent, source selection, account changes, deletion, health reports, mixed worker and server versions, recovery, restarts, interrupted writes, backoff and file permissions. They do not verify live provider access, native Keychain behavior or supervisor startup. Run [the database fixture](../tests/agenda_sync.sql) only on a disposable PostgreSQL instance after applying [the schema](../deploy/postgres/init.sql).
