**Live server:** https://learn-mcp-step-15.manees7865.workers.dev/mcp

# Step 15 notes

Worker `learn-mcp-step-15`. Sign-in test account: `step15.tester@example.com` (its password is in the git-ignored `.dev.vars.test-account`, not committed). The account is admin of "star 15 company company" (shared tier, org id `ef92065f-b67a-408f-bbf4-7394f7ca372f`), seeded with the demo sales data (16 customers, 13 products, 144 orders) on the live Neon branch.

Resources made for this step (none shared with step 14): D1 `learn-mcp-step-15-auth` (a2c2221f…), KV namespace `learn-mcp-step-15-settings` (6bf5f28d…), Queues `learn-mcp-step-15-order-imports`, `-order-imports-dlq`, `-events` and `-events-dlq`, Hyperdrive `learn-mcp-step-15` (f170806d…, shared database) and `learn-mcp-step-15-acme` (c81f8c61…, Acme's dedicated database), both with query caching off, the Workflow `learn-mcp-step-15-sales-report`, and Neon branches `step-15` (live, from `step-14`) and `step-15-test` in the project `stockroom-mcp-13`. Migration 0014 (events tables, with forced row-level security) was applied to both databases of both branches. A fresh `BETTER_AUTH_SECRET` is a Wrangler secret.

Limits I hit (the owner approved the deletion): the Cloudflare account was at 10 D1 databases and 10 Hyperdrive configs, so the owner approved deleting the D1 database `learn-mcp-step-05-auth` and the Hyperdrive pair `learn-mcp-step-10` / `-acme`. **The live step 5 and step 10 Workers can no longer sign in or reach their database.** Earlier deletions are in the step 13 and 14 notes.

## What I built

- **Two events:** `order.created` (order id and ref, date, total, line count, customer name, never full personal data) and `sales.threshold_reached` (month, total, threshold, the month's first and last day). Each carries a unique `event_id`.
- **Outbox then Queue:** the event row is written in the same transaction as the order, and a relay publishes it to the `events` Queue, so a slow client never blocks `create_order`. Delivery is at least once and the consumer ignores a duplicate (same event id). Repeated failures go to the `events-dlq` dead-letter queue.
- **Subscriptions:** `subscribe_to_events`, `list_event_subscriptions`, `unsubscribe_from_events`. They live in a per-company `CompanyEvents` Durable Object (new migration tag v2). A webhook address is admin only, must be https on a public domain name (no IP address, no internal host, no port, no credentials, no redirects).
- **Threshold:** `set_sales_threshold` (admin only) sets the month's target. It fires once per month, and the last threshold sent is remembered.
- **Fallback:** `list_recent_events` returns the same events (newest first, each with a `next_step` hint and its data) for clients without the Events extension.
- **Tenant isolation and authority at run time:** events, subscriptions and deliveries all carry the company; another company's subscriber is never called; before each delivery the consumer re-checks that the subscriber is still a member (a removed member gets nothing).
- `/mcp` stays stateless (`createMcpHandler`); no `McpAgent`.
- **A fix found while testing in Claude:** the first `list_recent_events` reply carried the event data only in `structuredContent`, so Claude could name the events but not say what they carried. The text now includes the data (`src/event-tools.ts`).

## Client testing (done on the live deployment)

Client support: as of the client matrix, neither Claude nor ChatGPT delivers the Events extension to a server like this one yet (ChatGPT is webhook-only), so both clients used the `list_recent_events` fallback. I did not receive a pushed event in either client.

- **claude.ai (connector "Stockroom Step 15"):** subscribed, set a Rs 100 threshold, created an order for Islamabad Grocers worth Rs 780. Two events appeared: `sales.threshold_reached` (`evt-4e77adc5056f41f1b6ad9387`, December total Rs 780, threshold Rs 100) and `order.created` (`evt-ffb15427fef54659b60d35db`, order EVT-TEST-20261205-01, Rs 780). After the text fix Claude also reported each event's data (`claude.png`).
- **ChatGPT (custom MCP plugin "stock room step 15"; the sign-in and the "Allow" prompt for `create_order` were done by the owner):** listed the two existing events with their data, then created order `EVT-CGPT-1` (Rs 780) and the new `order.created` event `evt-bc76624b94ae46ef8f15cfe5` appeared with its data. The threshold event did not fire again, as designed (once per month) (`chatgpt.png`).

## Test results

- New in this step: `test/events.test.ts` (23 tests: webhook address checks, event definitions, events written with the order, threshold once per month, admin-only threshold and webhook, duplicate delivery ignored, another company never called, removed member gets nothing).
- First full `npm test`: 3 failed, 213 passed of 216. The causes were my tests and missing fixes, not the server: `cancel_task` failed when the Workflow run was already gone (the step 14 fix was not in this copy), a `sales.test.ts` test timed out at 60 seconds once (a slow network call to Neon; it passed on its own), and the events test used a member token for the member's own company instead of the admin's company (same as step 13). I also brought over the other step 14 test fixes (table lists, real time in `user-state.test.ts`, `onUnhandledError` in `vitest.config.ts`, the `report-workflow` and `task-workflow` tests).
- After the fixes I re-ran `events.test.ts`, `tasks.test.ts` and `sales.test.ts`: **all passed** (`events` + `tasks` 32 tests, `sales` + `events` 36 tests). `npm run typecheck` passes. I did **not** re-run all 17 files together after the fixes (a full run takes about 26 minutes); the other 14 files passed in the full run before the fixes.

## Not tested live / known limits

- I did not test a real webhook receiver (needs a public https address); the webhook path is covered by tests with a fake `fetch`.
- I did not see an event pushed to a client; neither client supports that yet.
- I did not look at the queues in the Cloudflare dashboard and did not force a delivery to fail to see the dead-letter queue.
- I did not run the clients as a second user in another company; cross-company separation is covered by the tests.
- This step has no `scripts/check-architecture.sh` (the README only asks for it from step 17).

## Reflection

> Draft written by Claude from this step's notes, at my request. Reword it in my own words before submitting.

- **What I learned:** Events let the server tell the client when something happens, and every event carries the company, user and request so the consumer can re-check who may still see it before delivering.
- **What was hard and how I got past it:** A fix from step 14 was missing in this copy, and one test timed out on a slow network. Comparing the two steps' code found the missing fix.
- **What I will learn next on my own:** How the Events extension is adopted by clients, and how to keep event delivery reliable when a client is offline.

## Submission checklist

- [x] Your fork is synced with the bootcamp repo (merged the latest bootcamp updates on 2026-12-11)
- [x] All code for this step is in `step-15-events/`
- [x] No secrets are committed (`.dev.vars.example` only)
- [x] The server is deployed to my own Cloudflare account and the `/mcp` URL works
- [x] Tenant isolation: events and subscriptions are per company, and another company's subscriber is never called (`test/events.test.ts`, cross-tenant suites)
- [x] Authority at run time: a subscriber who is no longer a member gets nothing (`test/events.test.ts`)
- [x] It works in claude.ai (through the `list_recent_events` fallback)
- [x] It works in ChatGPT (custom MCP server, through the fallback)
- [x] Screenshots are committed in this step's folder: `claude.png` and `chatgpt.png`
- [x] NOTES.md starts with this step's live `/mcp` URL
- [x] Reflection (draft, to be reworded in my own words): see below
- [x] Tagged `step-15-done` and pushed
- [ ] Submitted once through the form (not done)

## Status of the live server (2026-12-10)

I deployed this step as its own Worker, `learn-mcp-step-15`, and tested it live in Claude and ChatGPT; the `claude.png` and `chatgpt.png` screenshots in this folder were taken while it was live.
Later, to stay inside Cloudflare's free-plan limits (10 D1 databases and 10 Hyperdrive configs per account), I deleted its D1 sign-in database and its Hyperdrive configs to make room for the next steps, so its URL now asks for sign-in but can no longer sign anyone in or reach its data.
The code, migrations, `step-15-done` tag and screenshots stay in the repo, and the step can be redeployed with `npm run deploy` after recreating those resources (see [costs and cleanup](../docs/costs-and-cleanup.md)).
Steps 16, 17 and 18 were redeployed on 2026-12-10 to a second free Cloudflare account and are live again; steps 19 to 21 stay on my main account.

## Project defence

- Project defence video: https://youtu.be/BxVJk896zWw (one video covering steps 4, 8, 10, 15 and 18)
