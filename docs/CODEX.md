# Use Codex with Hex

Use your ChatGPT sign-in on the Docker Compose host. Codex runs inference remotely. You can leave local model servers off.

To let tenant admins [start a development mission in chat](DEVELOP.md#start-from-chat), pair with `./ratchet codex --develop src/tasks/restart.rt`. Choose the source files explicitly. The mission uses Codex in a private workspace. Leave the model picker alone to keep your current provider for conversations and scheduled tasks. The standard `./ratchet codex` command grants no repository access. You can also [prepare a local draft from the command line](DEVELOP.md) without pairing a chat tenant.

## Connect

1. Install the [Codex CLI](https://developers.openai.com/codex/cli/) and Python 3.10 or later on the host. Run `codex login` and choose ChatGPT.
2. Start Ratchet with `./ratchet up`. In another terminal run `./ratchet codex` and leave it open.
3. In a Ratchet chat, select **Codex** under the message box and save. This changes the provider for the tenant. Review scheduled tasks and connected data sources before switching.

To check sign-in and isolation without sending a message, run `./ratchet codex check`. It opens an empty temporary thread and prints the CLI's default model. The adapter requires an [app server](https://developers.openai.com/codex/app-server) that confirms `isolatedDynamicTools`. A CLI that lacks this experimental feature will fail the check. The picker checks the pairing without running inference.

The default tenant is `default`. For another tenant, prefix each command with the same tenant name, for example `RATCHET_TENANT=design ./ratchet codex`. Each tenant needs its own pairing. Users who can send requests in a paired tenant can consume the paired account's allowance.

## Run independent phases together

Background tasks use one worker by default. When you choose two workers, Hex can send two independent phases to the paired account at the same time. Each call uses a separate Codex process and ephemeral thread. Both consume attempts from the same task budget and can count toward your account limits.

The engine and host confirm support for two simultaneous calls when they pair. This check sends no conversation and starts no model turn. If either side uses the older protocol, phases run one at a time. Restart `./ratchet codex` after updating both sides.

## Disconnect or switch back

Stop the foreground bridge with Ctrl+C. Restart it after restarting the engine. Losing the connection leaves Codex selected. Hex reports an error and never resends the turn to a local model. Check the last result before retrying.

Each pending call has its own ID and cancellation signal. Stopping a background task retires both outstanding calls. The adapter requests an interrupt for each started turn still waiting for a reply. Work already sent may still count toward usage. A new pairing ignores requests from a disconnected bridge and never replays them.

Run `./ratchet codex restore` to return to the previous connection, including its saved key. The key stays in the encrypted settings record. Selecting a different provider in the picker replaces the previous connection. Changing tool permissions or step limits preserves the pairing.

## What crosses the boundary

The host adapter talks to the Rattle engine through Docker stdio. It opens no listening port. The engine receives neither the ChatGPT credentials nor the Codex home directory.

A model request sends the assembled conversation to Codex, including the selected history, guidance, memory, tool descriptions and results. Each call uses a fresh ephemeral thread in an empty directory with no attached environments, inherited instructions, MCP servers or built-in tools. The adapter requires a read-only sandbox and denies approval requests. It forwards completed text and any reported token total. Ratchet handles JSON tool requests, enforces permissions and runs the normal Rattle checks on generated programs. The cloud provider cannot use the local-only core proposal path.

The [host tests](../tests/test_codex_host.py) exercise the protocol without an account. The [engine tests](../tests/codex_bridge.py) use a scripted host to check overlapping phases, out-of-order replies, legacy pairings, tool calls, cancellation, usage, isolation and restoring the previous connection. Rattle verifies the engine build. The host adapter and Codex service are outside that proof.
