**Live server:** https://learn-mcp-step-12.manees7865.workers.dev/mcp

# Step 12 notes

Worker `learn-mcp-step-12`. Sign-in test account: `step12.tester@example.com` (its password is in the git-ignored `.dev.vars.test-account`, not committed). The account is admin of "test alpha company company" (shared tier, org id `dde019d7-878d-47ae-842b-e62a1f16977c`), seeded with the demo sales data (16 customers, 13 products, 144 orders) on the live Neon branch.

Resources made for this step (none shared with step 11): D1 `learn-mcp-step-12-auth` (6fd6b7ab…), KV namespace `learn-mcp-step-12-settings` (fd61b75c…), Queues `learn-mcp-step-12-order-imports` and its dead-letter queue `learn-mcp-step-12-order-imports-dlq`, Hyperdrive `learn-mcp-step-12` (a7dbb269…, shared database) and `learn-mcp-step-12-acme` (f9279c53…, Acme's dedicated database), both with query caching off, and Neon branches `step-12` (child of `step-11`) and `step-12-test` (child of `step-12`) in project `stockroom-mcp`. Migration `0011_order_imports.sql` was applied to the live shared and Acme databases. A fresh `BETTER_AUTH_SECRET` is set as a Wrangler secret; the connector role got a new password through `db:migrate:all`.

Limits I hit (the owner approved each deletion): the Neon Free plan allows 10 branches per project and the Cloudflare account 10 Hyperdrive configs, and both were full. I deleted the Neon branches `step-11-dev` and `step-11-test` and the Hyperdrive configs `learn-mcp-step-07` and `learn-mcp-step-07-acme`. So the live step 7 Worker can no longer reach its database. There is **no `step-12-dev` branch**: `OWNER_DEV_URL` points at `step-12-test`, which is enough because I only ran the tests, never a long dev session.

## What I built

- **`bulk_import_orders`** takes CSV text with the header `order_date,customer,product,quantity`, checks the header, size and row count, records an import in the `order_imports` tables in Neon for the signed-in user's company, splits the rows into batches of 50, wraps each batch in the tenant envelope (`orgId`, `userId`, `requestId`) and sends it to the queue. It returns the import ID at once. Only an admin may start an import.
- **Queue consumer** in the same Worker (batches of up to 5 messages, 5 second timeout, 3 retries, then the dead-letter queue). For each message it reads the company and user from the envelope, checks that the import belongs to that company, re-checks in the database that the user who started it is still a member with a role that may import, validates each row, and creates the order through the tenant router so row-level security applies. Bad rows are recorded with a reason. The import ID and row number make a redelivered message idempotent, so it never makes a duplicate order. If the user was removed or demoted, the import is stopped and marked refused with a reason instead of writing.
- **Dead-letter queue consumer** marks the rows of a message that ran out of retries as failed with a reason, so the import still finishes.
- **`get_import_status`** returns rows done, rows failed with reasons (summarized when there are many) and whether the import is finished, for the signed-in user's company only.
- `/mcp` stays stateless (`createMcpHandler`); no `McpAgent`. Queue names carry the step number so a later step that copies this config does not take this step's messages.

## Client testing (done on the live deployment)

- **claude.ai (connector "Stockroom Step 12"):** asked Claude to import a 6-row CSV and check the status until it finished. Result: import `8fadc72eb1ac4277`, 3 of 6 rows saved and 3 failed, with these reasons: row 4 "No customer matches Nobody Ltd", row 5 "No product matches Unknown Product", row 6 "Quantity must be a whole number from 1 to 10000". Claude also warned that re-sending the whole CSV would duplicate rows 1 to 3 (`claude.png`).
- **ChatGPT (custom MCP plugin "Stockroom Step 12", added through Plugins > Add > Add custom MCP server, then OAuth consent and "Always allow" by the owner):** imported a 5-row CSV. Result: import `2015d13b86cc4423`, 1 row saved (Faisal Traders, Mango Juice 1L, 12) and 4 failed: Karachi Mart "Customer not found", Ghost Traders "Customer not found", Fake Product "Product not found", quantity `xyz` "must be 1-10,000" (`chatgpt.png`). Karachi Mart was meant as a good row but is not one of this company's customers, which is a mistake in my test data, not a server bug.
- Both imports finished within about 20 seconds, and the clients called `get_import_status` on their own until the import was finished.

## Test results

- `test/imports.test.ts` (14 tests): CSV splitting and quoting, header, size and row-count checks, batches of 50, an immediate answer with an import id (only an admin may start one), a bad header refused before anything is created, good rows saved and bad rows recorded with a reason, **the same message delivered twice creates no duplicate order**, a message with no tenant envelope dropped without touching data, dead-lettered rows marked failed so the import still finishes, **the import stopped when the user was demoted before the batch ran**, **the import stopped when the user was removed from the company**, one company never sees another's import (and a member cannot see an admin's), a message from company A cannot write into company B, and the same flow on a company with its own database.
- First full `npm test` (real Neon test branch `step-12-test`, Workers runtime): 8 of 11 files passed and 3 failed, all because of my tests, not the server. Two files (`security.test.ts`, `sales.test.ts`) compare the database's tables with a fixed list that did not yet contain the new `imports` and `import_rows` tables (both have forced row-level security and a policy); I added them to the lists. The third was the Durable Object rate-limit test using a made-up year-1970 time, which the cleanup alarm wipes with the real clock (the same bug as in step 11); I used step 11's fixed test, and its `vitest.config.ts` setting that ignores only the deliberate "belongs to another user" error.
- Re-run of those three files after the fixes: **3 files, 40 tests passed, 0 failed**. Together with the 8 files that passed in the first run, that is **11 test files and 165 tests, all green** (the full run took about 27 minutes, the re-run about 12). `npm run typecheck` (including the widgets) passes.
- Why the suite is slow: it uses a real Neon database, and from this computer opening one connection to Neon takes 1 to 3 seconds (a query on an open connection about 0.1 second), while every tool call opens a new one. I tried a local Postgres with pgvector in Docker: it only brought the full run from about 27 to 19 minutes and 7 tests failed there (the search results and the owner-role checks differ from Neon), so I did not keep it. Real Neon stays the reference. While working, run one file, for example `npx vitest run test/imports.test.ts`.

## Not tested live / known limits

- I did not look at the queue or the dead-letter queue in the Cloudflare dashboard (Workers & Pages > Queues). From the CLI, `wrangler queues list` showed the import queue with its producer and consumer and the dead-letter queue with its consumer and no pending messages.
- I did not force a real retry or a real dead-letter delivery on the live queues; retries, the dead-letter consumer and idempotent redelivery are covered by tests in `test/imports.test.ts`.
- I did not remove or demote the test user while a live import ran; that case is covered by the two authority tests.
- I did not import more than 50 rows live (more than one batch); batch splitting is covered by a unit test.
- I did not run the clients as a second user in another company; cross-company separation is covered by the tests.
- This step has no `scripts/check-architecture.sh` (the README only asks for it from step 17).
- The test account, the Cloudflare resource deletions and the Neon branch deletions were done with the owner's approval.

## Reflection

> Draft written by Claude from this step's notes, at my request. Reword it in my own words before submitting.

- **What I learned:** A queue lets a tool answer at once with an import id while the rows are saved in the background, and because delivery is at least once, every write in the consumer has to be safe to run twice.
- **What was hard and how I got past it:** The free plans ran out: 10 Neon branches and 10 Hyperdrive configs. I had to decide which old resources to delete and accept that some earlier steps would stop working.
- **What I will learn next on my own:** How to size batches and retries for much larger imports, and how to watch the dead-letter queue in production.

## Submission checklist

- [x] Your fork is synced with the bootcamp repo (merged the latest bootcamp updates on 2026-12-11)
- [x] All code for this step is in `step-12-queues/` (committed and pushed to my fork)
- [x] No secrets are committed (`.dev.vars.example` only)
- [x] The server is deployed to my own Cloudflare account and the `/mcp` URL works
- [x] Tenant isolation: every queue message carries the tenant envelope, the consumer re-checks it before writing, and an import can't write into another company (tests "drops a message with no tenant envelope", "does not let a message from company A write into company B", "never shows one company's import to another")
- [x] Authority at run time: tests remove the user and demote the user before a batch runs, and the batch is refused instead of written
- [x] It works in claude.ai
- [x] It works in ChatGPT (custom MCP server)
- [x] Screenshots are committed in this step's folder: `claude.png` and `chatgpt.png`, showing a bulk import and its status with failed rows
- [x] NOTES.md starts with this step's live `/mcp` URL
- [x] Reflection (draft, to be reworded in my own words): see below
- [x] Tagged `step-12-done` and pushed
- [ ] Submitted once through the form (not done)

## Status of the live server (2026-12-10)

I deployed this step as its own Worker, `learn-mcp-step-12`, and tested it live in Claude and ChatGPT; the `claude.png` and `chatgpt.png` screenshots in this folder were taken while it was live.
Later, to stay inside Cloudflare's free-plan limits (10 D1 databases and 10 Hyperdrive configs per account), I deleted its D1 sign-in database and its Hyperdrive configs to make room for the next steps, so its URL now asks for sign-in but can no longer sign anyone in or reach its data.
The code, migrations, `step-12-done` tag and screenshots stay in the repo, and the step can be redeployed with `npm run deploy` after recreating those resources (see [costs and cleanup](../docs/costs-and-cleanup.md)).
Steps 16, 17 and 18 were redeployed on 2026-12-10 to a second free Cloudflare account and are live again; steps 19 to 21 stay on my main account.
