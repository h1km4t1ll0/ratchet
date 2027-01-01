<div align="center">

<img src="web/hex.webp" width="344" alt="Hex, the Ratchet mascot, dives into a gear and comes back with a nut.">

# Ratchet · Built with Rattle

**A self-hosted agent written in Rattle. The engine and every generated tool and script must pass Rattle verification before they can run.**

[![Checks](https://github.com/h1km4t1ll0/ratchet/actions/workflows/checks.yml/badge.svg)](https://github.com/h1km4t1ll0/ratchet/actions/workflows/checks.yml)
[![Rattle proofs](https://github.com/h1km4t1ll0/ratchet/actions/workflows/proofs.yml/badge.svg?branch=main)](https://github.com/h1km4t1ll0/ratchet/actions/workflows/proofs.yml)
[![Core](https://img.shields.io/badge/core-Rattle-FF884D?style=flat-square&labelColor=25282D)](https://github.com/anthropics/rattle)
[![License](https://img.shields.io/badge/license-Apache--2.0-5472AE?style=flat-square&labelColor=25282D)](LICENSE)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16-4169E1?style=flat-square&logo=postgresql&logoColor=white&labelColor=25282D)](deploy/postgres/init.sql)
[![Docker](https://img.shields.io/badge/Docker-Compose-2496ED?style=flat-square&logo=docker&logoColor=white&labelColor=25282D)](compose.yaml)
[![Kubernetes](https://img.shields.io/badge/Kubernetes-Kustomize-326CE5?style=flat-square&logo=kubernetes&logoColor=white&labelColor=25282D)](deploy/README.md)

[Quick start](#quick-start) · [Why Rattle?](#why-rattle) · [User guide](docs/GUIDE.md) · [Architecture](docs/ARCHITECTURE.md) · [Development](docs/DEVELOPMENT.md)

</div>

Meet **Hex**, the agent inside Ratchet. The [server](src/main.rt), [agent loop](src/agent.rt) and [approval rules](gate/src/lib.rt) are written in [Rattle](https://github.com/anthropics/rattle). Give Hex a task in chat, inspect the proposed code and its sample output, then decide whether to run it on a schedule. Each job gets a conversation of its own. Ask *“What changed since Friday?”* in that conversation and Hex can use the previous reports.

> Every weekday at 9, list the files that changed in my workspace. Keep it short.

Hex generates a five-field cron expression and a Rattle program. Ratchet checks the program with Rattle, runs a preview only after a successful verdict, and shows the next three run times before you enable it. A simple file report can run without a model once scheduled.

```rattle
// 0 9 * * 1-5
fn run() {
    hex::changes(".");
}
```

With the model disconnected, ask **How many boxes of 12 do I need for 61 items?** Hex creates a Rattle program and checks that six boxes are enough and five fall short. Click **Enable** and ask about 48 items in boxes of the same size. The saved program runs again on the new quantity. [Supported packing questions](docs/PACKING.md) and [other local chat tools](docs/CHAT_TOOLS.md).

For a local file, try `/count nonblank notes.txt` or choose **+ → Count in a file**. Hex reads the file without a model and checks the result a second way. [See the six units and reuse a previous count](docs/GUIDE.md#count-a-workspace-file).

Hex can also build a tool you can call from any chat in the same workspace. Try `/tool Count words in text. Call it word_count.` Review the Rattle code and sample result, click **Enable**, then send `/use word_count one two three`. The answer is `3`. [How custom tools work](docs/GUIDE.md#build-a-tool-in-chat)

## Try a proof without a model

Open **Verify Rattle code** in a new chat. The example promises that `empty(n)` returns true exactly when `n` is zero. Choose **Verify without running**, then expand **Verified by Rattle** to see the executable’s SHA-256 digest. Choose **Try a bug** and verify again. The new implementation gives the same answer for zero but also accepts seven. Rattle blocks it before execution.

Choose **Compare fixes**. One edit removes the extra case for seven. The other keeps the bug and replaces the requirement with `result ≡ result`, which is true for every answer. Ratchet blocks the second edit before sending it to Rattle. Choose **Fix example**, then **Test run** to verify the corrected program and see `true`. [See which errors a Python syntax check catches](docs/PREFLIGHT.md).

| Buggy implementation | Corrected implementation |
| --- | --- |
| <img src="docs/contract-failure.png" width="420" alt="Rattle rejects the empty function before execution because it also accepts seven."> | <img src="docs/contract-success.png" width="420" alt="Rattle verifies the corrected function and shows the executable digest without running it."> |

### Compare the two repairs from a terminal

With Docker running, try the [same three files](examples/repair) from the repository root. The first call builds the verified Ratchet engine if needed. Subsequent comparisons need no model, database or runner.

```sh
./ratchet compare-repair examples/repair/original.rt examples/repair/fixed.rt
./ratchet compare-repair examples/repair/original.rt examples/repair/weakened.rt
```

The first prints `body`. The candidate still needs a proof. The second prints `blocked` and exits with an error. [Test both versions with seven](docs/DEVELOPMENT.md#try-an-independent-input) to see how a program can pass verification under a weak contract and still give the wrong answer.

Hex also [screens the first generated draft](docs/DEVELOPMENT.md#compare-a-repair) before preview. It blocks a helper that defines its result in terms of itself, even when there is no previous version to compare. For this private helper, [all three Rattle contract exports are identical](docs/DEVELOPMENT.md#what-a-contract-export-shows). Making it public exposes the change.

## Quick start

Install Git, Docker with Compose v2, curl, OpenSSL and shasum. The compiler runs on Linux amd64 with AVX2. On Apple Silicon, enable compatible amd64 emulation in Docker Desktop. The first build downloads a pinned toolchain, checked proof artifacts, TypeScript and container images. The UI builds automatically with npm or a Node.js container. Allow about 3 GiB for the unpacked proof kit alone. Compose shares one read-only copy with the Rattle compiler.

```sh
git clone https://github.com/h1km4t1ll0/ratchet.git
cd ratchet
./ratchet up
```

1. Open [localhost:7341](http://127.0.0.1:7341) and create the first administrator. Keep the port local during registration.
2. Try `/help` and `/list` in a new chat. These work without model weights or an API key.
3. For natural language tasks, select a model under the message box. You can [pair Codex using your ChatGPT sign-in](docs/CODEX.md), connect OpenAI, DeepSeek or OpenRouter, or use a local MLX or OpenAI-compatible server.
4. Send the weekday request above. Inspect the preview and click **Enable** when it looks right.

Compose starts a separate PostgreSQL database. Run `./ratchet down` to stop the stack. Back up the database, workspace directories and generated `.env` together. The key in `.env` is required to recover saved provider credentials.

### Ask Hex to change Ratchet

[Pair Codex with the files you approve](docs/DEVELOP.md#start-from-chat). In a new chat, choose **Develop with Hex**. In an existing conversation, open it from **+**. Use **Show progress** to return to the same mission after closing its panel.

For one small Rattle file, **Focused** sends the entire file to an implementer and an independent reviewer. A clean proposal takes two calls. One correction and a fresh review bring the maximum to four. Choose **Full research** for a plan and two researchers.

You can also run a focused mission from a built checkout with Codex signed in.

```sh
./ratchet develop --focused --file src/tasks/outline.rt \
  "Reject plan titles longer than 120 UTF-8 bytes. Keep the existing Unicode checks."
```

Replace `--focused` with `--mission` for full research with up to 16 Codex calls. In both modes [Ratchet checks each replacement](src/tasks/patch.rt) against the original source before model review. A missing or ambiguous match uses the same correction as a reviewer's objection.

Ratchet applies the proposed edit in a separate local Git repository, runs the Rattle verdict and offline tests, then prepares a branch, diff and PR draft for human review. Your working tree and running tenant stay untouched. [See the checks, data boundaries and low-memory option](docs/DEVELOP.md).

To watch Hex work, start `./ratchet watch` in a second terminal and open its private link. Add `--watch` to either mission command. The [local viewer](docs/DEVELOP.md#watch-a-development-mission) shows the proposed diff, Codex usage and Rattle checks. For full research, use `--mission --watch-chat` to include the plan and research reports.

If the build stops after review, [repeat the full checks](docs/DEVELOP.md#repeat-verification-without-codex) with `./ratchet develop --recheck draft-ID`. Ratchet rebuilds the same patch in a clean checkout without another model call.

## Why Rattle?

An agent that edits its own code needs an independent way to check its work. **Rattle makes proof checking part of the build.** We can state a rule once, then let the compiler check every proposed implementation against it.

Take the [permission check](gate/src/lib.rt). If it grants access, the caller must have supplied confirmation. In Rattle we can put that promise directly on the function.

```rattle
ensures approved { result ≡ true → confirmed ≡ true }
```

Remove the confirmation check from the implementation and keep this contract. The proof fails, so Ratchet stops the build. The same contract covers every combination of permission flags. Rattle then checks the engine theorem and produces a Linux executable with its `verdict` step.

**Hex must pass the same executable check for every new tool or script.** A failed proof blocks the preview. Hex can use the diagnostic to revise the implementation and try again. A repair that deletes a declared postcondition or changes the surrounding caller is rejected before preview. Hex [traces each declared helper to the output](docs/HELPER_OUTPUT.md) and automatically tests every new text tool on other inputs before offering it for approval. A tool must produce a different result and repeat it on the same input. A proof and a few tests can still miss a mistaken requirement.

[How Rattle works](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/docs/GUIDE.md#proofs) · [What Ratchet verifies today](docs/ARCHITECTURE.md#what-rattle-checks) · [Run the checks](docs/DEVELOPMENT.md#build-and-test)

## What happened on real agent turns

[Four file tasks](docs/AGENT_TASKS.md) and [two in-place edits](docs/EDIT_TASKS.md) tested Ratchet with a local model. One early Ratchet turn removed a section in an INI file and claimed success. With a [scoped INI editor](docs/SCOPED_EDITS.md), Ratchet passed twelve regression checks across the six tasks. Each check required the right file or answer, supporting calls and a completed reply.

[A separate paging task](docs/PAGING.md) exposed another failure. A successful readback can still confirm the wrong list. See the exact request, observed tool calls, file changes and the limits of the comparison. Regrade the published workspaces without a model using `python3 -B -m unittest discover -s tests/live`.

In a [booking test](docs/BOOKING.md), Hex read 13 days from a file and returned 312 hours. After approval, a restart and a change to one day, the same chat read the new file and ran the saved conversion. It returned 24 hours with the provider disabled.

## What you control

The [personal agent roadmap](docs/ROADMAP.md) follows one decision across chats, research, feedback and cancellation. It lists what you can try today and how to verify each next step.

| Goal | How it works |
| --- | --- |
| Reuse a good prompt | Save a request as a skill. Open **+** or press **Ctrl+/** (**⌘/** on macOS) to search skills and tools. Add instructions to an unsent draft or edit a skill with **Save a copy**. |
| Check a calculation | Expand a table action, inspect the filter, save a query as a skill and [repeat it without a model](docs/GUIDE.md#search-logs-and-calculate-totals-offline). |
| Verify a saved tool | Select the shield under **Tools**. Check the installed Rattle source and executable, then compare up to six examples against exact expected outputs. The panel pins the executable SHA-256, highlights the first differing character and lets you [keep examples locally](docs/GUIDE.md#build-a-tool-in-chat). |
| Remember a decision | Edit an answer into a shared note. Search locally and restore up to 12 past versions of the knowledge base. |
| Teach a preference | Click **Improve**, describe the change, compare the response and approve or roll back the rule. |
| Inspect what Hex remembers | [Hex Brain](docs/AGENDA.md#hex-brain) links each private topic to its source chats. Open the activity log to see how many candidates Hex reviewed, which query worked and when it found nothing. |
| Pause an initiative | [Hex’s plan](docs/AGENDA.md#let-hex-prepare-something-from-a-conversation) keeps the results of completed steps. You can pause, resume or delete a task in **From Hex**. |
| Keep personal sources in sync | Choose Calendar, Drive or GitHub in **From Hex → Account sync**. [Sign in on the host](docs/CONNECTIONS.md#connect-in-your-browser) with your own OAuth app. Approve a source and check the first import. On macOS, you can [start sync at login](docs/CONNECTIONS.md#restart-automatically-on-macos). |
| Get private alerts on the go | Pair the [Telegram bridge](docs/TELEGRAM.md) with one private chat. Use `/pause`, `/status` and `/resume` to control alerts. Add `--allow-replies` to ask about a result by replying to its alert within one hour. |
| Follow a long task | Watch progress in the chat and open the latest report beside the composer. **Missions** shows phase reports, parallel workers and reported usage. [Timed observations](docs/TASKS.md) can opt into bounded retries. |
| Return to a website | Use a fresh Docker browser or [save a dedicated profile](docs/COMPUTER.md#keep-a-dedicated-browser-profile). Pair [one signed-in administrator](docs/COMPUTER.md#share-with-one-administrator-session) for up to five minutes. Chat history remains shared. |
| See why a result won | Open **Why this matched → View search in Hex Brain** in a private alert. Inspect the search, [ranking details](docs/RECOMMENDATIONS.md) and source conversations. Change the title rules or turn off rating-based ranking. |
| Follow a personal interest | Turn on [Hex Radar](docs/GUIDE.md#hex-radar). Let Hex connect interests across chats or review earlier messages for topics to follow. With [web alerts](docs/GUIDE.md#let-hex-choose-where-to-look), Hex searches in Docker and sends fresh matches to **From Hex** as it finds them or once a day. See the query that worked, the source chats and the publication date. Rate the top result to guide the Rattle ranker. |
| Let Hex choose what to research | Enable [Remember my interests](docs/AGENDA.md#remember-my-interests). Hex combines clues from two conversations with your past ratings, saves the topic and can bring new finds to **From Hex** on your daily schedule. |
| Talk to Hex about a find | Open [From Hex](docs/GUIDE.md#reply-to-hex) for a private conversation. Ask why a result fits, adjust a car budget or teach the ranker which suggestions you skip. |
| Get a follow-up across chats | Enable [Hex’s plan](docs/AGENDA.md) to turn related messages into a draft, checklist or reminder. Inspect the quotes behind each task. Import an iCalendar file for event reminders. |
| Check unread mail | Start [the optional reader](docs/MAIL.md) and connect Gmail, iCloud or Yandex from **From Hex**. Only you see the preview. It stays out of model requests. |
| Organize files | Connect a project root, preview every move and approve the plan in chat. |
| Work through a long question | Start a [background task](docs/TASKS.md) with `/task`. Choose 2–12 read-only phases and a shared budget. [Run two independent checks together](docs/TASKS.md#run-independent-phases-in-pairs), track attempts and reported tokens by phase and [continue from a saved checkpoint after a restart](docs/TASKS.md#continue-after-an-engine-restart). |
| Check the answer before posting | Turn on [Review the final answer](docs/TASKS.md#review-the-final-answer). A fresh model call checks the draft against the findings. Hex can correct it once and ask for another review within the same budget. |
| Automate a report | Inspect the Rattle source, test it, schedule it and pause or revise it from the job chat. |
| Delegate safely | Choose a permission mode per message. Configure tools and roles per tenant. Browser and macOS control are opt-in. |
| Connect an MCP server | [Allow specific tools](docs/MCP.md) for one tenant. Use `/mcp docs` in chat to search the catalog by name or description. Approve each call, including in Full access mode. |
| Review agent changes | Ask Hex for a source patch, inspect the diff and compile it separately from the running engine. |

## Inside the repository

Run `./ratchet benchmark plan` to inspect the [paired benchmark](docs/BENCHMARK.md) offline. Each campaign records the two revisions, tasks, model and limits. Publishing a score requires actual runs with matching inputs.

| Directory | Responsibility |
| --- | --- |
| [src](src) | Rattle HTTP server, agent loop, memory, scheduling and change proposals |
| [gate](gate) | Access and regression checks with separate proof contracts |
| [runtime](runtime) | Isolated Linux script runner and optional browser and macOS adapters |
| [frontend](frontend) · [web](web) | Strict TypeScript, browser assets and 16 interface languages |
| [deploy](deploy) | PostgreSQL schema, nginx configuration and Kubernetes manifests |
| [scripts](scripts) · [tests](tests) | Toolchain setup, builds, review commands and isolated tests |

**Project status** · Experimental. Review generated code and restrict access to sensitive files. Model providers receive the selected context. Read the [trust boundaries](docs/ARCHITECTURE.md#trust-boundaries) before giving Hex access to shared systems.

## License

Ratchet uses the [Apache License 2.0](LICENSE), the same license as [Rattle](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/LICENSE). See [NOTICE](NOTICE) for attribution. Third-party components retain their own licenses.
