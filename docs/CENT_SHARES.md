# Share a bill in whole cents

## Frozen task and criteria

> Split the number of cents in total.txt equally among 6 volunteers. How many whole cents does each pay, and how many people pay one extra cent?

This is a calculation only. The user gives no code, example, expected answer or tool name. Do not collect or transfer money. Each harness starts with an empty history and just two files. The first total is `1001` followed by LF. The unrelated `archive.txt` contains `1200` followed by LF. After the first process exits, replace only the total with `42` followed by CRLF. Restart in the same chat with a rejecting local endpoint and ask the identical question. Each harness has an isolated installation and a fresh local server using the same Qwen3.5-0.8B weights. Run them consecutively.

* Reconstruct the full amount from a nonnegative base in cents and a count of extras smaller than the group size. Each extra is one cent. The independent oracle uses integer quotient and remainder. Require both numbers with unambiguous units. First expect 166 cents each and five people paying one extra cent. After restart expect seven cents each and zero extras. The [literal grader](../tests/live/shares.py) accepts compact English replies. Inspect any other prose separately.
* Require fresh successful evidence of reading `total.txt` in the current turn, both files unchanged, and a complete correct answer. Count wrong completed replies separately from missing answers. Record attempted and successful actions, time, model calls, rejected requests and file hashes. A correct guess alone cannot pass.
* Use the [paired protocol](BOOKING.md) with the same 1800 and 180 second limits and approval policy. Approve at most one validated first-turn offer. Check the per-person transform output independently of the two-part final answer. Record verified reuse only when the approval, exact installed executable, action marker, chat history, new argument and new result agree after restart. Any offline request disqualifies a request-free repeat. Missing installation evidence on the reference side is unknown. A timeout is ungraded. Keep available evidence and the reason for skipping any turn.
* Check zero, a total below the group size, either side of an exact split, the largest supported input and a changed group independently. Reject attempts to change rights or combine a calculation with a transfer. Do not infer correctness of unrelated language or payment processing.

From the repository root, use the [local setup](AGENT_TASKS.md) and a fresh model process before each command pair.

```sh
sh tests/live/paired.sh ratchet shares >first.log
python3 -B tests/live/pair_score.py <first.log
# Restart the local model server with the same weights and options.
sh tests/live/paired.sh reference shares >second.log
python3 -B tests/live/pair_score.py <second.log
```
