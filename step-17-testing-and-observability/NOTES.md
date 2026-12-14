**Live server:** https://learn-mcp-step-17.anees-stockroom.workers.dev/mcp

# Step 17 notes

Worker `learn-mcp-step-17`. Sign-in test account: `step17.tester@example.com` (its password is in the git-ignored `.dev.vars.test-account`, not committed). The account is admin of "star 17 company" (shared tier, org id `944e9684-b8c9-495e-9b99-4aa819c85dd7`), seeded with the demo sales data (16 customers, 13 products, 144 orders) on the live Neon branch.

Resources made for this step (none shared with step 16): D1 `learn-mcp-step-17-auth` (00377f68…), KV namespace `learn-mcp-step-17-settings` (572c7f01…), Queues `learn-mcp-step-17-order-imports`, `-order-imports-dlq`, `-events` and `-events-dlq`, Hyperdrive `learn-mcp-step-17` (a26d160d…, shared database) and `learn-mcp-step-17-acme` (4353d465…, Acme's dedicated database), both with query caching off, the Workflow `learn-mcp-step-17-sales-report`, and Neon branches `step-17` (live, from `step-16`) and `step-17-test` in the project `stockroom-mcp-13`. Fresh `BETTER_AUTH_SECRET` and `REQUEST_STATE_KEY` are Wrangler secrets.

Limits I hit (the owner approved the deletion): the Cloudflare account was at 10 D1 databases and 10 Hyperdrive configs, so the owner approved deleting the D1 database `learn-mcp-step-07-auth` and the Hyperdrive pair `learn-mcp-step-12` / `-acme`. **The live step 7 and step 12 Workers can no longer sign in or reach their database.** Earlier deletions are in the step 13 to 16 notes.

## What this step adds

- Tests and observability from the step README: `TESTING.md` (test plan), `OBSERVABILITY.md`, `ARCHITECTURE.md` with `scripts/check-architecture.sh` (8 rules), `test/observability.test.ts`, spans and structured log lines (`src/log.ts`), Workers Logs and tracing switched on in `wrangler.jsonc`, and an eval script (`npm run evals`).
- `/mcp` stays stateless (`createMcpHandler`); no `McpAgent`.
- Fixes brought over from step 16 (they were found there): `cancel_task`'s first call (asking for confirmation) failed output validation, so its output schema now allows the confirmation fields; a late "failed" report from the event consumer could overwrite a `delivered` row, so `SET_DELIVERY_SQL` never overwrites a delivered row; the report and event tool texts include their data (some clients show the model only the text).

## Client testing (done on the live deployment)

- **claude.ai (connector "stockroom step 17"):** asked to list my companies, give the 2026 sales summary and the last 5 audit log entries. It used only this connector: company "star 17 company" as admin on the shared tier, the sales chart widget, Rs 520,240 from 144 orders, best month July (Rs 69,250), and an empty audit log (`claude.png`).
- **ChatGPT (custom MCP plugin "stock room step 17"; the sign-in was done by the owner):** listed the company, showed the sales chart and monthly figures (same totals), and listed the 5 most recent orders (SO-1107 down to SO-1071) (`chatgpt.png`).
- These were read-only checks. I did not run a write, a confirmation or a task in the clients for this step.

## Test results

- First full `npm test`: 9 failed, 206 passed of 215. All were the step 16 problems above (member tokens for the wrong company, table lists, a rate-limit test using a made-up clock, `cancel_task` output validation).
- After bringing over the step 16 fixes: **16 files, 215 tests, all passed**. `npm run typecheck` and `npm run check:architecture` pass (all 8 rules hold).

## Not done / not tested

- `npm run evals` (the model-in-the-loop evals) was **not run automatically**: it needs a Claude API key I do not have. I ran the prompts by hand in claude.ai instead on 2026-12-10 (see "Evals (2026-12-10)" below).
- I did not look at Workers Logs or traces in the Cloudflare dashboard, so I have not seen the spans arrive; the code and `test/observability.test.ts` cover them.
- Writes, confirmations and tasks were not exercised in the clients here (they were in steps 13 to 16).
- I did not run the clients as a second user in another company; cross-company separation is covered by the tests.

## Reflection


- **What I learned:** When coding agents write most of the code, I govern its shape with architecture rules that a script checks in CI, plus tests in the Workers runtime, evals and traces.
- **What was hard and how I got past it:** 9 tests failed at first, all from problems found in step 16 that were not yet copied over. Porting the fixes in a separate change made every test pass. Later, my manual eval showed that product search found nothing for "rice" or "tea": no product had an embedding on the live branch and the query skipped them. I fixed the query, added a regression test and backfilled the embeddings.
- **What I will learn next on my own:** How to run evals regularly in CI without spending too much, and how to read traces to find slow tool calls.

## Submission checklist

- [x] Your fork is synced with the bootcamp repo (merged the latest bootcamp updates on 2026-12-11)
- [x] All code for this step is in `step-17-testing-and-observability/`
- [x] No secrets are committed (`.dev.vars.example` only)
- [x] The server is deployed to my own Cloudflare account and the `/mcp` URL works
- [x] Tenant isolation: the cross-tenant suites pass (`test/tenancy/`, `test/security.test.ts`)
- [x] Architecture check passes (`npm run check:architecture`)
- [x] Evals run and results saved (by hand in claude.ai on 2026-12-10, 18 of 23 passed on the first run, 19 after the search fix; see `evals/manual-run-2026-12-10.md`)
- [x] It works in claude.ai
- [x] It works in ChatGPT (custom MCP server)
- [x] Screenshots are committed in this step's folder: `claude.png` and `chatgpt.png`
- [x] NOTES.md starts with this step's live `/mcp` URL
- [x] Reflection: see below
- [x] Tagged `step-17-done` and pushed
- [x] Submitted once through the form

## Moved to a second Cloudflare account (2026-12-10)

I first deployed this step on my main account and tested it live in Claude and ChatGPT (the `claude.png` and `chatgpt.png` screenshots here). Later, to stay inside Cloudflare's free-plan limits (10 D1 databases and 10 Hyperdrive configs per account), its Hyperdrive configs were deleted to make room for later steps, so that URL stopped reaching Neon.
On 2026-12-10 I redeployed it to a second free Cloudflare account, and it is live again at **https://learn-mcp-step-17.anees-stockroom.workers.dev/mcp**.
There it has its own D1 sign-in database (with the old users and companies imported), KV namespace, queues with dead-letter queues, Workflow, and two new Hyperdrive configs with caching off on this step's existing Neon branch; no connection string is a Worker secret.
Steps 19 to 21 stay on my main account.
Re-tested on 2026-12-10 after the move: `get_sales_summary` returned real data (Rs 520,240 from 144 orders) through the new URL in Claude (`claude-live-2026-12-10.png`) and ChatGPT (`chatgpt-live-2026-12-10.png`).

## Evals (2026-12-10)

`npm run evals` needs an Anthropic API key, which I don't have, so I ran the 30 prompts by hand in claude.ai against the live step 17 server (the zero-cost route). I recorded 23: 18 passed, 3 failed (4, 12, 18) and 2 reasonably asked first (15, 19). I skipped 5 that would change real data or send invitations, and 29 and 30 are not recorded because the browser stopped and my Claude usage was near its limit. The biggest finding is that `find_products` returned nothing for "rice" and "tea" although both sell, which also made prompt 12 fail. Full table and next steps: `evals/manual-run-2026-12-10.md`.

## CI (2026-12-10)

The GitHub Actions workflow `.github/workflows/step-17-ci.yml` now runs the architecture check, typecheck and all tests on every push against a throwaway pgvector Postgres started inside the runner, so it needs no secrets and never touches Neon. Run 48665226051 passed (green).

Search fix (2026-12-10, evening): `find_products` skipped every product without an embedding, and none had one on the live branch. Fixed the query (name words still match), added a regression test, backfilled the embeddings with `npm run embed`, deployed, and re-ran eval prompts 6 and 12 in claude.ai: both pass.
