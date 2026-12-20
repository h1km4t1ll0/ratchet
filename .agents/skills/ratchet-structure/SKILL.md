---
name: ratchet-structure
description: Use when adding or moving Ratchet engine modules, Hex workflows, browser views, assets or test suites. Keep one owner for each decision and verify the assembled product.
---

# Ratchet structure

Trace a real request first. Identify the owner of the changing state, the decision it makes and the caller that consumes the result. Add a regression for the visible behavior before changing the boundary. Keep each module focused on a decision that can be tested through its public interface.

## Find the owner

- Start in [the agent loop](../../../src/agent.rt) for turn state, budget and stop conditions. Use [prompt construction](../../../src/agent/prompt.rt) for the model's view and [dispatch](../../../src/agent/dispatch.rt) for execution. An advertised capability still needs the execution check.
- Keep the theorem and executable verdict path intact. Exercise rejected implementations as well as successful runs. Run expensive proofs sequentially.
- [The UI entry point](../../../frontend/app.ts) wires screens together. Keep account, route and settings behavior in [app](../../../frontend/app), conversations and skills in [chat](../../../frontend/chat), and proof, plan and schedule handling in [hex](../../../frontend/hex).
- Use a small typed interface. Keep transient state with the owner. After asynchronous work, check the original chat, form, source and proof identity before showing a result or approving an action.
- Group tests by user behavior under their suite directory. Leave setup, ordering and cleanup in the entry point. Pass shared state explicitly and keep existing assertions, failure cases and timeouts.

## Verify the move

1. Keep authored source files at or below 500 lines. Split by responsibility before reaching the limit. Avoid shrinking layout or moving unrelated pieces to a catch-all file.
2. Keep declaration-only interfaces in `.d.ts`. Check relative ES imports, stylesheet order, asset URLs, ConfigMap keys and read-only mounts when a public path changes.
3. Include new files in the Git index before running `node tests/checks.mjs`. It checks module reachability, binding errors, source size and packaging. Run `kubectl kustomize .` for deployment assets.
4. Run `node tests/browser.mjs` for UI changes. Cover desktop, mobile, cancellation and stale responses. Run the relevant isolated engine checks from [development](../../../docs/DEVELOPMENT.md) for runtime changes.
5. Compare the files, actions, receipts and final answers that a user would see. Distinguish deterministic fixtures from live provider runs and report any untested paths.
