**Live server:** https://learn-mcp-step-13.manees7865.workers.dev/mcp

# Step 13 notes

Worker `learn-mcp-step-13`. Sign-in test account: `step13.tester@example.com` (its password is in the git-ignored `.dev.vars.test-account`, not committed). The account is admin of "13 stars company" (shared tier, org id `5e785a11-2458-4776-a071-acdb0ebecfb8`), seeded with the demo sales data (16 customers, 13 products, 144 orders) on the live Neon branch.

Resources made for this step (none shared with step 12): D1 `learn-mcp-step-13-auth` (0f5cdc0c…), KV namespace `learn-mcp-step-13-settings` (7c7c682a…), Queues `learn-mcp-step-13-order-imports` and `-dlq`, Hyperdrive `learn-mcp-step-13` (36fa1ac9…, shared database) and `learn-mcp-step-13-acme` (1e4594c4…, Acme's dedicated database), both with query caching off, the Workflow `learn-mcp-step-13-sales-report` (bound as `SALES_REPORT`), and a **new Neon project `stockroom-mcp-13`** with branches `step-13` (live) and `step-13-test`, each with its own `enterprise_acme` database. Migrations 0001 to 0012 (0012 makes the `reports` table with forced row-level security) were applied to the live shared and Acme databases through `db:migrate:all`. A fresh `BETTER_AUTH_SECRET` is a Wrangler secret; the connector role got a new password.

Limits I hit (the owner approved each step): the Neon Free plan allows 10 branches per project and `stockroom-mcp` was full, and the branches form a parent chain, so only a leaf could be deleted (my attempt to delete `step-06` and `step-07` failed because they have children; nothing was deleted). The owner chose a new Neon project, so step 13's data is rebuilt from the migrations and the seed, not branched from step 12. The Cloudflare account was also at the 10-Hyperdrive limit, so the owner approved deleting `learn-mcp-step-08` and `learn-mcp-step-08-acme`: **the live step 8 Worker can no longer reach its database.** There is no `step-13-dev` branch: `OWNER_DEV_URL` points at `step-13-test`.

## What I built

- **`SalesReportWorkflow`** (`src/sales-report.ts`), defined and bound in the same Worker as `/mcp`. Named steps: `check-authority`, `read-page-N` (500 whole orders per page, run through the tenant router so row-level security applies), `save-summary`, then a wait for the approval event (`step.waitForEvent`, 7 days) and `publish`. Each step is retried on its own (3 retries, exponential backoff), and each is idempotent: the reads only read, `save-summary` updates only while the report is `running`, `publish` updates only while it is `awaiting_approval`. While it waits for approval the instance is paused and costs nothing.
- **Tools:** `start_sales_report` (starts an instance, returns the run id at once; period at most 366 days), `get_report_status` (status, progress, summary and refusal reason; only your own company's runs and only your own reports), `approve_report` (admin only; sends the approval event with the VERIFIED caller as approver, never a tool argument).
- **Authority at run time:** right before `publish`, the Workflow re-reads the approver's membership and role in the database and the starter's membership. If either lost the right, the run ends as `refused` with a reason and nothing is published.
- **Tenant isolation:** the Workflow's params are the tenant envelope (`orgId`, `userId`, `requestId`) plus the period; the run id is looked up in Neon under row-level security first, so another company's run id simply does not exist for the caller.
- `/mcp` stays stateless (`createMcpHandler`); no `McpAgent`.
- **A fix found while testing in Claude:** the first status reply carried the summary only in `structuredContent`, so Claude said "the status replies had no summary text" and went looking elsewhere. The text now includes the summary and any refusal reason (`src/report-tools.ts`). Both clients then reported the totals.

## Client testing (done on the live deployment)

- **claude.ai (connector "Stockroom Step 13"):** asked Claude to start a report for 2026, check it until it was awaiting approval, approve it and check until published. Result: report `rpt-d1113114640041c7b5a23cc8`, statuses running (Reading orders, page 1), awaiting_approval, published; summary Rs. 520,240 from 144 orders and 877 units, best month July (Rs. 69,250); it noted that the breakdown has no December (the demo data stops in November) (`claude.png`). An earlier chat, before the status-text fix, also published a report but then got stuck on an extra tool call; I did not use it.
- **ChatGPT (custom MCP plugin "Stockroom Step 13", added through Plugins > Add > Add custom MCP server; the OAuth sign-in and the "Allow" prompt for `approve_report` were done by the owner):** report `rpt-7b37161371f14cd7a5be6ba0`, statuses running (Starting, Queued, Reading orders page 2), awaiting_approval (Report ready), approved, published; same totals, with a monthly chart and the top 5 products and customers (`chatgpt.png`).
- `wrangler workflows instances list learn-mcp-step-13-sales-report` shows all runs as Completed.

## Test results

- `test/reports.test.ts` (5 tests): a period over a year or `to` before `from` is refused before anything starts, a member cannot approve, another company can neither see nor approve a report, only an `awaiting_approval` report can be approved, and the table has forced row-level security.
- `test/report-workflow.test.ts` (3 tests, the Workflow itself in the Workers runtime on the real test branch; only the wait for the approval event is mocked): it **publishes when the approver is still an admin**, **does not publish when the approver was demoted between the approval and the publish step** (status `refused`, "no longer a company admin"), and **does not publish when the approver was removed** ("no longer a member").
- `test/report-math.test.ts`: the page maths and envelope checks.
- First full `npm test` (real Neon test branch, Workers runtime): 9 of 13 files passed and 4 failed, all because of my tests, not the server: two files (`sales.test.ts`, `security.test.ts`) compare the tables with a fixed list that did not contain `imports`, `import_rows` and `reports`; `user-state.test.ts` used a made-up 1970 time that the alarm wipes (the step 11 fix: real time, plus `onUnhandledError` in `vitest.config.ts` for the one deliberate "belongs to another user" error); and the member test used a token for the member's own company instead of the admin's company. I fixed all four. Re-run of those four files: **46 tests passed**; the new `report-workflow.test.ts`: **3 passed**. Together with the 9 files that passed in the first run (173 tests passed in that run, 4 failed), that is **14 test files, all green**. `npm run typecheck` passes.
- The full run takes about 34 minutes because every tool call opens a new connection to Neon (1 to 3 seconds from this computer); while working, run one file, for example `npx vitest run test/report-workflow.test.ts`.

## Not tested live / known limits

- I did not look at the Workflow runs in the Cloudflare dashboard (Workers & Pages > Workflows), only through `wrangler workflows instances list`.
- I did not force a step to fail on the live Worker to watch a retry happen; retries are configured on every step (`RETRY` in `src/sales-report.ts`), but no test makes a step throw.
- I did not wait the 7 days for the approval timeout (`expired`); that branch is not covered by a test.
- I did not demote or remove the approver on the live deployment while a run waited; that case is covered by the two Workflow tests above.
- I did not run the clients as a second user in another company; cross-company separation is covered by the tests (`reports.test.ts` and the cross-tenant suites).
- This step has no `scripts/check-architecture.sh` (the README only asks for it from step 17).
- The test account, the Hyperdrive deletions and the new Neon project were done with the owner's approval.

## Reflection

> Draft written by Claude from this step's notes, at my request. Reword it in my own words before submitting.

- **What I learned:** A Workflow fits one job with ordered steps, waits and retries, and the model only needs a status it can check, not to stay connected while the job runs.
- **What was hard and how I got past it:** Four test files failed the first time, all because of my tests (fixed table lists and Workflow run ids that clashed between files), not the server. Separating test mistakes from real bugs was the main lesson.
- **What I will learn next on my own:** How Workflows handle long waits for events, such as an approval that arrives days later.

## Submission checklist

- [x] Your fork is synced with the bootcamp repo (merged the latest bootcamp updates on 2026-12-11)
- [x] All code for this step is in `step-13-cloudflare-workflows/` (committed and pushed to my fork)
- [x] No secrets are committed (`.dev.vars.example` only)
- [x] The server is deployed to my own Cloudflare account and the `/mcp` URL works
- [x] Tenant isolation: every Workflow run carries the tenant envelope, and the status and approval tools refuse another company's runs (tests "another company cannot see or approve this company's report" and the cross-tenant suites)
- [x] Authority at run time: a test demotes the approver between approval and publish, and the report is not published (`test/report-workflow.test.ts`)
- [x] It works in claude.ai
- [x] It works in ChatGPT (custom MCP server)
- [x] Screenshots are committed in this step's folder: `claude.png` and `chatgpt.png`, showing a report started, checked until it finished, and approved
- [x] NOTES.md starts with this step's live `/mcp` URL
- [x] Reflection (draft, to be reworded in my own words): see below
- [x] Tagged `step-13-done` and pushed
- [ ] Submitted once through the form (not done)

## Status of the live server (2026-12-10)

I deployed this step as its own Worker, `learn-mcp-step-13`, and tested it live in Claude and ChatGPT; the `claude.png` and `chatgpt.png` screenshots in this folder were taken while it was live.
Later, to stay inside Cloudflare's free-plan limits (10 D1 databases and 10 Hyperdrive configs per account), I deleted its D1 sign-in database and its Hyperdrive configs to make room for the next steps, so its URL now asks for sign-in but can no longer sign anyone in or reach its data.
The code, migrations, `step-13-done` tag and screenshots stay in the repo, and the step can be redeployed with `npm run deploy` after recreating those resources (see [costs and cleanup](../docs/costs-and-cleanup.md)).
Steps 16, 17 and 18 were redeployed on 2026-12-10 to a second free Cloudflare account and are live again; steps 19 to 21 stay on my main account.
