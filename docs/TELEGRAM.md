# Personal Telegram alerts

Run the optional bridge in a terminal to receive new **From Hex** results in one private Telegram chat. You can tap **Useful** or **Not for me** to rate a result in Ratchet. The bridge runs only while that terminal process is active. It uses Python 3.10+ and the standard library. It needs no administrator privileges, inbound port, webhook, Docker access or model.

## Connect for one session

1. Turn on Radar in your own Ratchet account. Verify that your local Ratchet installation is listening on `127.0.0.1:7341`. Operators and administrators can access their personal inbox. An operator account is sufficient.
2. Create a dedicated bot with [BotFather](https://core.telegram.org/bots/features#botfather). Keep its token private. Use a bot with ordinary private messages and callback buttons. [Long polling](https://core.telegram.org/bots/api#getupdates) requires exclusive access and no active webhook. The bridge never changes a webhook or joins a group.
3. Find your numeric Telegram user ID. One option is the `personal_information.user_id` field of a personal information [JSON export from Telegram Desktop](https://core.telegram.org/import-export). Keep the export private. The bridge never needs the export file.
4. From the repository root, replace the example account and numeric ID below. The delivery flag authorizes sharing new titles and links with Telegram and applying button ratings in Ratchet.

```sh
./ratchet telegram --tenant default --username alice --telegram-user 123456789 --allow-delivery
```

5. Enter the dedicated bot token and your Ratchet password at the hidden prompts. If your trusted local server uses a different port, add `--port 8123` with that port. The bridge sends the password only to that loopback Ratchet API and the token only to Telegram over HTTPS.
6. Verify the bot username shown in the terminal. Open that bot in Telegram and send the printed `/link` command with its one-time code in a private message within five minutes. Wait for the confirmation. The sender and private chat must both match the allowed numeric ID. Invitations, groups and forwarded codes cannot pair the session.

## What leaves your device

Telegram receives the public title and a link button for each new unread primary result that passes the bridge's link checks. Even a public headline can reveal an interest. Telegram also processes bot commands, button identifiers, ratings and chat metadata. The bridge requests [protected content and disabled link previews](https://core.telegram.org/bots/api#sendmessage). Treat each Telegram copy as external to Ratchet.

The local process reads your private inbox, including any replies returned by Ratchet. It omits source chats, search phrases, excerpts, explanations, alternative links, account identifiers and conversation history from the Telegram payload. It never submits an exposure or model request. Opening the public link in Telegram visits the publisher. Use From Hex to manage the original conversation.

Rating buttons expire after an hour. Each [callback](https://core.telegram.org/bots/api#callbackquery) must match the approved sender, private chat, bot, original message, timestamp and a random button identifier. A fresh inbox check precedes the vote. The bridge checks the resulting card before acknowledging a rating. If a response is lost, check **From Hex** before pressing a button again.

## Delivery and revocation

- The bridge skips the existing inbox at pairing. It sends at most one result per poll, oldest first. Ratchet keeps at most 50 inbox cards. Expired, removed, read, rated or malformed results may never reach Telegram.
- The process keeps its session cookie, delivery receipts and update cursor in memory. An explicit rate limit pauses polling. A lost send response is ambiguous. Check Telegram first, then send `/retry` to the linked bot only if you want to retry all uncertain deliveries. A duplicate is possible if Telegram already accepted a message.
- Send `/stop` in the same private chat or press **Ctrl+C** in the terminal. Use Ctrl+C if polling is interrupted. The process attempts to sign out when it exits. Removing access, disabling Radar or revoking the Ratchet session prevents subsequent authorized reads. A request already in flight can finish.
- A session lasts at most 12 hours. The bridge checks the deadline again after a long poll and before sending a message or submitting a rating. Start again and pair with a new code. Results received while the bridge was offline remain in From Hex. Previous buttons stop working. Stopping cannot delete Telegram copies. Revoke a compromised token in BotFather and revoke any exposed Ratchet session.

## Offline verification

```sh
python3 -B -m unittest discover -s tests -p 'test_telegram*.py'
```

The tests use fake HTTP connections and simulated Telegram updates. No credentials or live messages are involved.
