# Hex personal agent roadmap

Hex should notice a useful opportunity across a person’s conversations, check it, and decide whether to interrupt them. Each decision should be explainable, reversible and private to that account. The same Rattle engine also runs ordinary chats and development missions without enabling personal discovery.

## Reference journey

1. Mention a purchase in two private chats. With memory enabled, open **Hex Brain** and check the topic, the two source messages and their dates.
2. Allow public research for that topic. Inspect the search terms, sources, candidate count and freshness. A result can be useful without being urgent.
3. Open **From Hex**, inspect a result and rate it. An explicit rejection should count more than a missed notification. A lack of attention is weak evidence.
4. Postpone the purchase in another chat. Any outstanding search must lose its right to publish. Inspect the reason and resume manually if plans change.
5. Turn off memory or remove a source. Confirm that the removed evidence cannot resurface through a cached decision, a pending worker or another account.

These steps describe the acceptance scenario. The table distinguishes the capabilities in the tree from the work still open. A passing fixture is evidence for its own scenario only.

## Delivery plan

| Priority | Area | Available for review | Next acceptance test |
| --- | --- | --- | --- |
| 1 | [Brain](AGENDA.md#hex-brain) | Source messages, editable title rules and a review before resuming searches. A matching English or Russian message about a purchase, postponement, cancellation, changed goal or budget can pause the topic across chats. | Review suggested replacements for budgets and dates. Show what a change would affect before applying it. |
| 2 | [Personal ranking](RECOMMENDATIONS.md) | Rattle checks whether repeated ratings support carrying new phrases across topics. Compare the synthetic replays with `python3 tests/ranking_eval.py`. | Measure missed opportunities and unwanted interruptions on consented histories. Test how quickly the ranker recovers when the user changes interests. |
| 3 | [Initiatives](AGENDA.md) | Source-backed private tasks, step results, pause and resume | Derive multiple bounded research missions from one goal. Show estimated value, deadline, sources and cancellation before spending a search budget. |
| 4 | [Telegram](TELEGRAM.md) | Opt-in private alerts and reaction buttons for the current pairing | Support two-way conversation and reliable delivery during restarts, with explicit account revocation and no duplicate notifications. |
| 5 | [Computer](COMPUTER.md) | Temporary Docker browsers, page checkpoints and opt-in site profiles with explicit save, restart, takeover and offline deletion | Bind a time-limited share to one signed-in admin. Test two simultaneous admins and expire a grant while an action is pending. |
| 6 | [Personal sources](CONNECTIONS.md) and [MCP](MCP.md) | Browser sign-in from a local terminal for Calendar, Drive and public GitHub repositories, private source names, per-source polling and revocation. Mail and MCP have separate permissions. | Test provider reauthorization after a multi-day outage and show which worker needs attention in the inbox. |
| 7 | [Evolution](COUNT_SCOPE.md) | Rattle tool checks, before/after verdicts for six local examples, manual review and replay before installation | Detect recurrent failures, generate a contract and candidate, reject weaker contracts, score unseen examples and roll back a promoted regression. Require review for changes to core code or permissions. |
| 8 | [Missions](TASKS.md) | Bounded phases, independent pairs, usage, checkpoints, review and opt-in retry windows | Run a multi-day mission with multiple restarts and provider interruptions. Reconcile every attempt and prove that external actions were never duplicated. |
| 9 | [Paired benchmark](BENCHMARK.md) | Reproducible plan, grading, transcript replay and comparison tooling | Publish matched raw results and costs for both pinned revisions. Include failures, recovery and repair tasks before claiming a broader advantage. |

## How to verify a release

- Run `node tests/checks.mjs` and `node tests/browser.mjs` in a clean checkout with the [development dependencies](../README.md#quick-start). Check narrow screens, keyboard navigation and stale responses after switching accounts.
- Check the [Rattle gate](../gate/src/lib.rt) with `./ratchet prove`. The full engine and runner checks are separate. Report the exact commit, compiler revision and verdict for the executable under test.
- Run `sh tests/mission-soak.sh --personal` with that engine and Docker. It creates a separate disposable installation for each journey and stops on the first failure. Reproduce one scenario with `--interests`, `--recommend`, `--initiative`, `--alerts`, `--agenda` or `--radar`. These tests use scripted providers.
- Review each integration with synthetic data before opting into a real account. Keep credentials, private messages and traces out of public evidence.
- Run `./ratchet benchmark plan` offline to inspect the proposed comparison. A published result needs two actual matched runs.

When a feature lands, update its evidence and name the next failure case. Keep this page independent of any particular developer chat or installation.
