**Live server:** https://learn-mcp-step-20.manees7865.workers.dev/mcp

Staging (not used by the clients): https://learn-mcp-step-20-staging.manees7865.workers.dev/mcp

# Step 20 notes

Two deployed environments, each with its own Worker and data (see `ENVIRONMENTS.md`): production is the Worker `learn-mcp-step-20`, staging is `learn-mcp-step-20-staging`. Sign-in test account on production: `step20.tester@example.com` (its password is in the git-ignored `.dev.vars.test-account`, not committed). The account is admin of "star 20 company" (shared tier, org id `0430849c-d688-4991-ba98-340f8ed8cabc`), seeded with the demo sales data (16 customers, 13 products, 144 orders) on the production Neon branch. It is on the Free plan. Staging has no account or demo data.

Resources made for this step (none shared with step 19, and none shared between staging and production):
- **Production:** D1 `learn-mcp-step-20-auth` (27ececa1…), KV namespace `learn-mcp-step-20-settings` (2c8168a1…), the four Queues (`-order-imports`, `-order-imports-dlq`, `-events`, `-events-dlq`), Hyperdrive `learn-mcp-step-20` (ca1d9860…, shared database) and `learn-mcp-step-20-acme` (3a5164dd…, Acme's dedicated database), the Workflow `learn-mcp-step-20-sales-report`, Neon branch `step-20` (from `step-19`).
- **Staging:** the same set with `-staging-` in the names: D1 (9929255b…), KV (4de952ef…), Hyperdrive (1938820e… and c8cd1db6…), Neon branch `step-20-staging`.
- **Tests:** Neon branch `step-20-test`.
- All Hyperdrive configs have query caching off. Each environment has its own `BETTER_AUTH_SECRET` and `REQUEST_STATE_KEY` as Wrangler secrets (different values), and `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` as Wrangler secrets (never in the repo). The auth migrations were applied to both D1 databases and the Neon migrations (up to 0016, billing) to every branch.
- **Stripe (TEST mode, sandbox "Stockroom mcp sandbox"):** two products with monthly prices (Pro $29, Business $199; ids are in `wrangler.jsonc` as public config) and one webhook endpoint for production, `https://learn-mcp-step-20.manees7865.workers.dev/stripe/webhook`, listening to `checkout.session.completed` and `customer.subscription.updated` / `.deleted`. Staging has no endpoint of its own: it reuses production's signing secret, so Stripe events cannot reach it. I created the products through the Stripe API with the test key. **The test secret key was pasted into the chat, so rotate it when you are done with the bootcamp.**

Limits I hit (the owner approved every deletion): the account was at 10 D1 databases and 10 Hyperdrive configs and the Neon project at its 10-branch limit, so the owner approved deleting the D1 databases `learn-mcp-step-12-auth` and `learn-mcp-step-13-auth`, the Hyperdrive configs `learn-mcp-step-17`, `learn-mcp-step-17-acme`, `learn-mcp-step-18-staging` and `learn-mcp-step-18-staging-acme`, and the Neon branches `step-18-staging`, `step-19-staging` and `step-19-test`. **The live step 12, 13 and 17 Workers, and the step 18 and 19 staging Workers, can no longer sign in or reach their database.** (Neon refused to delete `step-14`, `-15` and `-16` because each has a child branch, so the owner picked three leaf branches instead.) Earlier deletions are in the step 13 to 19 notes.

## What this step adds

- Plans and usage limits per company (`src/plans.ts`, `src/billing.ts`, `src/company-meter.ts`): Free (100 units a month, no background work), Pro (5,000) and Business (50,000). Usage is counted per company in a Durable Object, and an over-limit call returns a recoverable 402-style message that says what to do. `get_my_plan` and `upgrade_plan` tools, with a plan widget.
- Stripe Checkout in test mode (`upgrade_plan` returns a checkout link for an admin) and a webhook (`POST /stripe/webhook`) that checks Stripe's signature on the raw body first and then updates the company's plan. A heavy report (a large share of the month's units) first asks the person to confirm.
- `DISTRIBUTION.md` and `BILLING.md`: how the server is listed in a directory, and the price arithmetic. `UPGRADE_LINKS=false` removes upgrade links and prices (for a ChatGPT directory listing).
- `/mcp` stays stateless (`createMcpHandler`); no `McpAgent`.

## Client testing (done on the live production deployment)

- **claude.ai (connector "stockroom step 20"):** asked to list my companies, show my plan and the 2026 sales summary. It used only this connector: "star 20 company" (admin, shared tier), the plan card (Free plan, 0 of 100 units used, reports and imports not included, upgrade from $29 a month) and the sales chart (Rs 520,240 from 144 orders, best month July Rs 69,250, weakest May Rs 27,490). A follow-up "upgrade to Pro" made `upgrade_plan` return a Stripe Checkout test-mode link ($29 a month); the client showed an "open this URL" prompt, which I did not open (`claude.png`).
- **ChatGPT (custom MCP plugin "stockroom step 20"):** the same request; it showed the company, the plan card (Free, 2 of 100 units used, 98 left, next plan Pro at $29 a month) and the same sales numbers (`chatgpt.png`). My first two ChatGPT runs did not count: one went to the step 19 plugin and one reported the step 20 actions as unavailable until the plugin was opened with "Try in chat".
- These were read-only checks plus the upgrade link. **I did not complete a Stripe test checkout** (no card details were entered), so the webhook was not exercised by a real Stripe event, and no company was upgraded in a client.

## Test results

- Three real bugs were found by the tests and fixed: (1) `CompanyMeter.spend` could let more than the limit through when 20 calls arrived at once, because reading, checking and writing were separate steps; calls to one meter are now queued. (2) `generate_sales_report` and `start_sales_report` failed output validation on their first call (the confirmation question), the same problem `cancel_task` had; their output schemas now allow the confirmation fields. (3) The tenancy KV test expected only the settings key; step 20 also caches the plan under `org:<id>:plan`, so the test now expects both company-prefixed keys.
- Also brought over from steps 16 to 19: the `cancel_task` output schema and terminate handling, `SET_DELIVERY_SQL`, the richer tool texts, and the test fixes (member tokens, table lists, the rate-limit clock, the unhandled-error filter in `vitest.config.ts`).
- Full `npm test`: **19 files, 250 tests**. The last full run had one failure (the tenancy KV key test above); after fixing it I re-ran `test/tenancy` (26 passed) and, before that, `test/billing.test.ts` (16 passed), not the whole suite again. `npm run typecheck` and `npm run check:architecture` pass.
- This machine's network dropped now and then ("proxy request failed", "socket closed"); those runs were repeated.

## Not done / not tested

- No real Stripe checkout was paid (even with a test card), so the webhook path, an upgrade taking effect, and a cancellation were not tried live. The webhook was only checked to refuse an unsigned request (HTTP 400); signed webhooks are covered by the tests.
- Staging has no Stripe webhook endpoint, no account and no demo data; it was only checked to answer (HTTP 401 without a token).
- A heavy-report confirmation and the 402 over-limit message were exercised by tests, not in a client.
- The evals (`npm run evals`) were not run (no Claude API key).
- I did not submit the server to any directory, and did not run the clients as a second user in another company; cross-company separation is covered by the tests.

## Reflection

> Draft written by Claude from this step's notes, at my request. Reword it in my own words before submitting.

- **What I learned:** Billing is part of the product: every tool call is counted per company and checked against its plan, and Stripe stays in test mode with a signed webhook.
- **What was hard and how I got past it:** The usage meter let more than the limit through when 20 calls came at once, because reading, checking and writing were separate steps. Queueing calls to one meter fixed it.
- **What I will learn next on my own:** How to take real payments in Pakistan, where Stripe is not available, through a local gateway.

## Submission checklist

- [x] Your fork is synced with the bootcamp repo (merged the latest bootcamp updates on 2026-12-11)
- [x] All code for this step is in `step-20-billing-and-distribution/`
- [x] No secrets are committed (`.dev.vars.example` only; Stripe keys are Wrangler secrets)
- [x] Staging and production are deployed to my own Cloudflare account and the production `/mcp` URL works
- [x] Tenant isolation: plans, usage and the Stripe webhook are per company; the cross-tenant suites pass
- [x] A Stripe test checkout completed end to end (2026-12-10; see "Stripe test checkout (2026-12-10)" and `stripe-checkout.png`)
- [x] It works in claude.ai
- [x] It works in ChatGPT (custom MCP server)
- [x] Screenshots are committed in this step's folder: `claude.png` and `chatgpt.png`
- [x] NOTES.md starts with this step's live `/mcp` URL
- [x] Reflection (draft, to be reworded in my own words): see below
- [x] Tagged `step-20-done` and pushed
- [ ] Submitted once through the form (not done)

## Stripe test checkout (2026-12-10)

- Before: `get_my_plan` returned Free (100 units a month, no background work).
- `upgrade_plan` with `pro` returned a Stripe Checkout link for a test-mode session (`cs_test_…`); the page showed **Sandbox**.
- I paid on Stripe's page (not in the chat) with Stripe's test card 4242 4242 4242 4242, expiry 12/34, CVC 123. Screenshot: `stripe-checkout.png` (the Subscribe button turning into the green tick).
- After: `get_my_plan` returned **Pro, status active**, limit 5,000 units, background work on. The plan changed only through the signed webhook, as designed: the tool itself never changes the plan.
- What I learned: the chat never sees card details; the server trusts only Stripe's signed event, so a user who closes the page before paying stays on Free.
