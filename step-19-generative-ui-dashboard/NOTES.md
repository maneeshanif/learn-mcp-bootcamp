**Live server:** https://learn-mcp-step-19.manees7865.workers.dev/mcp

Staging (not used by the clients): https://learn-mcp-step-19-staging.manees7865.workers.dev/mcp

# Step 19 notes

Two deployed environments, each with its own Worker and data (see `ENVIRONMENTS.md`): production is the Worker `learn-mcp-step-19`, staging is `learn-mcp-step-19-staging`. Sign-in test account on production: `step19.tester@example.com` (its password is in the git-ignored `.dev.vars.test-account`, not committed). The account is admin of "star 19 company" (shared tier, org id `2f0e4a38-735c-4621-99d2-0a03f27ea436`), seeded with the demo sales data (16 customers, 13 products, 144 orders) on the production Neon branch. Staging has no account or demo data yet.

Resources made for this step (none shared with step 18, and none shared between staging and production):
- **Production:** D1 `learn-mcp-step-19-auth` (dbf8df42…), a settings KV namespace (a4a9668c…), the four Queues (order imports, its DLQ, events, its DLQ), Hyperdrive `learn-mcp-step-19` (dbb31391…, shared database) and `learn-mcp-step-19-acme` (c1a4175d…, Acme's dedicated database), the Workflow `learn-mcp-step-19-sales-report`, Neon branch `step-19`.
- **Staging:** the same set with `-staging-` in the names: D1 (6c9753b2…), KV (7e0c6a60…), Hyperdrive (75df6737… and deb85a33…), Neon branch `step-19-staging`.
- **Tests:** Neon branch `step-19-test`.
- All Hyperdrive configs have query caching off. Each environment has its own `BETTER_AUTH_SECRET` and `REQUEST_STATE_KEY` as Wrangler secrets.

Limits I hit (the owner approved every deletion): the account was at 10 D1 databases and 10 Hyperdrive configs and the Neon project at its 10-branch limit, so the owner approved deleting the D1 databases `learn-mcp-step-10-auth` and `learn-mcp-step-11-auth`, the Hyperdrive pairs `learn-mcp-step-15` and `learn-mcp-step-16` (each with `-acme`), and the Neon branches `step-16-test`, `step-17-test` and `step-18-test`. **The live step 10, 11, 15 and 16 Workers can no longer sign in or reach their database.** Earlier deletions are in the step 13 to 18 notes.

## What this step adds

- The intent-driven dashboard (`DASHBOARD.md`): `show_sales_dashboard` and `get_sales_kpis`, with the `sales-dashboard` and `kpi-cards` widgets built from the shared widget parts, plus the `monthly-sales-review` skill. The model chooses the tool, the tool carries the screen, and the screen fills itself from the result.
- `test/dashboard.test.ts` (company isolation of the numbers, range errors, empty states).
- `/mcp` stays stateless (`createMcpHandler`); no `McpAgent`. Fixes from steps 16 to 18 were brought over (`cancel_task` output schema, `SET_DELIVERY_SQL`, richer tool texts, test fixes).

## Client testing (done on the live production deployment)

- **claude.ai (connector "stockroom step 19"):** asked to list my companies, show the 2026 dashboard and give the headline KPIs. It used only this connector: "star 19 company" (admin, shared tier), the dashboard widget with Revenue Rs 520,240, 144 orders, 877 units, average order Rs 3,612.78, top customer Islamabad Grocers (Rs 47,750), top product Basmati Rice 5kg, and the latest orders starting with SO-1107 (`claude.png`).
- **ChatGPT (custom MCP plugin "stockroom step 19"; the sign-in was done by the owner):** the same request; it listed the company and opened the same dashboard with the same numbers (`chatgpt.png`). Its text said the previous-period comparison was unavailable, which is right for a full-year range.
- These were read-only checks. I did not run a write, a confirmation or a task, and did not connect either client to staging. I did not click the dashboard's period buttons in the clients.

## Test results

- First full run: 2 failures, both mistakes in my tests, not the server: the skills test treated the period values `last_month`, `this_month` and `all_time` as tool names, and the dashboard isolation test inserted an order line without the required `line_no`. Fixed in the tests.
- After that, one run failed wholesale because the network dropped ("proxy request failed"); repeated. Final: **17 files, 229 tests, all passed**. `npm run typecheck` and `npm run check:architecture` pass.

## Not done / not tested

- The evals (`npm run evals`) were not run (no Claude API key).
- Staging was only checked to answer (HTTP 401 without a token); no account, demo data or client test there.
- The dashboard's interactive controls (period buttons, customers/products toggle) were not exercised in the clients.
- I did not run the clients as a second user in another company; cross-company separation is covered by the tests.

## Reflection

> Draft written by Claude from this step's notes, at my request. Reword it in my own words before submitting.

- **What I learned:** Generative UI means the model chooses the screen from the user's intent, so tool descriptions decide which dashboard appears, and every screen's facts must also be in the text.
- **What was hard and how I got past it:** Two tests failed because of my own test mistakes (period names treated as tool names, a missing line number), and a network drop failed a whole run. Re-running and reading the failures closely sorted them out.
- **What I will learn next on my own:** How to measure whether the model picks the right screen, with an eval set per intent.

## Submission checklist

- [x] Your fork is synced with the bootcamp repo (merged the latest bootcamp updates on 2026-12-11)
- [x] All code for this step is in `step-19-generative-ui-dashboard/`
- [x] No secrets are committed (`.dev.vars.example` only)
- [x] Staging and production are deployed to my own Cloudflare account and the production `/mcp` URL works
- [x] Tenant isolation: the cross-tenant suites and `test/dashboard.test.ts` pass
- [x] It works in claude.ai
- [x] It works in ChatGPT (custom MCP server)
- [x] Screenshots are committed in this step's folder: `claude.png` and `chatgpt.png`
- [x] NOTES.md starts with this step's live `/mcp` URL
- [x] Reflection (draft, to be reworded in my own words): see below
- [x] Tagged `step-19-done` and pushed
- [ ] Submitted once through the form (not done)
