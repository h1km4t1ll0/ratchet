# Review personal sources in Hex

This local Python 3.10+ command previews Google Calendar events, Google Drive file names or GitHub issue titles in a private terminal. Run it from the repository root. No scheduler, extra package, account pairing or model is required for a preview.

## Start with one source

Choose only the sources you want to inspect. Supply a separate, short-lived, read-only access token at each hidden prompt. Keep secrets out of command arguments, configuration files and chat. Folder IDs and repository names appear in your shell history if you type them on the command line.

### Google Calendar

```sh
./ratchet personal --calendar --days 14
```

Use a Google OAuth access token with these two scopes.

- `https://www.googleapis.com/auth/calendar.calendarlist.readonly` for the [calendar list](https://developers.google.com/workspace/calendar/api/v3/reference/calendarList/list).
- `https://www.googleapis.com/auth/calendar.events.owned.readonly` for [events on calendars you own](https://developers.google.com/workspace/calendar/api/v3/reference/events/list).

Use your approved OAuth client. For manual testing, Google's [OAuth 2.0 Playground](https://developers.google.com/oauthplayground/) can authorize the listed scopes and exchange the authorization code. Use the access token only. The local reader never requests a refresh token.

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

**This replaces the entire Calendar snapshot in From Hex**, including any previous ICS import. Hex's read API omits the original event identifiers and end times needed to merge earlier snapshots reliably. Keep the original calendar or export if you will need it again.

Choose one or more sources in the same run. Replace the example account with your own operator or administrator account. Check that the selected port belongs to your trusted Ratchet server.

```sh
./ratchet personal --calendar --days 7 --drive FOLDER_ID --github OWNER/REPO \
  --save --tenant default --username alice --port 7341
```

1. At each source preview choose row numbers separated by spaces, type `ALL` for all displayed rows or press Enter to skip. The reader never fetches later pages. For each selected Drive file or GitHub issue, supply a future start with a UTC offset such as `2027-01-21T10:00+05:00`. These become 15-minute calendar reminders. The combined selection must contain 1–100 distinct entries.
2. Check the destination tenant, username and local address before entering your Ratchet password. The client signs into a dedicated session at `127.0.0.1` and checks the account and agenda revision.
3. Review the complete proposed snapshot. The final review shows the selected and displayed counts for each included source and flags any later pages the provider reported. Hex removes any events in the previous snapshot that you leave out of the new one. If it replaces four events with one, the confirmation is `REPLACE 4 WITH 1`. Any other input cancels. The reader rechecks each selected source and the destination. A change to a preview or revision cancels the write.
4. Open **From Hex → Hex’s plan**. The client verifies the returned count and changed revision. A lost response can follow a committed write, so it never retries a replacement automatically. Check the saved calendar before repeating an interrupted command.

Only the selected titles, timestamps and derived 32-character identifiers enter Hex through its [private calendar](AGENDA.md#import-a-calendar). Stable identifiers let Ratchet retain done or dismissed status when you repeat an import. No permission is granted to shared chat, MCP or a model. No Google or GitHub data is modified. Provider access tokens and the local session cookie stay in process memory and go only to their respective services. The client attempts to log out when it exits. Use the provider's account settings to revoke access, and **Calendar** in From Hex to erase the local snapshot.

## Offline tests

```sh
python3 -B -m unittest discover -s tests -p 'test_personal*.py'
```

These tests replace HTTP connections and verify selection, account checks, source changes, time conversion, request fields and lost acknowledgments without live credentials.
