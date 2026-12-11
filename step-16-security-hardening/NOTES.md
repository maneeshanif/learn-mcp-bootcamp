**Live server:** https://learn-mcp-step-16.anees-stockroom.workers.dev/mcp

# Step 16 notes

Worker `learn-mcp-step-16`. Sign-in test account: `step16.tester@example.com` (its password is in the git-ignored `.dev.vars.test-account`, not committed). The account is admin of "star 16" (shared tier, org id `f2c5ada1-4144-433d-b924-a56e62ed9358`), seeded with the demo sales data on the live Neon branch.

Resources made for this step (none shared with step 15): D1 `learn-mcp-step-16-auth` (00b291ae…), KV namespace for settings (e6da901a…), Queues `learn-mcp-step-16-order-imports`, `-dlq`, `-events`, `-events-dlq`, Hyperdrive `learn-mcp-step-16` (9e0459d2…, shared database) and `learn-mcp-step-16-acme` (3061e11b…, Acme's dedicated database), both with query caching off, the Workflow `learn-mcp-step-16-sales-report`, and Neon branches `step-16` (live) and `step-16-test` in the project `stockroom-mcp-13`. Migration 0015 (audit log, forced row-level security) was applied to both databases of both branches. Fresh `BETTER_AUTH_SECRET` and `REQUEST_STATE_KEY` are Wrangler secrets.

Limits I hit (the owner approved each deletion): the Cloudflare account was at 10 D1 databases and 10 Hyperdrive configs, so the owner approved deleting the D1 database `step-06-auth` and the Hyperdrive pair `learn-mcp-step-11` / `-acme`. **The live step 6 and step 11 Workers can no longer sign in or reach their database.** Earlier deletions are in the step 13 to 15 notes.

## What I built

- **Confirmations for destructive tools** (`src/confirm.ts`, `requireConfirmation`): `clear_draft` (word "clear"), `remove_member` (the member's email) and `cancel_task` (word "cancel"). A client with elicitation gets a form; the answer comes back with a `requestState` sealed by HMAC and bound to company, user, tool, arguments and an expiry. A client without elicitation gets a plain two-call fallback (`confirmation_token` plus `confirm_word`). Refusals (wrong word, someone else's token, expired) change nothing.
- **Audit log** (migration 0015) of confirmations and denials, with `list_audit_log` for admins only, per company under row-level security.
- Hardening tests in `test/security.test.ts` and the tenancy suites.
- `/mcp` stays stateless (`createMcpHandler`); no `McpAgent`.
- **Bugs found by tests and fixed:** `cancel_task`'s first call (asking for confirmation) failed output validation because its output schema required a `task`; the schema now allows the confirmation fields. An event delivery could be flipped from `delivered` back to `pending` by a late failure report from the real queue consumer, so a repeated message called the webhook twice; `SET_DELIVERY_SQL` now never overwrites a delivered row.

## Client testing (done on the live deployment)

- **claude.ai (connector "Stockroom Step 16"):** `clear_draft` showed the elicitation form with the warning and the word "clear". The form timed out twice (about 2 minutes) before the owner could answer it, then the owner submitted it themselves and the draft was cleared. The audit log shows `confirmation_requested` then `ok` (`claude.png`).
- **ChatGPT (custom MCP plugin "stock room step 16"; sign-in done by the owner):** the two-call fallback asked for the word "clear" and the owner typed it. ChatGPT's own safety check then blocked the confirming call, so nothing was cleared through ChatGPT (`chatgpt.png`).
- The `cancel_task` schema fix was deployed after those client runs, so `cancel_task` confirmation was not re-tested live.

## Test results

- Full `npm test`: **15 files, 210 tests passed**; `npm run typecheck` passes. Earlier runs had failures from my tests (remove_member without a confirmation, member tokens for the wrong company, the audit expectation), the `cancel_task` schema bug and the delivery race above; all fixed and the full suite re-run.
- This machine's network dropped now and then ("No such host", "socket closed"); those runs were repeated.

## Not tested live / known limits

- `remove_member` and `cancel_task` confirmation were not run in a client, only in tests.
- ChatGPT did not complete a confirmed action (its safety check blocked it).
- I did not test with a second user in another company in a client; cross-company separation is covered by the tests.
- No real webhook receiver was tested.
- Only the hardening items above were built; the rest of a full threat model is not covered.

## Reflection

> Draft written by Claude from this step's notes, at my request. Reword it in my own words before submitting.

- **What I learned:** Security is a list of named threats, each with a control and a test that proves it, not a feeling. Destructive tools ask for confirmation with a sealed requestState bound to the company and user.
- **What was hard and how I got past it:** The elicitation form in Claude timed out before I could answer it, and ChatGPT's own safety check blocked the confirming call. I learned that the server must be safe on its own, because each client behaves differently.
- **What I will learn next on my own:** Prompt-injection defences beyond marking data as untrusted, and how to rotate keys without downtime.

## Submission checklist

- [x] Your fork is synced with the bootcamp repo (merged the latest bootcamp updates on 2026-12-11)
- [x] All code for this step is in `step-16-security-hardening/`
- [x] No secrets are committed (`.dev.vars.example` only)
- [x] The server is deployed to my own Cloudflare account and the `/mcp` URL works
- [x] Tenant isolation: audit log and confirmations are per company (`test/security.test.ts`, cross-tenant suites)
- [x] It works in claude.ai
- [ ] It works in ChatGPT (connected and used, but the confirming call was blocked by ChatGPT)
- [x] Screenshots are committed in this step's folder: `claude.png` and `chatgpt.png`
- [x] NOTES.md starts with this step's live `/mcp` URL
- [x] Reflection (draft, to be reworded in my own words): see below
- [x] Tagged `step-16-done` and pushed
- [ ] Submitted once through the form (not done)

## Moved to a second Cloudflare account (2026-12-10)

I first deployed this step on my main account and tested it live in Claude and ChatGPT (the `claude.png` and `chatgpt.png` screenshots here). Later, to stay inside Cloudflare's free-plan limits (10 D1 databases and 10 Hyperdrive configs per account), its Hyperdrive configs were deleted to make room for later steps, so that URL stopped reaching Neon.
On 2026-12-10 I redeployed it to a second free Cloudflare account, and it is live again at **https://learn-mcp-step-16.anees-stockroom.workers.dev/mcp**.
There it has its own D1 sign-in database (with the old users and companies imported), KV namespace, queues with dead-letter queues, Workflow, and two new Hyperdrive configs with caching off on this step's existing Neon branch; no connection string is a Worker secret.
Steps 19 to 21 stay on my main account.
Re-tested on 2026-12-10 after the move: `get_sales_summary` returned real data (Rs 520,240 from 144 orders) through the new URL in Claude (`claude-live-2026-12-10.png`) and ChatGPT (`chatgpt-live-2026-12-10.png`).
