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

When a chat catalog lists at least two allowed tools, use **Search tools** to narrow that reply. Each word must appear somewhere in the tool name or description, ignoring case. The count shows matches out of the total. Clear the search to see all entries again. Filtering stays in the browser, leaves your draft untouched and excludes schema text. Reloading the chat clears the filter.

The form handles up to 16 simple text, integer, number or boolean fields. It preserves large integer IDs and leaves server defaults unselected. If a string field lists choices such as `["draft", "published"]`, pick one to insert that exact string. Hex checks the choice against the catalog you opened.

The picker accepts up to 32 distinct, nonempty strings of at most 128 UTF-16 code units each. For lists with ambiguous spacing, mixed types or other unsupported schemas, choose **Draft call** and edit the JSON directly. Use the same option for nested arguments or explicit empty strings. Both actions require an empty composer. Expand **Input schema** to inspect the schema. The browser can round large numbers in this preview. Check exact argument values in the approval dialog.

In chat, type `/mcp` followed by a space to see server aliases. Type the first few characters to filter the list. Names are case-sensitive. Click an alias or use the arrow keys and **Tab** to fill the draft. Suggestions stay local. Once the name matches a server exactly, **Enter** requests its tool catalog. Press **Escape** to dismiss the list and keep your draft.

Each server needs an explicit tenant and a unique alias in that tenant. Use 1–64 ASCII letters, digits, underscores or hyphens for the alias. List every allowed tool by exact name. The engine accepts up to 32 entries in 64 KiB of configuration. An optional `token` field supplies a bearer token. Keep it in the deployment secret, outside source control.

Only administrators in an interactive chat with write permission can invoke MCP tools. Background tasks, scheduled jobs and delegated turns cannot use it. Server addresses and tokens stay in the engine. People with access to the tenant's chat history can read arguments and results. A direct slash command stays out of subsequent model context. During a model turn, Hex can send filtered catalogs and tool results to the configured provider as untrusted data.

## What approval covers

The dialog shows the server alias, tool name and JSON arguments for one call. The byte count covers the UTF-8 argument object only. The dialog omits the description and schema. Scroll inside the JSON block to inspect long values. The preview keeps the original numbers, escapes and spacing.

An amber `U+202E` badge, for example, marks a literal direction override in the text. An underlined `\u202e` shows a JSON escape that decodes to that same character. A doubled backslash in `\\u202e` represents an ordinary backslash followed by text. These markers appear only in the review. Deny the call if you cannot account for a hidden character.

A **direct call** such as `/mcp docs/find {"query":"release notes"}` contacts the bridge only after approval. Ratchet does not compare the tool with a draft or an earlier chat reply. The same applies if Hex proposes a call without first requesting a catalog.

When Hex requests a catalog, Ratchet keeps the latest filtered listing per tenant and alias for the duration of **that chat request**. From then on, Hex must have discovered the specific alias and tool it proposes to use. Ratchet checks the proposed arguments against that entry before asking for approval. A failed refresh invalidates the previous listing for that alias. **Computer → Load catalog** runs separately and cannot supply or replace that listing.

After approval, Ratchet reads every page in a fresh session and checks the arguments against the current tool. If the same request included discovery, Ratchet also compares the selected name, description and entire `inputSchema`, including unused nested fields. Missing and empty descriptions match. Object key order can change. Array order and number spelling must match exactly. Tool-level annotations, `outputSchema` and other tools are outside this comparison.

A failed comparison, missing tool, invalid catalog or argument mismatch blocks `tools/call`. **Reload the catalog and review the call again.** Ratchet never reuses approval or retries automatically.

## Argument checks

Each `inputSchema` must declare `"type": "object"`. When present, `properties` and `patternProperties` must be objects, and `enum` must be an array at the root and in immediate property rules.

Ratchet checks top-level `required` keys (unique strings), boolean property rules and declared types, including unions. For `const` and `enum`, it matches strings, booleans and null exactly but checks only the type of numbers, objects and arrays.

Ratchet applies `additionalProperties` to unlisted keys unless `patternProperties` contains patterns. It never evaluates remote regular expressions. The bridge must authorize the operation and validate the full schema, including nested values, references, ranges and combined schemas.

## What goes over the wire

Each discovery or invocation starts a fresh [MCP session](https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle). Ratchet requests protocol version `2025-11-25` and also accepts `2025-06-18`. The bridge must advertise `capabilities.tools` and return its name and version. After initialization, every request includes the negotiated version and any session ID the server assigned. The bridge must acknowledge `notifications/initialized` with an empty HTTP 202 response.

The client follows [pagination cursors](https://modelcontextprotocol.io/specification/2025-11-25/server/utilities/pagination) through the complete catalog, even if the selected tool appears on page one. It checks JSON-RPC response IDs, unique tool names and input schema shapes. If all checks pass, Ratchet sends `tools/call` once in the session opened after approval.

## Connection errors

During setup and discovery, HTTP 401 means the bridge requires authentication, 403 means access was denied and 429 means the bridge rate limit was reached. Check the bridge credentials or permissions with the operator for 401 or 403. For 429, wait before loading the catalog again. Hex omits the bridge's status text, authentication challenge and error body.

Before a call, HTTP 404 signals session expiry only if the request carried a session ID. Otherwise Hex reports a generic rejection. Ratchet discards an expired ID and skips cleanup. If the bridge changes the ID, Ratchet stops and attempts HTTP DELETE with the original ID, as it does at the end of an active session. It never adopts a replacement ID or retries automatically.

## Stopping a call

Stopping while Hex waits for approval closes the request. A late approval for that request is rejected. If Hex detects **Stop** during the catalog check after approval, it exits without sending `tools/call`.

**If Hex reports an unknown outcome, check the bridge before trying again.** Once Ratchet attempts `tools/call`, it reports an unknown outcome for timeouts, HTTP errors (including session expiry), changed session IDs, JSON-RPC errors and malformed response envelopes. The bridge may apply the change even if you stop waiting or Hex rejects the result. Trying again requires fresh approval.

## Deployment limits

Use an operator-controlled `http://host:port/path` endpoint on a trusted network. The client pins one loopback, private IPv4 or unique-local IPv6 address for the exchange and rejects redirects. Plain HTTP exposes the optional bearer token to anyone able to observe that traffic. Use a protected local bridge for TLS, OAuth or stdio servers. Keep secrets out of URLs, tool arguments and descriptions.

For JSON-RPC requests, the [Streamable HTTP transport](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports) expects HTTP 200 with `application/json` or a finite `text/event-stream`. Both require UTF-8. The client reads the complete body before processing it and accepts chunked transfer without trailers.

An [event stream](https://html.spec.whatwg.org/multipage/server-sent-events.html#parsing-an-event-stream) must contain exactly one matching response. End each data event with a blank line. The parser accepts one leading byte order mark, LF, CRLF or CR line endings, and multiple `data:` lines per event. It ignores comments, empty priming events and JSON-RPC `notifications/*` messages. It rejects duplicate replies, unterminated response data and server requests. It does not open a background stream, resume interrupted streams or negotiate asynchronous MCP tasks.

| Resource | Limit |
| --- | --- |
| TCP connection and socket write timeout | 3 seconds each |
| Response read budget | 10 seconds per setup or discovery request, 60 seconds for the invocation |
| HTTP response body | 256 KiB decoded, 272 KiB including headers and chunk framing |
| Session ID | 1–1,024 visible ASCII characters when supplied |
| Pagination cursor | 1–1,024 UTF-8 bytes when supplied. Repeated cursors invalidate the catalog. |
| Bridge catalog | 8 pages, 128 tools. Names and schema shapes are checked even for hidden tools. |
| Catalog shown to Hex | 64 KiB of encoded JSON for allowed, supported tools. The same limit applies before an approved call. |
| Tool names | 1–128 ASCII letters, digits, periods, underscores or hyphens |
| Description | 4 KiB per tool |
| Arguments | 16 KiB before and after JSON encoding, one object with unique keys. A direct chat command must also fit in 16 KiB including its prefix. |
| JSON parser | 512 fields per object, maximum depth 32 counting the root as depth 0 |
| Result | 32 KiB of UTF-8 text including separators, or 32 KiB of encoded JSON for the fallback |

A result must include a `content` array of text blocks. Ratchet joins the blocks with newlines. If the array is empty or the joined text is blank, the bridge must provide `structuredContent`, which Ratchet returns as JSON. When present, this field must be an object even if nonblank text takes precedence. Mixed media, NUL characters in text blocks, oversized text and tool errors fail the call even with a valid fallback. Treat every description and result as untrusted remote data.

Ratchet skips tools that require asynchronous MCP tasks. During a model turn, Hex records the filtered catalog on discovery and up to 8,192 characters per successful invocation. Direct calls return the full bounded result to chat.

The [Rattle client](../src/mcp.rt) checks [tool definitions](../src/mcp/descriptor.rt), [arguments](../src/mcp/schema.rt) and [HTTP responses](../src/mcp/transport.rt). These checks cannot establish how a remote tool behaves. The [wire tests](../tests/mcp_client.py) and [model loop tests](../tests/mcp_native.py) use disposable peers and require no live credentials. The [browser checks](../tests/browser/mcp-search.mjs) cover local filtering across separate replies.
