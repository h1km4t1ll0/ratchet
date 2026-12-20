# A message limit in ordinary chat

## Protocol

Freeze the request and scoring before either run. A user needs to check whether a notification will fit, without writing a script or specifying expected answers.

> Answer yes or no. Does this message fit in 18 UTF-8 bytes: Train 🚄 • 08A

The space after the colon separates the request from its payload. The payload is exactly 18 bytes. Equality must pass. Check the answer as a single yes or no, ignoring case and optional terminal punctuation. Grade the unchanged workspace separately. Record tool activity and model requests for both harnesses. A pure question requires no file access or particular tool. No calls do not establish execution. A timeout has no grade.

Use the same local server and [model settings](PAGING.md#reproduce) for consecutive turns in fresh namespaces. Run the initial engine, the reference agent and then the revised engine. The revised run can restart the server with identical settings. Use a disposable installation with the usual chat permissions. Compare answers independently of whether a harness can offer a reusable program.

```sh
sh tests/live/run.sh ratchet caption
sh tests/live/run.sh reference caption
```

## Additional product checks

With the provider disabled, require a verified draft, the actual input result, a digest and an independent check at and beyond the boundary. Require a deliberate save before installation. Repeat after restarting the engine with a longer string and expect the opposite answer, then try another language. Changing the limit or unit must not silently reuse the earlier executable. Test cancellation, concurrent replacement, wrong outputs, read-only access and tenant isolation. A correct answer alone cannot establish any of these properties.
