**Live server:** https://learn-mcp-step-14.manees7865.workers.dev/mcp

# Step 14 notes

Worker `learn-mcp-step-14`. Sign-in test account: `step14.tester@example.com` (its password is in the git-ignored `.dev.vars.test-account`, not committed). The account is admin of "star 14 company" (shared tier, org id `65b5bb00-f7c1-4116-a79d-dcaa6f82231d`), seeded with the demo sales data (16 customers, 13 products, 144 orders) on the live Neon branch.

Resources made for this step (none shared with step 13): D1 `learn-mcp-step-14-auth` (27ede314…), KV namespace for settings (f8020f33…), Queues `learn-mcp-step-14-order-imports` and `-dlq`, Hyperdrive `learn-mcp-step-14` (0da50682…, shared database) and `learn-mcp-step-14-acme` (5b2a5310…, Acme's dedicated database), both with query caching off, the Workflow `learn-mcp-step-14-sales-report` (binding `SALES_REPORT`), and Neon branches `step-14` (live) and `step-14-test` in the project `stockroom-mcp-13` (each with its own `enterprise_acme` database). A fresh `BETTER_AUTH_SECRET` is a Wrangler secret.

Limits I hit (the owner approved each deletion): the Cloudflare account was at 10 D1 databases and 10 Hyperdrive configs, so the owner approved deleting the D1 database `learn-mcp-step-04-auth` and the Hyperdrive pair `learn-mcp-step-09` / `-acme`. **The live step 4 and step 9 Workers can no longer sign in or reach their database.** Earlier deletions (step 8 Hyperdrive pair) are in the step 13 notes.

## What I built

- **Tasks:** the step 13 sales-report Workflow, now exposed as an MCP task. `generate_sales_report` returns a task handle at once (period up to 1,096 days); `get_task` reads its status (working, input_required, completed, failed, cancelled); `get_task_result` returns the finished report; `update_task` answers a question the task asks; `cancel_task` terminates the run. A **TaskStatus widget** shows the task.
- **input_required:** a report over 366 days first asks the person to confirm (`step.waitForEvent`, event `confirm-large-report`). Only the person who started the task can answer, and the Workflow re-checks their membership when the answer arrives. If they were removed, or someone else answered, or they declined, the task ends as `cancelled` with a reason.
- **Tenant isolation:** every lookup reads the report row first, in the caller's company under row-level security, and only the starter sees it. The Workflow params carry the tenant envelope.
- `/mcp` stays stateless (`createMcpHandler`); no `McpAgent`. The old step 13 report tools still work.
- **Fixes while testing in Claude:** `get_task_result` text now includes the by-month figures and the top lists (some clients show the model only the text). `cancel_task` no longer fails when the Workflow instance is already gone; it still marks the task cancelled.

## Client testing (done on the live deployment)

- **claude.ai (connector "Stockroom Step 14"):** a normal report (task `rpt-62bea4336f584b7da0561ae6`) went working then completed and Claude read the result; an 18-month report (`rpt-1bf0b872cd4d4a2c994e319c`) went to input_required, I confirmed, and it completed; a third task (`rpt-512a1d0392164225a1266da4`) was cancelled and shows as cancelled (`claude.png`).
- **ChatGPT (custom MCP plugin "Stockroom Step 14"; sign-in and any Allow prompts were done by the owner):** task `rpt-7bc9ef528f67434f80a5fbc4` completed and ChatGPT reported the totals (`chatgpt.png`).
- Client support for the Tasks extension is still rolling out (see the client matrix). Both clients here used the tools to follow the task, not a native task UI.

## Test results

- New: `test/tasks.test.ts` (task tools: refusals, isolation, cancel), `test/task-workflow.test.ts` (4 tests, the Workflow itself in the Workers runtime on the real test branch: confirmed → completed; starter removed while waiting → cancelled "no longer a member"; answer from someone else → cancelled; declined → cancelled).
- The first full `npm test` had 4 failures out of 189 tests: three in `report-workflow.test.ts` that passed alone (fixed run-ids could meet instances left by another file; the two Workflow test files now use random ids) and one in `tasks.test.ts` (cancel on a row with no Workflow instance, fixed in `cancel_task`).
- After the fixes I re-ran the three affected files together: **16 tests passed**. `npm run typecheck` passes. I did **not** re-run all 15 files together after the fixes (a full run takes about 30 minutes); the other 12 files passed in the full run before the fixes.

## Not tested live / known limits

- I did not run the confirm/cancel flow in ChatGPT, only in claude.ai.
- I did not wait for the 7-day timeout of an unanswered question.
- I did not remove the starter from the company on the live deployment while a task waited; that case is covered by the Workflow test.
- I did not run the clients as a second user in another company; cross-company separation is covered by the tests.
- This step has no `scripts/check-architecture.sh` (the README only asks for it from step 17).

## Reflection

> Draft written by Claude from this step's notes, at my request. Reword it in my own words before submitting.

- **What I learned:** MCP Tasks give long work a standard face: the tool returns a task handle at once, and the client asks for the status and the result later, with the step 13 Workflow doing the real work.
- **What was hard and how I got past it:** Cancel failed when the Workflow run was already gone, and some tests clashed on fixed run ids. Random ids and handling the missing run fixed both.
- **What I will learn next on my own:** How client support for Tasks grows in Claude and ChatGPT, and how to show progress to the user while a task runs.

## Submission checklist

- [x] Your fork is synced with the bootcamp repo (merged the latest bootcamp updates on 2026-12-11)
- [x] All code for this step is in `step-14-tasks/`
- [x] No secrets are committed (`.dev.vars.example` only)
- [x] The server is deployed to my own Cloudflare account and the `/mcp` URL works
- [x] Tenant isolation: tasks are read under row-level security and only by their starter (`test/tasks.test.ts`, cross-tenant suites)
- [x] Authority at run time: a test removes the starter while the task waits in input_required, and it is cancelled (`test/task-workflow.test.ts`)
- [x] It works in claude.ai
- [x] It works in ChatGPT (custom MCP server)
- [x] Screenshots are committed in this step's folder: `claude.png` and `chatgpt.png`
- [x] NOTES.md starts with this step's live `/mcp` URL
- [x] Reflection (draft, to be reworded in my own words): see below
- [x] Tagged `step-14-done` and pushed
- [ ] Submitted once through the form (not done)

## Status of the live server (2026-12-10)

I deployed this step as its own Worker, `learn-mcp-step-14`, and tested it live in Claude and ChatGPT; the `claude.png` and `chatgpt.png` screenshots in this folder were taken while it was live.
Later, to stay inside Cloudflare's free-plan limits (10 D1 databases and 10 Hyperdrive configs per account), I deleted its D1 sign-in database and its Hyperdrive configs to make room for the next steps, so its URL now asks for sign-in but can no longer sign anyone in or reach its data.
The code, migrations, `step-14-done` tag and screenshots stay in the repo, and the step can be redeployed with `npm run deploy` after recreating those resources (see [costs and cleanup](../docs/costs-and-cleanup.md)).
Steps 16, 17 and 18 were redeployed on 2026-12-10 to a second free Cloudflare account and are live again; steps 19 to 21 stay on my main account.
