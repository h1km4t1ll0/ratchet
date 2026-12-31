# Connect Hex to an MCP bridge

Hex can discover tools and make a single reviewed call to a private [Model Context Protocol](https://modelcontextprotocol.io/specification/2025-11-25/server/tools) server. Ratchet implements the client in Rattle. Start with a read-only tool and inspect the server name, tool name and arguments before approving a call.

## Set up one server

1. Run a trusted Streamable HTTP bridge reachable from the engine container. The example uses a service called `docs-bridge` on the same private Docker network.
2. Set `RATCHET_MCP_SERVERS` on the **engine**. Compose passes through this environment variable. On Kubernetes, put the same JSON in the `servers` key of the optional Secret `ratchet-mcp`. Apply the configuration when no task is running.

   ```sh
   export RATCHET_MCP_SERVERS='[{"tenant":"default","name":"docs","url":"http://docs-bridge:8080/mcp","tools":["find"]}]'
   ./ratchet up
   ```

   For [Kubernetes](../deploy/README.md), prepare a private JSON file outside the checkout. Before starting the deployment, run `kubectl -n ratchet create secret generic ratchet-mcp --from-file=servers="$RATCHET_SECRETS/mcp.json"`. A running pod reads the new value on its next restart.

3. As a tenant administrator, enable **Settings → Tools → MCP servers**. In **Computer**, choose **Load catalog** next to an alias. Ratchet contacts that bridge and shows allowed names, descriptions and required arguments. Loading a catalog creates no chat messages and calls no tools. To use the guided forms in chat, send `/mcp docs`.
4. Choose **Fill in fields** on a tool, enter the required values and select **Insert draft**. For example, enter `release notes` in the `query` field. Hex puts the command in the chat composer for review. It leaves out blank optional fields and keeps explicit values such as zero and **No**. Editing the form stays local.
5. Send the command, for example `/mcp docs/find {"query":"release notes"}`, or ask Hex to use the tool. Review the server alias, tool and exact JSON arguments. Only approval sends the invocation. **Full access** still requires a decision for each call.

The form handles up to 16 simple text, integer, number or boolean fields. It preserves large integer IDs and leaves server defaults unselected. If a string field lists choices such as `["draft", "published"]`, pick one to insert that exact string. Hex checks the choice against the catalog you opened.

The picker accepts up to 32 distinct, nonempty strings of at most 128 UTF-16 code units each. For lists with ambiguous spacing, mixed types or other unsupported schemas, choose **Draft call** and edit the JSON directly. Use the same option for nested arguments or explicit empty strings. Both actions require an empty composer. Expand **Input schema** to review the full specification.

In chat, type `/mcp` followed by a space to see server aliases. Type the first few characters to filter the list. Names are case-sensitive. Click an alias or use the arrow keys and **Tab** to fill the draft. Suggestions stay local. Once the name matches a server exactly, **Enter** requests its tool catalog. Press **Escape** to dismiss the list and keep your draft.

Each server needs an explicit tenant and a unique alias in that tenant. Use 1–64 ASCII letters, digits, underscores or hyphens for the alias. List every allowed tool by exact name. The engine accepts up to 32 entries in 64 KiB of configuration. An optional `token` field supplies a bearer token. Keep it in the deployment secret, outside source control.

Only administrators in an interactive chat with write permission can use MCP. Background tasks, scheduled jobs and delegated turns cannot use it. Server addresses and tokens stay in the engine. People with access to the tenant's chat history can read arguments and results. A direct slash command stays out of subsequent model context. When Hex calls a tool during a model turn, its filtered catalog and results go to the configured provider as untrusted tool output.

## What goes over the wire

Each discovery or invocation starts a fresh [MCP session](https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle). Ratchet requests protocol version `2025-11-25` and also accepts `2025-06-18`. The bridge must advertise `capabilities.tools` and return its name and version. After initialization, every request includes the negotiated version and any session ID the server assigned. The bridge should accept `notifications/initialized` with an empty HTTP 202 response.

The client follows [pagination cursors](https://modelcontextprotocol.io/specification/2025-11-25/server/utilities/pagination) through the complete catalog. It checks JSON-RPC response IDs, unique tool names and the shape of the input schemas. The server remains responsible for validating the arguments against the full JSON Schema and authorizing the operation. Ratchet rediscovers the tool in the same session before sending `tools/call` once. It attempts to end a stateful session with HTTP DELETE.

## Stopping a call

Stopping while Hex waits for approval closes the request. A late approval for that request is rejected. After approval, Hex checks the server's catalog again. If Hex detects **Stop** during that check, it exits without sending `tools/call`.

**If Hex reports an unknown outcome, check the bridge before trying again.** This can happen when you stop waiting for a reply, the request times out or the response is unreadable. Once the bridge receives the call, it may apply the change even if Hex stops or rejects the result. Ratchet never retries the invocation automatically.

## Deployment limits

Use an operator-controlled `http://host:port/path` endpoint on a trusted network. The client pins one loopback, private IPv4 or unique-local IPv6 address for the exchange and rejects redirects. Plain HTTP exposes the optional bearer token to anyone able to observe that traffic. Use a protected local bridge for TLS, OAuth or stdio servers. Keep secrets out of URLs, tool arguments and descriptions.

The [Streamable HTTP transport](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports) accepts JSON or a finite UTF-8 event stream with one matching response. The client ignores progress notifications. It does not open a background event stream, resume interrupted streams, service server requests or negotiate asynchronous MCP tasks.

| Resource | Limit |
| --- | --- |
| TCP connection and socket write timeout | 3 seconds each |
| Response read budget | 10 seconds per setup or discovery request, 60 seconds for the invocation |
| HTTP response body | 256 KiB |
| Bridge catalog | 8 pages, 128 tools. Names and schema shapes are checked even for hidden tools. |
| Catalog shown to Hex | 64 KiB of encoded JSON for allowed, supported tools. The same limit applies before an approved call. |
| Tool names | 1–128 ASCII letters, digits, periods, underscores or hyphens |
| Description | 4 KiB per tool |
| Arguments | 16 KiB, one JSON object with unique keys |
| Result | 32 KiB of text |

Text blocks are joined with newlines. An empty content array may carry a JSON object in `structuredContent`. Mixed media, duplicate responses and tool errors fail the call. Treat every description and result as untrusted remote data.

Tools that require asynchronous MCP tasks are skipped. The model sees the complete filtered catalog and up to 8,192 characters of each invocation result. Direct calls return the full bounded result to chat.

The [Rattle client](../src/mcp.rt) and [HTTP transport](../src/mcp/transport.rt) perform these checks at runtime. Their checks cannot establish the behavior of a remote tool. The [wire tests](../tests/mcp_client.py) and [model loop tests](../tests/mcp_native.py) use disposable peers and require no live credentials.
