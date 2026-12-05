**Live server:** https://learn-mcp-step-21.manees7865.workers.dev/mcp

Staging (not used by the clients): https://learn-mcp-step-21-staging.manees7865.workers.dev/mcp

# Step 21 notes

Two deployed environments, each with its own Worker and data (see `ENVIRONMENTS.md`): production is the Worker `learn-mcp-step-21`, staging is `learn-mcp-step-21-staging`. Sign-in test account on production: `step21.tester@example.com` (its password is in the git-ignored `.dev.vars.test-account`, not committed). The account is admin of "star 21 company" (shared tier, org id `a3471c38-5649-4892-b1c6-962f6153d566`), seeded with the demo sales data (16 customers, 13 products, 144 orders) and a small demo inventory (2 suppliers, stock levels for all 13 products, 5 of them below their reorder point at the start). Staging has no account or demo data.

Resources made for this step (none shared with step 20, none shared between staging and production):
- **Neon:** a new project `stockroom-inventory` (purple-credit-56322416) with branches `step-21` (production), `step-21-staging` and `step-21-test`; each has a dedicated `enterprise_acme` database. All 17 migrations (up to 0017, inventory) are applied on all three.
- **Production:** D1 `learn-mcp-step-21-auth` (293f14ee…), KV settings namespace (78df91cd…), the four Queues (order imports, events, and their DLQs), Hyperdrive for the shared database (6895d3e2…) and Acme's dedicated one (0a2aeceaae…), the Workflow `learn-mcp-step-21-sales-report`.
- **Staging:** the same set with `-staging-` in the names: D1 (67a06f43…), KV (40c8784e…), Hyperdrive (8d03faa5… and 7044bac2…).
- All Hyperdrive configs have query caching off. Each environment has its own `BETTER_AUTH_SECRET` and `REQUEST_STATE_KEY`, plus the Stripe test keys, as Wrangler secrets. Step 21 has no Stripe webhook endpoint of its own (it reuses the step 20 test key and signing secret, so Stripe events cannot reach it).
- The Neon CLI printed the new project's owner password once in my tool output; reset it in the Neon console if you want to be careful. The Stripe test key from step 20 was pasted into the chat earlier: rotate it when you are done.

Limits I hit (the owner approved every deletion): the Cloudflare account was at 10 D1 databases and 10 Hyperdrive configs, so the owner approved deleting the D1 databases `learn-mcp-step-14-auth` and `learn-mcp-step-15-auth` and the Hyperdrive configs `learn-mcp-step-18`, `learn-mcp-step-18-acme`, `learn-mcp-step-19-staging` and `learn-mcp-step-19-staging-acme`. **The live step 14, 15 and 18 Workers, and the step 19 staging Worker, can no longer sign in or reach their database.** Earlier deletions are in the step 13 to 20 notes. The owner chose a new Neon project instead of a branch, which avoids the 10-branch limit.

## What this step adds

- Stockroom Inventory on top of the carried-over server: migration `0017_inventory.sql` (suppliers, stock levels, purchase orders and lines, all with `org_id` and forced row-level security) and six tools (`src/inventory-tools.ts`, `src/inventory-queries.ts`): `list_stock`, `list_suppliers`, `list_purchase_orders`, `get_inventory_kpis`, and the writes `create_purchase_order` and `receive_purchase_order`.
- `test/inventory-sql.test.ts` checks every inventory query carries the company filter. Tests, docs and fixes from steps 16 to 20 are carried over (`cancel_task` output schema, `SET_DELIVERY_SQL`, the serialized `CompanyMeter`, richer tool texts, test fixes).
- `/mcp` stays stateless (`createMcpHandler`); no `McpAgent`.

## Client testing (done on the live production deployment)

- **claude.ai (connector "stockroom step 21"):** I found a real bug first: `list_stock`, `list_suppliers` and `list_purchase_orders` returned the rows only in `structuredContent` and a one-line count in the text, so the client could say "5 items are low" but not which, and refused to order. I put the rows in the text too and redeployed. Then, in a fresh chat: it listed "star 21 company" (admin, shared), showed the KPIs (13 products, 5 low, 1,376 units, 0 open orders), listed the low stock and created purchase order PO-20261205-157B73 for 200 units of Tea Leaves 900g from Karachi Grain Traders. A follow-up received it: stock went from 10 to 210 and the product was no longer low (`claude.png`). I clicked nothing for the owner: the owner approved the connector's permission prompt.
- **ChatGPT (custom MCP plugin "stockroom step 21", opened with "Try in chat"):** companies, KPIs (13 products, 4 low after the receive, 1,576 units, 0 open orders), the four remaining low-stock products with supplier and reorder point (`chatgpt.png`).
- I did not run create/receive in ChatGPT and did not connect either client to staging.

## Test results

- Full `npm test` (20 files, 262 tests): **261 passed, 1 failed** - the rate-limit test "makes the 21st write tool call return a recoverable error" timed out at 60 s, because 22 calls each open a database connection to the new Neon project (about 2.5 s each from this machine). It is a latency problem, not a logic one; I gave that one test a 180 s timeout and re-ran `test/user-state` (13 passed). I did not re-run the whole suite after that change.
- `npm run typecheck` and `npm run check:architecture` pass.
- Mistakes found by my first runs were in the tests, not the server: the inventory SQL test regex did not accept an INSERT's `(org_id, ...) VALUES ($1, ...)`, the sales test's table list lacked the five new tables, and the tenancy KV test expected only the settings key (step 20 also caches the plan, under `org:<id>:plan`).
- This machine's network dropped now and then ("proxy request failed", "No such host"); those runs were repeated.

## Not done / not tested (the capstone design is yours)

I did the infrastructure and the inventory core. These capstone items are deliberately left for the learner and are **not done**:
- Deciding which carried-over sales, billing and dashboard code to keep or trim for the product (the server still carries all of step 20).
- At least two extras you justify (the requirements table in the step README) beyond the inventory core.
- `CLIENT.md` (the client brief) and the 25-prompt eval set; `npm run evals` was not run (no Claude API key).
- Inventory widgets (the tools return text and structured data only), and the update of `SECURITY.md` for the new write tools.
- No project defence video, no run of `MANUAL-TEST-PLAN.md`, no Stripe checkout, no release pipeline run, no custom domain, no run as a second user in another company (cross-company separation is covered by the tests).
- Staging was only checked to answer (HTTP 401 without a token).

## Submission checklist

- [ ] Your fork is synced with the bootcamp repo (not checked)
- [x] Core code for this step is in `step-21-capstone-mcp-app/` (capstone design items above are not done)
- [x] No secrets are committed (`.dev.vars.example` only)
- [x] Staging and production are deployed to my own Cloudflare account and the production `/mcp` URL works
- [x] Tenant isolation: every inventory table has `org_id` and forced row-level security; the cross-tenant suites pass
- [ ] At least two justified extras (not done)
- [ ] `CLIENT.md` and a 25-prompt eval run (not done)
- [x] It works in claude.ai
- [x] It works in ChatGPT (custom MCP server)
- [x] Screenshots are committed in this step's folder: `claude.png` and `chatgpt.png`
- [x] NOTES.md starts with this step's live `/mcp` URL
- [ ] Project defence video (not done)
- [ ] Reflection: _left for the learner to write in their own words: what I learned, what was hard and how I got past it, what I will learn next on my own_
- [ ] Tagged `step-21-done` and pushed
- [ ] Submitted once through the form (not done)
