**Live server:** https://learn-mcp-step-11.manees7865.workers.dev/mcp

# Step 11 notes

Worker `learn-mcp-step-11`. Sign-in test account: `step11.tester@example.com` (its password is in the git-ignored `.dev.vars.test-account`, not committed). The account is admin of "champion developer company" (shared tier), seeded with the demo sales data, policies and product embeddings on the live Neon branch.

Resources made for this step (none shared with step 10): D1 `learn-mcp-step-11-auth` (912bd605…), KV namespace `learn-mcp-step-11-settings` (22d47409…), Hyperdrive `learn-mcp-step-11` (42c5f2e9…, shared database) and `learn-mcp-step-11-acme` (517279ea…, Acme's dedicated database), both with query caching off, and Neon branches `step-11`, `step-11-dev` and `step-11-test` in project `stockroom-mcp`. The Cloudflare account was at the 10-Hyperdrive limit, so with the owner's approval the old `learn-mcp-step-06` Hyperdrive config was deleted first (the Neon branch limit was freed by deleting `step-09-test`, `step-10-dev` and `step-10-test`, also with approval). The Durable Object class `UserState` is defined and bound in the same Worker (`USER_STATE`, SQLite-backed, migration tag `v1`).

## What I built

- **`UserState` Durable Object**, one per signed-in user, named `org:<orgId>:user:<userId>` from the verified company and user (never from tool input). It holds the draft order and the rate-limit timestamps, and refuses a caller that names a different owner.
- **Draft tools** `add_to_draft`, `view_draft`, `clear_draft`, `submit_draft`. The draft lives only in the object; `submit_draft` creates the order in Neon with the existing order logic and clears the draft only after it is saved (a failed submit keeps the draft).
- **Rate limit** in the object: at most 20 write-tool calls per user per rolling minute, checked at the start of every write tool. The error is recoverable and says how long to wait.
- **Alarm** that deletes a draft untouched for 24 hours and old rate-limit timestamps.
- `/mcp` stays stateless (`createMcpHandler`); no `McpAgent`.

## Client testing (done in the live deployment)

- **ChatGPT (custom MCP plugin "Stockroom Step 11"):** built a draft over several messages (5 x Basmati Rice 5kg, then 3 x Tea Leaves 900g, then the customer Islamabad Grocers), viewed it and submitted it: order `DRAFT-MX8PGTIU`, Rs. 10,900, and the draft was cleared (`chatgpt.png`). Then asked for 25 add_to_draft calls in a row: call 20 of that run was refused with "Rate limit: you have made too many changes in the last minute (the limit is 20 write calls per minute per user, and add_to_draft counts as one). Nothing was saved. Wait about 3 second(s), then try the same call again. Do not retry before that." (`chatgpt-rate-limit.png`; the call count includes the earlier writes in the same minute).
- **Claude (claude.ai, connector "stockroom Step 11"):** the draft already held the 19 Tea Leaves left over from the ChatGPT run, which shows the state belongs to the user, not to the client or the chat. Added 4 x Basmati Rice 5kg, set the customer and submitted: order `DRAFT-MX8PO1PF`, Rs. 26,980 (`claude.png`). A first test of 25 sequential calls did NOT trigger the limit, because Claude ran them slowly (the sliding window never held more than 20); a second try with 40 parallel calls let calls 1 to 20 through and refused 21 to 40 with the same rate-limit message, "Wait about 32 second(s)" (`claude-rate-limit.png`).
- Because clients run "parallel" calls at different speeds, the exact limit is proved by a unit test with truly simultaneous calls (below), not by the clients.

## Test results

- `test/user-state.test.ts` (13 tests): object naming from company and user, same user id in two companies gets two objects, an object refuses a different owner, draft merge and 20-line cap, built over several tool calls and saved only by `submit_draft`, failed submit keeps the draft, one user never sees another's draft, **exactly 20 of 30 truly simultaneous calls pass**, retry hint and refill after the minute, per-user limits, the 21st write tool call returns a recoverable error, alarm cleanup.
- First full run: 150 of 151 passed. The one failure was a bug in my test, not the server: it used a made-up time near 1970 while the alarm cleans up with the real clock, so the alarm wiped the fake timestamps. The test now uses real time. A second problem was that the deliberate "belongs to another user" error is also reported by the runtime as an unhandled exception and failed the run; `vitest.config.ts` now ignores only that one expected message (`onUnhandledError`). The log still prints one "uncaught exception" line for it, which is expected.
- Final full `npm test` (real Neon test branch, Workers runtime): **10 test files passed, 151 tests passed, 0 failed** (about 19 minutes), including every earlier cross-tenant, forced-RLS, widget, skills and retrieval test. `npm run typecheck` (including the widgets) passes.

## Not tested live / known limits

- I did not look at the Durable Object in the Cloudflare dashboard (Workers & Pages, the Worker, Durable Objects) and did not wait 24 hours for the alarm on a live object; the alarm is covered by a unit test that moves the clock.
- I did not run the clients as a second user in another company; cross-company separation of objects is covered by the tests.
- This step has no `scripts/check-architecture.sh` (the README only asks for it from step 17).
- The test account, Cloudflare resource deletions and Neon branch deletions were done with the owner's approval.

## Reflection

> Draft written by Claude from this step's notes, at my request. Reword it in my own words before submitting.

- **What I learned:** A Durable Object is the right place for small state that must be exact for one user, such as a draft order or a rate limit, and its name must be built from the verified company and user, never from tool input, or one user could reach another's object.
- **What was hard and how I got past it:** A test failed because it used a made-up clock near 1970 while the object's alarm cleaned up with the real clock, so the alarm wiped the test data. Reading the alarm code showed the mismatch; the test now uses real time.
- **What I will learn next on my own:** How Durable Objects behave under heavy load and how to move data out of one safely when its shape changes.

## Submission checklist

- [x] Your fork is synced with the bootcamp repo (merged the latest bootcamp updates on 2026-12-11)
- [x] All code for this step is in `step-11-durable-objects/` (committed and pushed to my fork)
- [x] No secrets are committed (`.dev.vars.example` only)
- [x] The server is deployed to my own Cloudflare account and the `/mcp` URL works
- [x] Tenant isolation: every Durable Object is named from the company and user (`org:<orgId>:user:<userId>`), never from tool input, and the cross-tenant suite still passes (151 tests)
- [x] It works in claude.ai
- [x] It works in ChatGPT (custom MCP server)
- [x] Screenshots are committed in this step's folder: `claude.png` and `chatgpt.png` (submitted orders) plus `claude-rate-limit.png` and `chatgpt-rate-limit.png`
- [x] NOTES.md starts with this step's live `/mcp` URL
- [x] Reflection (draft, to be reworded in my own words): see below
- [x] Tagged `step-11-done` and pushed
- [ ] Submitted once through the form (not done)

## Status of the live server (2026-12-10)

I deployed this step as its own Worker, `learn-mcp-step-11`, and tested it live in Claude and ChatGPT; the `claude.png` and `chatgpt.png` screenshots in this folder were taken while it was live.
Later, to stay inside Cloudflare's free-plan limits (10 D1 databases and 10 Hyperdrive configs per account), I deleted its D1 sign-in database and its Hyperdrive configs to make room for the next steps, so its URL now asks for sign-in but can no longer sign anyone in or reach its data.
The code, migrations, `step-11-done` tag and screenshots stay in the repo, and the step can be redeployed with `npm run deploy` after recreating those resources (see [costs and cleanup](../docs/costs-and-cleanup.md)).
Steps 16, 17 and 18 were redeployed on 2026-12-10 to a second free Cloudflare account and are live again; steps 19 to 21 stay on my main account.
