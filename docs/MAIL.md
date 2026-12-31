# Check unread mail in Hex

**Mail** shows up to five recent unread messages in your personal Hex chat. You see the subject, sender and date. The inbox updates when you connect or choose **Check mail**. For optional background checks, enable **Check mail** in [Hex’s plan](AGENDA.md).

## Connect a mailbox

1. On the Compose host, start Ratchet with `./ratchet up` and enable the optional reader with `./ratchet mail`. The reader is off by default. It requires outbound TLS on port 993.
2. Create a separate **app password** for Ratchet using the provider instructions below. Keep your regular account password private. Never paste either password into a chat, a command line or an issue.
3. Sign in as an admin or operator. Open your personal Hex chat and choose **Mail**. Select the provider and enter the full email address and the app password in the connection form.
4. Choose **Link account** and check the returned headers. Select **Check mail** for a new snapshot. You can connect one mailbox per provider for each Ratchet account.

Use a local connection to Ratchet or a trusted HTTPS deployment. An app password can grant broader mailbox access than the reader uses. Ratchet relies on its own code to enforce read-only behavior.

## Provider setup

| Service | Create the password | Accepted address domains | IMAP endpoint |
| --- | --- | --- | --- |
| Gmail | Enable 2-Step Verification and [create an app password](https://support.google.com/accounts/answer/185833?hl=en). Some account policies disable this option. | `gmail.com`, `googlemail.com` | [`imap.gmail.com`](https://developers.google.com/workspace/gmail/imap/imap-smtp) |
| iCloud Mail | Enable two-factor authentication. In Apple Account security, [generate an app-specific password](https://support.apple.com/en-us/102654). Use your primary iCloud Mail address. | `icloud.com`, `me.com`, `mac.com` | [`imap.mail.me.com`](https://support.apple.com/en-us/102525) |
| Yandex Mail | [Enable IMAP and app passwords](https://yandex.com/support/yandex-360/customers/mail/en/mail-clients/others) in email client settings. Create a [Mail password in Yandex ID](https://yandex.com/support/id/en/authorization/app-passwords). Activation can take a few hours. | `yandex.ru`, `yandex.com`, `ya.ru`, `yandex.by`, `yandex.kz`, `yandex.ua`, `yandex.uz` | [`imap.yandex.com`](https://yandex.com/support/yandex-360/customers/mail/en/mail-clients/others) |

The bridge signs in to Gmail with the full address. For iCloud and Yandex it uses the part before `@`. Accounts requiring a different IMAP username, custom domains, OAuth-only accounts and custom servers are unsupported.

## What the reader can see

- The bridge opens **INBOX** in read-only mode with IMAP `EXAMINE`. It searches for unread, undeleted messages and checks the five highest matching UIDs, in descending order. Sorting uses mailbox arrival order. A sender can supply an inaccurate date or display name.
- It requests only the **Subject**, **From** and **Date** headers using `BODY.PEEK`. It skips malformed or truncated header blocks and messages already read or deleted when fetched. A preview can therefore contain fewer than five entries.
- It never opens links, downloads message bodies or attachments, changes flags, moves messages or sends mail. Treat the displayed header text as untrusted.
- Manual previews are transient. With background checks enabled, Ratchet checks each linked mailbox every 30 minutes and keeps up to 60 matching tasks with the provider, sender, subject and opaque ID in private PostgreSQL rows. Disconnecting a mailbox removes its tasks. Headers stay out of shared chats and model prompts. The opaque message ID uses the account, mailbox, UID validity and UID.
- PostgreSQL stores the address and app password together, encrypted with `RATCHET_KEY` through pgcrypto. It also stores the provider and last successful check time. Protect the host, key and backups. The running engine can decrypt the credentials to perform a refresh.

## Disconnect and revoke access

1. In **Mail**, select the provider and choose **Disconnect** to delete its saved connection from your account.
2. Revoke the dedicated app password at [Google](https://support.google.com/accounts/answer/185833?hl=en), [Apple](https://support.apple.com/en-us/102654) or [Yandex](https://yandex.com/support/id/en/authorization/app-passwords). Revoke it immediately if you suspect exposure.
3. To stop the reader for **all** accounts on the host, run `./ratchet mail off`. This stops the service. Saved connections and provider app passwords remain until you remove them.

## Operator checks

The direct Compose commands are `docker compose --profile mail up -d --wait mail` and `docker compose --profile mail stop mail`. The engine contacts the reader over the private Compose network. Keep the internal HTTP endpoint on port 8094 private. It accepts credentials and has no independent user authentication.

If **Mail** is unavailable, check `docker compose --profile mail ps mail`. A healthy container confirms that the reader is listening. The provider checks credentials at connection and on each manual or scheduled refresh. For a failed connection, verify the address, app password and IMAP settings before trying again.

Run `python3 -IB tests/test_mail_bridge.py` for offline protocol and privacy tests with synthetic mail. The tests use a local HTTP server and a simulated IMAP connection.
