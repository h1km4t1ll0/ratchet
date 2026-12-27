# Inside the Rattle agent loop

[User guide](GUIDE.md) · [Development](DEVELOPMENT.md) · [Kubernetes](../deploy/README.md)

```mermaid
flowchart LR
    UI[Browser] --> Web[nginx]
    Web --> API[Rattle API]
    API --> Auth[Identity and tenant]
    Auth --> Loop[Agent loop]
    Clock[Scheduler] --> Loop
    Clock --> Runner[Isolated Rattle runner]
    Loop <--> Model[Model or operator]
    Loop --> Gate[Tool checks and approval]
    Gate --> Files[Tenant workspace]
    Gate --> Root[Optional project service]
    Gate --> Device[Optional computer adapter]
    Loop --> Store[Storage RPC]
    API --> Store
    Store --> DB[(PostgreSQL)]
```

## What Rattle checks

Rattle turns source contracts into proof obligations over the compiler's intermediate representation (MIR). AnTT checks the proofs. Ratchet uses the [automatic tactic](../gate/proofs/Lib.antt) for its decision functions. Any goal that remains open stops the proof step. A verified Rattle build can carry those guarantees through the backend to executable bytes under the [x86-64 Linux model](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/docs/THREAT_MODEL.md).

[The engine build](../scripts/verify-engine) checks the gate contracts, generates the application theorem, and uses Rattle's `verdict` step to produce the Linux executable. Only a successful verdict replaces the previous binary. The engine uses [Rattle's Rust dialect](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/tests/dialect/README.md) for automatic safety proofs. This is Rattle syntax and semantics with runtime checks for operations such as indexing. A bad index can still abort a process. The decision functions use explicit contracts in plain Rattle, including termination and freedom from panic.

The guarantee depends on the trusted frontend, pinned proof artifacts, toolchain and operating system model. Keep the build directory and toolchain cache private. The [Rattle guide](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/docs/GUIDE.md#contracts) explains which properties need an explicit contract.

The engine, gate and Hex jobs use Rattle's input tracking for new theorems. Rattle can detect an accidental change between steps, including an edited source file at the same path. This depends on trusted build inputs. [The compiler's tracking code](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/compiler/cli/rattle/src/inputs.rt) describes the checks. The separate [contract export experiment](../tests/repair-contracts.sh) disables tracking to compare metadata across different source files. It produces no executable.

### How Hex verifies generated programs

1. [Hex](../src/hex.rt) wraps a script or transform in an x86-64 Linux `.rt` crate with `#![dialect(Rust)]`. This lets ordinary scripts use the SDK and checked arithmetic. Pure helpers can still declare `#[total]` and `ensures`.
2. On a cache miss the [runner](../runtime/runner/main_linux.go) runs `rattle theorem` on the wrapper, generated source and SDK. It supplies the core and std interfaces, the library contracts and the same automatic tactic as the engine. A failed obligation returns a bounded diagnostic to Hex before the program runs.
3. A separate `rattle verdict` process checks the job theorem with the seven library theorems in dependency order and writes the executable. Both stages share a four-minute deadline. Failure at either step blocks execution and cache insertion. A revised draft starts the checks again.
4. The runner hashes the exact verified executable bytes and sends a dedicated JSON frame containing `verdict: "passed"` and a hex SHA-256 digest. The engine requires it before accepting a result. The `verifyScript` operation ends here, before the runner launches a child or the engine services SDK calls. The `previewScript` operation also returns the output. Program stdout travels in separate frames.
5. The runner clears the temporary sources, theorem and AnTT caches before launching the program. It keeps up to 64 verified binaries smaller than 512 KiB each in memory, keyed by the complete wrapped source. Each execution starts a fresh process, including on a cache hit. Inputs, permissions and outputs are evaluated on every run. Recreate the runner whenever its toolchain, proof kit or SDK changes.

The engine accepts a newline-terminated verdict object with exactly the two required fields. For execution, each subsequent success frame must be a single text `line` or the literal `{"done":true}`, also newline-terminated. A program printing JSON still produces a text line. A disconnected peer, a negative or mistyped completion, additional fields or a truncated final frame invalidate the result. An explicit build or execution error always stops processing.

The `runner_verdict` and `runner_frame` contracts specify the decisions for parsed flags and counts. The [negative protocol tests](../tests/runner_frames.py) supply malformed exchanges to the compiled engine through isolated loopback sockets. They test decoding and rejection. [Integration tests](../tests/integration.mjs) use the real proof kit and runner to exercise the successful path.

The compiled engine at `aa689d0` accepted 11 of the 17 malformed exchanges in the new protocol suite. These included a verdict mixed with an error, false or mistyped completion values, and a final record without a newline. The revised engine rejected all 17 with the expected errors. For a positive control a verified Rattle script printed JSON resembling a verdict and a completion marker, then emitted another line. All three lines reached the preview and the executable digest matched the separate verification.

The runner owns the verification result. Hex ignores any proof field in a model draft or client submission and copies the runner's digest into the draft event. The digest identifies the executable and relies on the trusted runner. It carries no signature or guarantee about the user's intent. An SDK trace only describes the preview. Editing the source clears the badge and every save or execution goes through the runner again. The engine and runner use a shared protocol and should be upgraded together.

Before compilation or a cache lookup, the [runner request parser](../runtime/runner/request.go) accepts one UTF-8 JSON object with string fields `source`, `mode` and optional `reviewed`. It rejects extra, duplicate, differently cased and non-string fields. A supplied empty pin stays present and cannot match a digest. The engine is still responsible for sending the stored pin on reviewed operations.

For a tool trial, installation or approval of an unchanged generated schedule, Hex sends the digest from the stored plan as `reviewed`. A cron edit alone preserves that binding. After returning the actual verdict, the runner stops before writing or launching a mismatched executable, including on cache hits. The engine also checks the receipt against the stored digest before sending input, serving SDK calls or accepting output. The gate proves the comparison policy over the supplied length, equality and presence flags. Receipt parsing enforces the digest format. Edited schedule source requires fresh verification and has no matching preview claim.

At `8667d32` a [test peer](../tests/runner_frames.py) returning a different digest with identical sample output could complete all three operations. The regression requires each to fail without persistent changes even if the caller supplies the new digest. A [separate runner test](../tests/runner_review.py) uses two actual Rattle builds to check matching executions and rejection of mismatches on cold and warm paths.

### Executable identity after saving

A fresh verdict proves the current build. It does not identify which build the administrator approved. [Installed tools](../src/custom/installed.rt) store the reviewed executable digest, any selected count unit and the source in one tenant record. Source inspection returns just the script. Verification, previews, direct use and agent use send the saved digest to the runner. A different digest stops processing before the engine exchanges input or interprets a program frame.

[Schedules](../src/jobs.rt) store the digest returned by the successful check. A new script must pass a fresh check. An unchanged script carries its identity through title and cron edits, pause, resume, reserving the next occurrence, manual execution and automatic execution. The same check applies when inspecting the saved source by job ID. A caller cannot supply a replacement digest. A failed scheduled execution still reserves its next time and records an error instead of committing output or file snapshots.

The `program_record` contract covers the transition given the prior identity flag, the presence of a new receipt, the proposed stored identity flag and equality. A prior applicable identity must be retained exactly. Without one, the record must have an identity if and only if a check supplied one. The engine is responsible for looking up the right record and comparing the source. These checks trust the database and runner. They cannot detect an administrator replacing the entire database record.

Older records have no digest to compare. They retain the existing Rattle verification and any count checks. A successful save or resume of an old schedule establishes its first binding. Older tools acquire one on a new installation. A malformed stored digest fails before dispatch.

[Offline persistence tests](../tests/saved_programs.py) exercise the compiled engine with synthetic protocol peers. At [1fb0aed](https://github.com/h1km4t1ll0/ratchet/commit/1fb0aed97d9897cdba893aff986e3e987c29cca5) a changed receipt was accepted on three installed tool paths, three script inspection paths, a schedule edit, a resume and a manual job run. The job result was marked successful. The test deliberately uses incompatible receipts, without claiming that the real runner emitted them.

The `editJob` API requires the saved job from the original `state` response in `base`. Older callers must fetch that definition before editing and keep it until submission. The engine compares the task ID, script, title, prompt, schedule, offset and executable identity under the workspace lock before starting verification. An absent, malformed or stale base cannot replace the current job or erase its scan history. The caller's copy of the digest is never used for approval. The scheduler may update the next occurrence or the user may pause the task while a form is open. The current pause state determines whether the engine computes a new due time or stores zero.

The [edit gate](../gate/src/lib.rt) proves the decision over definition, source and approval comparisons, including whether to clear scan history. Reading the record and computing those inputs are engine responsibilities. On [ed19688](https://github.com/h1km4t1ll0/ratchet/commit/ed1968871391ba7575db3efe441eb386fb9e9786), a second authenticated session changing only the title restored an older program. The next real run printed `Old report` instead of detecting a new file. The [two-session regression](../tests/integration/edits.mjs) checks rejection, a new file reported as added, and a fresh rename that preserves the scan. Its mobile case also checks the exact stored CRLF script after resolving concurrent changes. The editor keeps the original bytes separately because a textarea normalizes line endings.

### Task completion

A verified program may request a model report. An unexecuted tool request on the final turn used to produce an interactive stop notice that the scheduler counted as success. The [report gate](../gate/src/lib.rt) requires nonblank output between 1 and 65,536 bytes inclusive with no pending request. It trusts the engine's classification of model text. It cannot establish the truth of a free-form answer. The engine rejects an incomplete report before advancing any file snapshots. A scheduled occurrence still advances the clock.

For manual runs the browser asks for a status receipt. The server returns the job ID and the outcome recorded for this invocation after writing the event. Older callers still receive the acknowledgement that an event was recorded, including on failure. The browser never takes an acknowledgement, a missing entry or an earlier success as evidence of this run's success. [Browser checks](../tests/browser/jobs.mjs) cover ambiguous responses. [Integration tests](../tests/integration/manual.mjs) revoke a saved script's permission and restore it between manual runs.

Each run also has a [durable receipt](SCHEDULE_RECOVERY.md). A restart can deliver a recorded outcome without invoking the job again. If the outcome was never recorded, the report explicitly states that it is unknown.

### Compiler isolation

The compiler reads the [proof kit](../scripts/proof-kit) at `/proof` inside its chroot. AnTT reads the ELF build ID at `/proc/self/exe` to check artifact compatibility. The image places the actual pinned compiler at that path in the compiler jail. No procfs is mounted there. The program runs in a smaller root containing only its executable, with a separate eight-second wall clock limit and three seconds of CPU time.

### How Hex limits data access

The [engine](../src/hex.rt) checks SDK requests against two [Rattle contracts](../gate/src/lib.rt) on every execution, including a cache hit.

* `hex_call` limits custom tools to `input` and `post`. Scheduled scripts cannot request a transform's input.
* `hex_read` allows a data request exactly when its workspace tool is enabled and fewer than eight reads have succeeded. Returning a value to the script and appending a value to the report use the same budget. For example, four calls to `load` and four to `read` leave no room for a `list` call.

These proofs cover the decisions given the flags and count. The dispatcher still has to classify SDK requests, map them to workspace permissions and count successful reads. [Integration tests](../tests/integration.mjs) exercise that wiring and revoke read access between runs of the same verified script.

### Following a result into a preview

[Hex checks the caller](HELPER_OUTPUT.md) before allowing a generated helper through to a preview. The engine tracks which equations contribute to the output and whether a tool uses its input. The Rattle gate requires all helpers, complete parsing and distinct reports when a condition selects the output. A standalone verification operation makes no admission decision.

For each text tool, even one without helpers, Hex tests synthetic inputs against the reviewed executable. A different nonblank result must be repeatable at preview and installation. This adds no model requests or user steps. The server supplies `outputCheck` on new previews. The UI separates observed results from the proof details and discards both on a stale preview. Neither source text in chat nor a model-supplied field establishes that a check ran.

### Keeping the same promise across repairs

A verdict only covers the submitted program. For example, a model could respond to a failed postcondition by dropping `ensures` and returning code that now passes. The export from `rattle contracts` alone cannot distinguish this change for a private helper in the pinned toolchain.

[The repair check](../src/repair.rt) keeps the first contract-bearing script in memory for the lifetime of a single tool or schedule generation request. The engine records the script before checking titles, names, examples or cron fields. An incomplete draft cannot enter the runner. If the last JSON object brace or closing Markdown fence is missing, a fully decoded script string can still establish the baseline. Hex never replays an incomplete reply. A reminder may quote its complete contract-bearing source. If a previous build failed, the model still has that complete draft and diagnostic. The engine requires a fresh, complete response before it will preview anything. It rejects duplicate keys, partial source strings and ambiguous envelopes. Before previewing a revision, the engine compares the fixed source segments around the contracted bodies, including attributes, signatures, clauses and ordinary callers. The `repair_body` contract permits a variable segment only for a contracted helper outside both entry points. The parser supplies the function name and contract flag. Both `run` and `transform` stay fixed even when they declare their own postconditions. Any difference ends that attempt sequence without creating a plan. The runner must still verify the replacement and run the sample.

The first draft to reach the runner also fixes two fields for the rest of this generation request. For a tool they are its name and exact example, including an empty string or whitespace. For a task they are its trimmed title and the cron expression as written. The engine compares these strings. The `repair_fields` contract requires both comparisons to pass. A malformed reply cannot reset the pair. Invalid cron syntax can still be corrected before the first build, and an explicit user revision starts a fresh request.

At `342b4d9`, a local relay supplied a failing helper and then a correct body with different settings. The real runner produced verified previews for all four substitutions. An empty input replaced `two words`, the tool was renamed, the task title changed, or a daily 09:00 schedule became every minute. All four plans were cancelled. The [regression](../tests/drafts.mjs) now requires a refusal before a plan is stored, including when an incomplete reply separates the failed proof from the replacement. It also checks recovery from an invalid hour.

The comparison supports simple top-level functions, balanced blocks and ordinary quoted strings. It is intentionally conservative. Comments, raw strings, character literals, nested declarations and even contract keywords inside text can prevent automatic edits. The same conservative parser screens helper-bearing drafts and job submissions. Standalone editor verification still uses the normal Rattle checks without granting installation. The comparison does not determine whether the original contract captures the user's intent.

A [regression through both generators](../tests/drafts.mjs) starts with a complete script but missing metadata. At `2b01ac6`, revising a caller with its own trivial postcondition could replace the call to a proved helper. A local tool preview returned `true` for a nonempty string, and a scheduled preview returned `unexpected`. Both previews had proof digests. Neither plan was approved. These attempts must now stop before a plan appears. A second test repairs a helper whose name starts with `run_` or `transform_` and checks the verified preview with its caller unchanged.

### A decision that can be checked

Consider a proposed instruction that improves the score from zero to one in each round. Should Ratchet adopt it?

| Example | Current, run 1 | Candidate, run 1 | Current, run 2 | Candidate, run 2 |
| --- | --- | --- | --- | --- |
| A | Fail | Pass | Fail | Fail |
| B | Fail | Fail | Fail | Pass |

Neither improvement repeats. Ratchet keeps the current instruction. The decision starts with a small function in [gate/src/lib.rt](../gate/src/lib.rt).

```rattle
#[total]
pub fn confirmed_gain(old1: bool, old2: bool, new1: bool, new2: bool) -> bool
    ensures { result ≡ (not (old1 || old2) && (new1 && new2)) }
{
    !(old1 || old2) && (new1 && new2)
}
```

The `ensures` clause states the result for every combination of four pass flags. [The proof command](../scripts/prove) checks the gate contracts. [The evaluation loop](../src/evolve.rt) supplies the flags for each example, counts confirmed gains and rejects regressions. [Integration tests](../tests/integration.mjs) exercise the table above through the API and check that the active instruction stays unchanged.

The final decision also has a contract. After the first round passes, `confirm_promotion` requires a confirmed gain, zero regressions and a second candidate score above both baseline scores. Its two additional postconditions state that approval implies zero losses and at least one reproducible gain.

These checks have different scopes. The gate proof assumes the caller supplies the right flags and counts. It cannot establish that the examples reflect what a person wants. The gate contracts do not establish that a model response is correct or that a user intended an action. [Rattle's authors](https://github.com/anthropics/rattle/tree/3237c1496bb7566637d2bacf51c67d8c984d4e56) describe an unaudited research preview and warn against using it with untrusted code. Use a disposable environment for experiments and review generated programs before enabling them.

## From prompt to answer

1. [main.rt](../src/main.rt) accepts the request. [auth.rt](../src/auth.rt) validates the session and [scope.rt](../src/scope.rt) selects the tenant for the request thread.
2. [api.rt](../src/api.rt) routes direct commands or starts a run. One mutation at a time holds the tenant lock. Reads, cancellation and pending approval decisions use separate paths.
3. [agent.rt](../src/agent.rt) owns the turn budget and conversation loop. [prompt.rt](../src/agent/prompt.rt) combines active instructions, matching knowledge, available tools and up to 12 complete conversation turns within 32 KiB. [memory.rt](../src/memory.rt) ranks distinct notes by cosine similarity over character trigram counts.
4. [http.rt](../src/http.rt) calls the configured provider. [calls.rt](../src/calls.rt) parses native function calls for Muse, Qwen3.5 and opted-in local models. The JSON protocol remains available for other chat templates. [relay.rt](../src/relay.rt) supports an interactive operator.
   The [Codex provider](CODEX.md) uses [tenant-scoped stdio](../src/codex.rt) and a [host adapter](../runtime/codex/bridge.py). Each call starts a separate ephemeral thread. The adapter checks the CLI's isolation acknowledgement before sending the conversation. Ratchet interprets tool requests through its JSON protocol.
5. [dispatch.rt](../src/agent/dispatch.rt) validates local tool access at execution time and prepares file changes for review. Delegation has a read-only context and shares the parent budget. The last step is reserved for an answer with tools disabled. A budget of one therefore allows an answer only.

[store.rt](../src/store.rt) matches each review decision to the original draft by token when preparing chat history. Hex sees whether a tool or schedule is pending, enabled, cancelled or superseded. The generated source and sample stay in the chat card.

[context.rt](../src/context.rt) evicts complete exchanges as the serialized request approaches 128 KiB. Older lookups go before successful write receipts. A single large exchange can use the 192 KiB transport limit less a 1 KiB reserve. These are byte limits. Each provider has its own token limit. Eviction leaves the stored chat trace intact. The last lookup is invalidated by a write. An immediate duplicate read, search, CSV query, list, recall or skill lookup is skipped. The Rattle `retry_lookup` contract allows one retry in a top-level native turn with at least two model calls left. Hex can choose another action or finish. A second duplicate, delegation, the JSON protocol or insufficient budget triggers finalization with tools disabled. The host puts all notices in the initial system message for compatibility with strict chat templates. Tool outputs retain their original roles.

### Skill changes

`saveSkill` creates a skill when the base is absent or empty and the name is unused. To update or delete an existing skill, supply the exact previous text as `base`. Fetch it with `skill` before editing. A stale base fails without altering the current skill. This also applies to `deleteSkill`. Empty and whitespace-only instructions cannot be stored.

[api.rt](../src/api.rt) compares the original and stored strings under the same tenant mutation lock used for the write. The `skill_change` contract requires admin access and a match, checks existence on deletion and restricts saves to nonblank instructions of at most 8,192 bytes. This is a content comparison. It cannot detect an intervening change that was reverted to identical text. The lock covers one engine per tenant, not independently deployed engines sharing a namespace.

A text comparison alone allowed a tab opened before activation to delete a skill and silently revoke a newer report. The admin editor now requests `skillReports` for the selected name. It displays the count and keeps the ordered job IDs outside the markup. On a change or deletion the API requires that exact comma-separated list in `reports` (empty by default). The database selects only committed bindings in the current tenant. Pausing an interval preserves identity, while replacing it creates a fresh ID even at the same frequency. A preview grants nothing.

The engine reads the list again under the mutation lock shared with activation and removal. The Rattle `skill_impact` predicate permits an identical save or a match with the reviewed set. PostgreSQL preserves identical skill writes and revokes grants atomically on an actual change. The proof covers the decision given those facts. The SQL selection, lock discipline and browser warning are exercised in [database](../tests/receipts/skill-reports.sql), [timer](../tests/receipts/skill-timer.mjs) and [browser](../tests/integration/skill-reports.mjs) tests.

### Editing a single occurrence

Workspace edits and source patch proposals share the same literal search in [store.rt](../src/store.rt). The `unique_edit` contract accepts exactly those inputs with a nonzero excerpt length and two present, equal offsets. The runtime supplies the first and last UTF-8 byte offsets. This catches overlapping occurrences such as `aa` in `aaa`. Counting disjoint matches would miss the second position. The contract covers the decision given those search results. The integration suite checks search behavior and file contents, including failed writes. Exporting a saved patch also checks the source again.

When read access is enabled, Hex checks a file change before asking for one-time approval. Ambiguous changes and attempts to create an existing file fail before the prompt. After approval, Hex resolves the path again, compares the full content of an edited file with the snapshot and rechecks that a new file is still absent. The final filesystem operation is separate from the comparison. A concurrent external writer is still possible between the recheck and rename.

For a native chat with write access and both read and edit enabled, an explicit in-place JSON request omits `write`, `sum_csv` and `select_csv` from both the function list and the dispatch check. This prevents creation attempts and unrelated table calls from consuming the readback budget. The heuristic looks for one distinct JSON path and whole words indicating an in-place edit in English or Russian. A second named file or an explicit request for a backup keeps the regular tool list. In approval mode, a new copy and a replacement each need their own approval. Declining the edit keeps an already approved copy. It skips explicit CSV requests, scoped INI edits and device control. It does not validate a JSON schema, guarantee a correct replacement or bypass edit approvals.

### Scoped INI changes

When a prompt names an INI file and a bracketed section, the model cannot use a generic literal edit in that turn. With a single target and both read and edit enabled, an administrator can use `set_ini(path, section, key, value)`. The engine binds the file and section to the current user request. A prior complete read supplies the document. The exact key and new value must appear as whole tokens in that request. This check limits what an observation can supply. It cannot infer whether a token is the right value or whether the user meant to make a change. Use **Ask** to review intent.

[The parser](../src/ini.rt) walks a simple line-oriented INI subset and counts matching names, including ASCII case variants when looking for duplicates. Names must match exactly. It splices one scalar between the original byte slices, then locates the value again. The [Rattle gate](../gate/src/lib.rt) proves that `setting_range` requires one section and key and a nonempty interval after the start of the section body ending no later than its boundary. The `setting_change` contract requires the prefix and suffix comparisons, selected value match and actual change to succeed. The parser, supplied offsets, comparisons and filesystem behavior are tested separately.

Ratchet creates the approval and action record from the selected target and observed old value. The ordinary edit permission and stale review checks apply, including a comparison with the full read before asking. An approved edit still has the external writer race described above. The editor does not implement dialect-specific interpolation or continuation semantics.

### Tool calls and table arithmetic

The `model_call` contract in [the gate](../gate/src/lib.rt) requires the requested tool to be offered in this turn. Native mode also requires a structured invocation. The parser and the code constructing the list of tools supply these flags. Runtime permission checks still apply.

[CSV queries](../src/csv.rt) use the tenant's read permission and parse the complete local file before returning an answer. The engine can supply a column type summary for a small table already visible to the model. For a table it can label, it also highlights up to six whole words from the request that occur as exact cells in a single column. These hints come from untrusted data and cannot change a query. If an equality filter misses every row, it can report a column that actually contains the value. The model must issue a new call to change the filter. A direct sum over zero matching rows returns zero.

Explicit CSV requests and staged exports describe the full numeric comparison syntax. Other prompts keep the earlier table guidance. This distinction affects model instructions only. Both command paths use the same parser and Rattle contracts, with identical permission checks.

The `csv_step` contract covers one addition or skipped row and rejects unsigned overflow. The `csv_range` contract checks both inclusive bounds. The `csv_strict` contract specifies each direction and excludes equality. Comparing the two unsigned operands directly avoids underflow at zero and overflow at the machine maximum. These proofs depend on the parsed numbers and the selection flag. They do not establish that the parser, filter choice or final prose correctly represents a user's request. [Integration tests](../tests/integration.mjs) exercise complete inputs, exact results and denial paths.

### Saving a column as a new file

For a narrow class of native chat requests, [the export plan](../src/export.rt) restricts the available functions after each successful step. The user must name one CSV, a destination to create and optionally a text or Markdown rule file. The request must specify a comma-separated result. Recognition only restricts an existing administrator turn with file read and write permissions. It never grants access. Ambiguous requests use the regular agent loop.

| Evidence so far | Function offered next | Check |
| --- | --- | --- |
| Missing inputs | `read` | Read the named table and optional rule in full |
| Inputs available | `select_csv` | Query the same table snapshot with model-supplied arguments |
| Nonempty selection | `write` | Match the destination and selection bytes. Check that the input files are unchanged |
| Successful write | `read` | Compare the content of the new file with the selection |
| Matching readback | None | Request a final response with tools disabled |

Each call must come through the native interface. After the input reads, a single-value enum in each function schema names the expected path. Only the request supplies these names. Table and policy contents stay in tool observations. The engine rejects an out-of-order function even when the provider ignores its schema. A change to an input while the administrator reviews a write invalidates the plan. These checks are snapshots. They cannot exclude a concurrent edit after the last check. An empty selection or a failed call cannot authorize an export. An early final answer, even a confident success claim, becomes an incomplete status if the file was never verified.

In Ask mode, an export write preview includes a separate `selection` object with the table, optional rule filename, projected column and actual filter. The engine captures it only after a successful nonempty selection. It takes both paths from the bound plan and both query fields from the executed action. The write action cannot supply that object. The same permission decision and post-approval snapshot checks apply. The client displays the literal query and explains explicit comparisons locally. A bare cell value has no unambiguous column without the table, so the client keeps it verbatim.

After a verified export the last model turn uses only the system guidance, the original user request and the actual read call and matching tool result. The complete observation remains in the chat journal. For a narrow explicit completion request such as `Confirm when done.`, the tool result reports the successful write, its destination, the matching read and the verified UTF-8 byte count. Without the write status a model seeing only the last read denied having saved the file in both dispatch trials. A filename alone can omit the requested status. The system message illustrates a complete confirmation with file and byte-count placeholders. Only the tool result supplies their actual values. The engine does not fill in an answer on the model’s behalf. This avoids repeating the selected rows in the final request. Earlier tool calls still require that data. For an explicit values-only reply the last tool result retains the selected bytes without the confirmation hint. For a dedicated byte-count request the last tool result carries only the decimal length. Other requests retain the regular readback exchange. The provider still generates the answer. No tool is available on this turn.

The `export_summary` contract requires a successful write, a confirmation request, no competing literal reply, and a verified byte count equal to the nonempty selection within the 8 KiB cap. A missing or mismatched readback cannot authorize a summary. The proof covers the decision on parsed flags and the recorded size. It cannot establish that free-form instructions were interpreted correctly or that the model worded its reply accurately.

A request such as `Output just the number of bytes.` or `Answer with the file size in bytes as an integer.` selects count mode only after verified readback. A bare mention of bytes, an input file size, an additional confirmation directive or an explicit values request does not select this mode. The same `export_summary` gate checks the saved state, request flags and matching length before the final exchange. The engine parses the normal provider reply after transport trimming and checks its decimal spelling. The `export_count` contract requires that spelling check and equality of the reported, selected and read-back byte counts in the allowed range. On a mismatch Hex keeps the genuine receipt and reports an incomplete answer. It never substitutes the expected answer for the provider's text.

The Rattle contracts `export_copy` and `export_verified` require the corresponding comparisons to hold and exclude empty results. The byte counts for selection and readback must be equal and between 1 and 8,192 inclusive. After reading the saved bytes the engine compares both input files against their original snapshots a final time. The readback gate requires this freshness flag as well. A late edit prevents a receipt but leaves the saved output and any intervening changes intact. The engine supplies the equality tests and performs the file I/O. A model can still ask for a wrong filter. [Tests with a local provider](../tests/muse.mjs) cover action order, permissions, rejected changes, mismatched contents, and final replies. The UI shows an exact match only when the stored selection, write, byte count and same-path readback agree.

A successful staged export appends one `export_receipt` event to the session immediately after the read observation. Its content is JSON with the relative `path` and UTF-8 `bytes`. The message stays out of model context. A later model failure does not erase an earlier readback. It still counts as a failed reply. No receipt is emitted when the file changes before the read or approval is refused.

For the standalone card the client checks this event against the adjacent selection, write and read observations, including the active workspace root. A truncated history or a malformed event cannot supply missing steps. Earlier chats retain their inline evidence in the query details. The card records a past comparison. It grants no capability to open a file, and it cannot vouch for the filter or the file's current contents.

### Checking a two-sided numeric rule

For a staged CSV export with a single-line rule, [the interval parser](../src/interval.rt) recognizes a narrow English form ending in a column name, `is` and two limits joined by `and`. For instance, `Load a bin if units is greater than 9 and at most 32.` gives the hint `units>9,units<=32`. The column must match a unique numeric header. Use a bare condition or a supported positive selection verb with a single `if`, `when` or `where` clause. An exclusion such as `Skip bins when` reverses the intended set, so the parser skips it. Unknown verbs, ambiguous headers, extra clauses and non-integer measures also fall back to the ordinary workflow. The rule is untrusted input. A hint only describes conditions and cannot create a tool call or grant a permission.

The model still supplies the table, output column and complete filter. Hex intersects comparisons on the named column and checks both endpoints before accepting the selection. The Rattle contracts for `first_integer` and `last_integer` cover inclusive and exclusive limits, including open boundaries at zero and the largest unsigned integer. `same_interval` requires a nonempty range and exact agreement on both normalized ends. For integers, `units>=10,units<33` describes the same interval as the example. A wider filter fails even on a table with no rows at the extra limit. A failed call cannot advance the export to a write.

A second form combines an exact category and one numeric limit. For example, `Ship a bin only if zone is east and units is at least 10.` accepts `units>9,zone=east`. Either condition may come first in the text or the query. The category is a single literal of up to 48 ASCII letters, digits, hyphens or underscores, with at least one letter. Its original spelling must occur in that column. The single-threshold form requires exactly two predicates. The `csv_pair` contract requires distinct column bindings, the same literal and the same normalized range. A different column, extra restriction or missing predicate fails even if today's rows happen to match. The recognizer only describes the filter in an observation. No data from the rule enters a function schema.

A category can also accompany both numeric limits. For example, `Ship a bin only if zone is east and units is at least 10 and less than 32.` accepts `units<=31,zone=east,units>9`. The label may precede or follow the range, and either limit can come first. Hex requires one exact label, one lower bound and one upper bound. Repeating an upper bound cannot replace an explicit lower bound of zero. It checks the complete intersection with `same_interval` and checks the label against each measurement with `csv_pair`. A partial query cannot authorize a later write or earn a receipt.

The contracts apply to parsed endpoints and supplied comparisons. They do not prove that arbitrary natural language was interpreted correctly or that extra conditions on other columns are appropriate. Direct CSV commands and policies outside this narrow grammar keep their existing behavior.

## Trust boundaries

- **People.** A tenant shares chats, files, tools and knowledge. Viewers can read, operators can also run read-only tasks, and administrators can change settings. The default administrator provisions tenants. Role changes revoke sessions. A request already in progress may finish.
- **Credentials.** PostgreSQL handles password checks, session records and provider settings. The encryption key lives outside the database. Use `RATCHET_SECURE_COOKIE=1` behind HTTPS. Keep the default local listener private.
- **Files.** A workspace is a tenant-specific mount. [project.rt](../src/project.rt) restricts the optional project service to listing names and applying reviewed moves. It checks paths and recalculates the plan before moving. A batch is not atomic.
- **Devices.** [computer.rt](../src/computer.rt) sends approved commands to a foreground adapter over standard I/O. The adapter exposes element IDs. The model sees the selected interface text. The chat records a status in place of its raw screen observation.
- **Providers.** A provider may receive notes, tools, selected source files and conversation context. Configure a trusted external plugin using `RATCHET_PLUGIN_URL` and `RATCHET_PLUGIN_DESCRIPTION`. Enabling it allows approved HTTP POST requests carrying an `input` string.
- **Availability.** Temporary locks, pending approvals and cancellation signals live in memory. Restarting does not resume a partially executed action. Recheck effects before retrying. Keep one engine replica until scheduling and locking are coordinated across replicas.

## Reusable Rattle tools

[Local chat tools](CHAT_TOOLS.md) use a closed [rule compiler](../src/recipe.rt) for text limits, whole duration conversions and [whole packs](PACKING.md). The server parses the complete request before tool selection. Each rule has a separate independent result check. The same runner, approval, storage and executable checks apply on this path.

[custom.rt](../src/custom.rt) asks the model for a named `fn transform(input: &str) -> String` and an example. The runner compiles the source and executes the example before the server stores a draft in chat. Activation requires an administrator and the current chat token. The engine retrieves the stored source, repeats the sample and checks its output before saving the tool under `custom/<name>` in the tenant database.

For installed tools, `toolSource` reads the stored program for an administrator. Both `verifyTool` and `previewTool` compare it with the inspected source again. A mismatch fails before dispatch. Verification returns the runner's digest without running the transform. A preview also returns output for a fresh input.

The runner receives input as data over its standard I/O protocol. [hex.rt](../src/hex.rt) accepts only the `input` and `post` operations for a transform. The model can request an installed tool through `run_tool`, while `/use` executes it directly. A custom tool grants no additional host permissions.

## Scheduled code

[plans.rt](../src/plans.rt) stores a checked draft in chat. The administrator must confirm its current token. [jobs.rt](../src/jobs.rt) checks submitted scripts again and reserves the next due time before a scheduled run. The job chat records results and failures. Repeated failures do not trigger immediate catch-up loops.

[hex.rt](../src/hex.rt) wraps the script with an entry point and connects to the [runner](../runtime/runner). The Go adapter starts separate compiler and program processes with isolated roots, restricted system calls and time limits. It receives no application mounts, provider credentials or Docker socket. Its container requires SYS_CHROOT. The [verification steps](#how-hex-verifies-generated-programs) apply to previews, manual runs and scheduled runs. Script output is untrusted. Ratchet validates SDK operations against current permissions, then performs any final model call after execution. Keep the runner network private.

## Persistent state

The engine calls [db.rt](../src/db.rt) over HTTP. Compose provisions separate PostgreSQL 16 and PostgREST services. An external adapter can use `RATCHET_DB_URL` and `RATCHET_DB_TOKEN`. It must implement the [RPC contract](../deploy/postgres/init.sql), including auth, statistics and atomic evaluation. A PostgreSQL connection string belongs in the database gateway configuration. PostgreSQL is the tested backend.

A request such as `{"op":"get","ns":"default","k":"memory","v":""}` returns `{"value":"..."}`. The current state lives in objects and history in events. The browser requests up to 256 recent events per chat within 4 MiB. Usage records survive chat deletion without storing the prompt.

`memory-state` returns the text and revision. `memory-save` and `memory-restore` compare the current revision to `k` before using the replacement text or snapshot ID in `v`. A stale request returns `stale`. Writes through `put` also preserve the previous contents. A single transaction trims the journal to 12 snapshots. Only administrators can fetch or clear the history. Retrieval uses current notes.

### Task revisions

Stop old workers before upgrading the database and engine together. With Compose, stop the engine with `docker compose stop engine` and then run `./ratchet up`. When using `RATCHET_DB_URL`, upgrade the external adapter separately.

New tasks save `phaseUsage` in plan order. A [reservation](../src/tasks/budget.rt) updates both the total and the originating phase before dispatch. A measured reply updates the same two counters. Each update uses one conditional task write. On older records the entire array can be absent, including after a resume.

The [Rattle rule](../gate/src/tasks.rt) `task_usage` bounds attempts, measurements and reported tokens for one row. A saved report needs a reservation and a phase that cannot run yet cannot spend one. The engine checks eligibility against the saved dependencies, reconciles every column with the total and checks development roles. The [accounting tests](../tests/task_usage.py) exercise lost replies, parallel workers, retries, incomplete measurements and corrupted checkpoints.

In `task-write`, the key is the expected revision and the value is the complete replacement task. An empty key allows insertion only into an empty slot. An empty value deletes only the matching revision. Every replacement carries a fresh 32-character lowercase hexadecimal revision. For older records without a revision, the stored run ID serves as the first expected revision. The engine keeps the revision out of chat and public status responses.

The database compares and writes atomically within one tenant. It returns `saved` on success or `stale` on conflict. Generic `put`, `append` and `delete` cannot change the task. Ordinary chat appends, model requests and the initial insert into an empty slot have separate lifetimes. Keep one engine per namespace.

An administrator may set `autoResume: 1` on `taskStart`. The [Rattle startup scan](../src/tasks/restart.rt) retries tenant discovery up to five times before processing any tenant. It ignores invalid and duplicate tenant names. A database HTTP 503 on the initial checkpoint read permits one more read before parsing or taking any tenant lock. The first successful read pins the candidate. A later database failure ends that admission attempt.

The scanner tracks manual launches per tenant until the startup queue drains. The engine records each one under the tenant control lock immediately before writing the claim. Even if the database loses its reply, the current scanner must stand down. A request rejected before the write leaves the scanner free to proceed. The [Rattle rule](../gate/src/tasks.rt) checks the snapshot match and manual launch flag. [Engine tests](../tests/task_boot_overlap.py) check how the scanner obtains those facts.

A future observation can restore its timer immediately. For work due now, a busy workspace puts the tenant, run, chat, revision and owner identifiers in the queue. File access errors require operator attention. Other tenants can start immediately. A per-tenant lock keeps Stop available while queued. The scanner waits up to an hour, checking at one-second intervals without holding control, owner or workspace locks between attempts. The worker uses the same [Rattle wait rule](../gate/src/tasks.rt) between phases. A worker without automatic recovery waits up to a minute.

Per-tenant file locks expose `waitingForWorkspace: 1` to chat only while the process is waiting. The flag is transient and cannot authorize a restart. Each queued check rereads the task under the control and owner locks before trying the workspace again. A stop or replacement retires the waiter even when the workspace remains busy. Status and Stop recognize the live tenant marker only when its revision, run, owner and chat match. A marker left on disk after process exit has no effect. Eligible workers claim a fresh `resumeOwner` through `task-write` before launch. The worker checks its claim before starting another phase. Losing a write acknowledgement never triggers a retry. The ordinary status endpoint has no authority to launch a worker.

The private `resumeConfig` combines the public provider configuration, a random revision that changes on each settings save and a digest of the HTTP endpoint. External database adapters must implement `task-route` for HTTP providers. Return the lowercase SHA-256 digest of the UTF-8 bytes in `v` without storing or logging the URL. The task record contains neither a credential nor the URL. This comparison cannot identify a changed upstream behind the same URL or the account behind a new Codex pairing. Keep the host, provider routing and paired account trusted.

A [worker contact](../src/tasks/contact.rt) captures the settings revision, public profile and, for Codex, the live pairing. The worker checks this profile before each phase that needs a model. Each reservation checks the exact settings and route the HTTP layer will use. The [Rattle rule](../gate/src/tasks.rt) requires an unchanged profile and a matching host for Codex. The pairing stays in memory. An opted-in startup can bind once to a new host after a restart. A second binding requires a new worker admission. The [bridge tests](../tests/codex_bridge.py) replace a host between a read and its next call, and between two phases after startup.

The startup lock keeps the Stop control available while the engine lists tenants. A waiting worker holds its owner lock and checks for cancellation without reserving a model call or keeping the workspace locked. The public task includes `waitingForCodex: 1` while it waits.

An opted-in worker running a phase alone includes `taskAttempt` on its user message. This correlates the message with the answer's existing `attempt` field. It grants no permissions. The [receipt reader](../src/tasks/receipts.rt) checks the stored chat for a single ordered exchange that matches the original run, phase, phase count, user text and attempt. Tool events can appear between the two messages. Missing history, a second match or an intervening user or assistant turn prevents automatic recovery.

The `task_single` contract requires a bound, active solo attempt, a charged call and ordered timestamps. The engine separately checks the original observation deadline, connection, consent and revision. It uses the report time when it reconstructs the plan, evidence and next deadline. A conditional `task-write` records the recovered boundary before normal admission. A saved final answer can close the task without claiming another worker. A chat message can never stand in for review approval.

With paired investigations, a second worker can finish before the first. The [Rattle scheduler](../src/tasks/parallel.rt) saves its report and ordered tool events inside the private task record with `task-write`. They stay there until all preceding phases have published. A crashed worker without a saved result consumes its spent attempts but earns no checkpoint.

Both workers can finish before the thread joining them saves progress. The second report carries the pair's private attempt ID in `held.attempt`. For an opted-in running task, [startup](../src/tasks/restart.rt) locks the tenant and task owner, checks the original revision, settings and chat, and looks for exactly one primary reply matching the run, attempt and completed count. The Rattle rule `task_joined` decides whether those facts permit closing the pair. A conditional `task-write` records the primary checkpoint and clears the active attempt while keeping the second report private.

The resulting idle checkpoint goes through the normal `task_restart` checks. A failed write or lost acknowledgement ends this startup attempt. Status polling cannot finish the pair while the scanner is considering it. Stop can preserve the primary report and cancel continuation. Legacy records without `held.attempt` keep manual recovery.

External adapters supporting paired phases must also implement `task-publish`. The key is the expected task revision. The value contains one compact JSON object per line, each terminated by LF. The first line holds the replacement task. The next lines hold the phase header, zero or more tool events and the assistant reply. Check the revision, run, phase and saved report against the stored task. In a single transaction, append each chat event to that task's session in order and replace the checkpoint. Return `saved` on success. A stale revision must return `stale` without appending anything. This keeps a lost acknowledgement from producing a duplicate tool history.

### Final answer review

Set `review: 1` on `taskStart` to reserve a separate review of the final phase. The [Rattle worker](../src/tasks/review.rt) saves its draft in the tenant task record and starts a fresh, tool-free review. The reviewer gets the goal, the saved evidence excerpts and the entire current draft. A correction also gets the reviewer's objection. Neither the earlier draft nor the objection goes into the second review. An oversized request fails before dispatch.

The public task status exposes `reviewState`, `repairs`, an optional `reviewNote` and an opaque `reviewKey`. Include the current key when resuming or replacing a paused reviewed task. A later review can invalidate that choice even though the published phase count stays the same. The key identifies a checkpoint. Authorization still requires the tenant administrator.

| State | Next operation |
| --- | --- |
| `requested` | Gather evidence, then save an unpublished draft. |
| `checking` | Require an exact `PASS` or `REVISE` line followed by one line of rationale up to 512 UTF-8 bytes. |
| `repairing` | Generate a changed answer and return to `checking` with `repairs: 1`. |
| `approved` | Publish the approved draft once. This step uses no model attempts. |
| `rejected` | Keep the final answer out of chat. The run cannot resume. |

External adapters must implement `task-finish` for reviewed tasks. It uses the revision and line format of `task-publish` with exactly three records. Validate the final checkpoint, phase header and assistant reply against the locked, inactive worker's approved draft. Preserve the review decision, usage and prior evidence. Append both events and replace the task in one transaction, removing `reviewDraft`. Return `saved` on commit and `stale` on any later delivery with the old revision. The engine can resume from saved approval even with no attempts left.

The [contracts](../gate/src/tasks.rt) constrain when the engine can request a correction or publish an approved draft. The reviewer is a separate call to the configured model and can miss errors. The model's judgment and the database transaction have their own tests outside the Rattle proof.

### Source checks in development missions

Only the [development worker](../src/tasks/mission.rt) validates a final draft as a set of literal source edits. The host passes `checkEdits: 1` with the prompt over stdin. The worker checks the original files in the scoped read-only workspace. The [range contract](../gate/src/tasks.rt) allows disjoint, nonempty byte ranges in either order. The [matcher](../src/tasks/patch.rt) supplies the offsets, validates the combined file in memory and quotes adjacent text for the reviewer. A mismatch spends no reviewer call. The same one-correction limit applies to a local error and a model objection.

The worker uses the database's `task-route` digest operation on a JSON array containing the exact draft, ordered locations and source excerpts. Only the digest enters the private `missionSource` field. Before returning a receipt, the engine repeats the check on the published report and compares digests. The [host](../runtime/develop/develop.py) checks the selected copies against the pinned Git revision, recomputes each match independently and still requires its own checkout checks. The [scripted development tests](../tests/develop_mission.py) cover an altered replacement that keeps the same location, a rejected correction and matching across Unicode boundaries.

## Improving behavior

Feedback drafts a rule and example for review. The separate [evaluation loop](../src/evolve.rt) compares instructions on saved examples, checks regressions across repeated runs and records the decision. At least one specific case must fail both baseline runs and pass both candidate runs. Any baseline pass must survive both candidate runs. The decision records the number of reproducible gains in `repeat.confirmed`. Holdouts participate in evaluation but stay out of the optimizer prompt. [changes.rt](../src/changes.rt) creates reviewable source replacements. Installation remains a separate human step.

Each [negative gate test](../tests/gate.sh) must change exactly one line inside the named implementation. The [mutation check](../tests/gate-mutation.sh) compares the temporary source to the original before any proof. It rejects changes to a signature, specification or another function, including substitutions that hit both an expression and its postcondition. Gate functions place their outer braces alone in column one. The fast repository checks validate every transformation and exercise invalid edits without invoking the compiler. Only the offline proof suite checks that Rattle reports open goals in the intended function.

The contracts in [gate](../gate/src/lib.rt) specify decisions over counts and booleans. They do not prove the correctness of inputs, authorization plumbing, sandbox isolation or model behavior. See [development](DEVELOPMENT.md) for the actual test commands.

## Design references

Ratchet adapts ideas about knowledge history, context compaction and forced finalization from the [pinned reference implementation](../tests/live/reference.json). See `knowledge_versions.py`, `context_compaction.py` and `loop_forced_finalization.py` at revision `6c21473`.


### Selecting the output field

For an explicit English output phrase such as `containing only matching part codes, comma-separated`, Hex checks whether the last noun names one header in the table it just read. It matches the exact name or a simple final plural `s`, ignoring letter case. A collision between `code` and `codes`, multiple fields or an unknown name leaves the column open. No arbitrary cell can enter the schema.

A bound selection advertises the exact header spelling as a single allowed value. A provider can ignore that hint. After checking the input snapshot, the query parser resolves the submitted column to its actual index. The Rattle contract `csv_projection` requires an in-bounds index equal to the requested index whenever one was resolved. This check precedes filtering, saving and readback. The proof covers the index comparison. The restricted language parser and the interpretation of unresolved phrases remain separate assumptions.
