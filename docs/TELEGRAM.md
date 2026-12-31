# Personal Telegram alerts

Run the optional bridge in a terminal to receive new **From Hex** results in one private Telegram chat. Tap **Useful** or **Not for me** to rate a result in Ratchet. You can also [enable replies](#reply-to-a-result) for one session. The bridge runs only while that terminal process is active. It uses Python 3.10+ and the standard library. It needs no administrator privileges, inbound port, webhook, Docker access or model.

## Connect for one session

1. Turn on Radar in your own Ratchet account. Verify that your local Ratchet installation is listening on `127.0.0.1:7341`. Operators and administrators can access their personal inbox. An operator account is sufficient.
2. Create a dedicated bot with [BotFather](https://core.telegram.org/bots/features#botfather). Keep its token private. Use a bot with ordinary private messages and callback buttons. [Long polling](https://core.telegram.org/bots/api#getupdates) requires exclusive access and no active webhook. The bridge never changes a webhook or joins a group.
3. Find your numeric Telegram user ID. One option is the `personal_information.user_id` field of a personal information [JSON export from Telegram Desktop](https://core.telegram.org/import-export). Keep the export private. The bridge never needs the export file.
4. Run this command from the repository root with your account and numeric ID. It enables new titles, links and button ratings. To let Ratchet save and act on text replies too, add `--allow-replies` for this run.

```sh
./ratchet telegram --tenant default --username alice --telegram-user 123456789 --allow-delivery
```

5. Enter the dedicated bot token and your Ratchet password at the hidden prompts. If your trusted local server uses a different port, add `--port 8123` with that port. The bridge sends the password only to that loopback Ratchet API and the token only to Telegram over HTTPS.
6. Verify the bot username shown in the terminal. Open that bot in Telegram and send the printed `/link` command with its one-time code in a private message within five minutes. Wait for the confirmation. The sender and private chat must both match the allowed numeric ID. Invitations, groups and forwarded codes cannot pair the session.

## Control alerts in Telegram

Send each command on its own in the linked private chat. Even `/stop` must be a new message. The bridge ignores commands in quotes, forwards, edits or replies.

| Command | Effect |
| --- | --- |
| `/pause` | Silence new Telegram alerts for this session. Radar and From Hex keep working. |
| `/resume` | Resume with new results only. Look in From Hex for queued, missed or unconfirmed results. If alerts are already active, this command preserves pending deliveries. |
| `/status` | Check whether alerts are active or paused, whether replies are on and roughly how much session time remains. The notice contains no account or inbox details. |
| `/stop` | Disconnect the bridge. To reconnect, start a new session and pair again. |

While paused, the bridge still checks account access and ignores `/retry`. Ratings and optional replies remain available for the original hour after delivery. Pausing never extends the session or enables replies.

If several controls arrive in one poll, the bridge handles only one. `/stop` always takes priority and stays valid for the session. `/pause`, `/resume` and `/status` follow in that order and expire two minutes after you send them.

A pause takes effect even if its confirmation is lost. **Resuming alerts** means the bridge is waiting for Telegram to confirm that message. Alerts stay paused if the inbox refresh fails or confirmation arrives more than two minutes after your command. After an interruption or rate limit, send a fresh `/status` once polling recovers. If needed, send `/resume` again.

## Reply to a result

Replies are off by default. To enable them, start a session with both flags and pair as described above.

```sh
./ratchet telegram --tenant default --username alice --telegram-user 123456789 --allow-delivery --allow-replies
```

Choose **Reply** on the bot’s original **New from Hex** message in the linked private chat within one hour of delivery. Use that same message for each follow-up. Standalone text, forwards, edits and replies to status messages stay out of From Hex.

| Reply with one line | What happens |
| --- | --- |
| `why` | Telegram names the public site. Open From Hex to see which messages and search terms led to the match. |
| `more like this` or `less like this` | Rate an unrated result. Ratings affect ranking only if enabled. |
| `up to 2 million` | On a current Drom listing with an editable search, set a ceiling of 2 million rubles for the next search. |

Use up to 500 characters of plain text. Each result allows ten replies total across Telegram and From Hex. The bridge skips replies delayed by more than two minutes. Ratchet saves accepted replies with the result and marks it as read. Unrecognized text can still be saved. Replies use local rules and grant no new permissions. They cannot invoke a model, run commands or use tools.

The bridge checks the linked Telegram sender, chat and exact bot message. It verifies the Ratchet tenant, user, Radar access and result before submitting a reply and again before confirming it. Telegram gets a short status such as **Rating saved** or **Budget updated for the next Drom search**. Open the result in **From Hex** for the full answer.

## What leaves your device

Telegram receives the public title and a link button for each new unread primary result that passes the bridge's link checks. Even a public headline can reveal an interest. Telegram processes every message you send the bot, even when replies are off. It also receives button identifiers, ratings, chat metadata and brief statuses that may repeat the public site name. The bridge requests [protected content and disabled link previews](https://core.telegram.org/bots/api#sendmessage). Treat each Telegram copy as external to Ratchet.

The local process reads your private inbox, including any replies returned by Ratchet. It omits source chats, search phrases, excerpts, explanations, alternative links, account identifiers and conversation history from the Telegram payload. It never submits an exposure or model request. Opening the public link in Telegram visits the publisher. Use From Hex to manage the original conversation.

Rating buttons expire after an hour. Each [callback](https://core.telegram.org/bots/api#callbackquery) must match the approved sender, private chat, bot, original message, timestamp and a random button identifier. A fresh inbox check precedes the vote. The bridge checks the resulting card before acknowledging a rating. If a response is lost, check **From Hex** before pressing a button again.

## Delivery and revocation

- The bridge skips the existing inbox at pairing. It sends at most one result per poll, oldest first. Ratchet keeps at most 50 inbox cards. Expired, removed, read, rated or malformed results may never reach Telegram.
- The process keeps its session cookie, delivery receipts and update cursor in memory. Telegram rate limits can delay polling or end the session. If a title delivery is unconfirmed, check Telegram first. With alerts active, `/retry` retries eligible unconfirmed titles only and may create duplicates.
- If a reply status is missing or uncertain, check **From Hex** and continue there. Your reply may already be saved. The bridge closes replies on that delivery if it cannot confirm the write or the status message. It ignores repeat deliveries of the same reply and never resends it, even with `/retry`.
- Send `/stop` on its own in the linked private chat. If polling is interrupted, press **Ctrl+C** in the terminal. `/stop` takes priority over replies and ratings received in the same poll. The process attempts to sign out when it exits. Removing access, disabling Radar or revoking the Ratchet session prevents subsequent authorized reads. A request already in flight can finish.
- A session lasts at most 12 hours. The bridge checks the deadline again after a long poll and before sending a message, reply or rating. After a restart, pair with a new code. Each pairing starts with alerts active. Results received while the bridge was offline remain in From Hex. You cannot rate or reply through earlier Telegram deliveries after re-pairing. Stopping cannot delete Telegram copies. Revoke a compromised token in BotFather and revoke any exposed Ratchet session.

## Offline verification

```sh
python3 -B -m unittest discover -s tests -p 'test_telegram*.py'
```

The tests use fake HTTP connections and simulated Telegram updates. They cover pausing and resuming alerts, a Drom budget change and follow-up question on the same delivery, revoked access, conflicting updates, duplicate messages and lost responses. No credentials or live messages are involved.
