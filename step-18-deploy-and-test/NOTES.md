**Live server:** https://learn-mcp-step-18.anees-stockroom.workers.dev/mcp

Staging (not used by the clients): https://learn-mcp-step-18-staging.manees7865.workers.dev/mcp

# Step 18 notes

Two deployed environments, each with its own Worker and its own data (see `ENVIRONMENTS.md`): production is the Worker `learn-mcp-step-18`, staging is `learn-mcp-step-18-staging`. Sign-in test account on production: `step18.tester@example.com` (its password is in the git-ignored `.dev.vars.test-account`, not committed). The account is admin of "star 18 company" (shared tier, org id `d69ccd7f-a582-45c0-a969-9c3f57787b61`), seeded with the demo sales data (16 customers, 13 products, 144 orders) on the production Neon branch. Staging has no account or demo data yet.

Resources made for this step (none shared with step 17, and none shared between staging and production):
- **Production:** D1 `learn-mcp-step-18-auth` (fc77f2a9…), KV namespace `learn-mcp-step-18-settings` (e22d9667…), Queues `learn-mcp-step-18-order-imports`, `-order-imports-dlq`, `-events`, `-events-dlq`, Hyperdrive `learn-mcp-step-18` (bf920ccf…, shared database) and `learn-mcp-step-18-acme` (0f4e79d2…, Acme's dedicated database), the Workflow `learn-mcp-step-18-sales-report`, and Neon branch `step-18` (from `step-17`).
- **Staging:** D1 `learn-mcp-step-18-staging-auth` (b4411beb…), KV namespace `learn-mcp-step-18-staging-settings` (4942da47…), the same four queues with `-staging-` in the name, Hyperdrive `learn-mcp-step-18-staging` (879dcbb5…) and `-staging-acme` (fb2afb5c…), the Workflow `learn-mcp-step-18-staging-sales-report`, and Neon branch `step-18-staging` (from `step-17`).
- **Tests:** Neon branch `step-18-test`.
- All Hyperdrive configs have query caching off. Each environment has its own `BETTER_AUTH_SECRET` and `REQUEST_STATE_KEY` as Wrangler secrets (different values per environment). The auth migrations were applied to both D1 databases and the Neon migrations (up to 0015) to every branch.

Limits I hit (the owner approved every deletion): the Cloudflare account was at 10 D1 databases and 10 Hyperdrive configs, and the Neon project at its 10-branch limit, so the owner approved deleting the D1 databases `learn-mcp-step-08-auth` and `learn-mcp-step-09-auth`, the Hyperdrive pairs `learn-mcp-step-13` and `learn-mcp-step-14` (each with `-acme`), and the Neon branches `step-13-test`, `step-14-test` and `step-15-test`. **The live step 8, 9, 13 and 14 Workers can no longer sign in or reach their database.** (I first miscounted the free slots, which is why the owner was asked twice.) Earlier deletions are in the step 13 to 17 notes.

## What this step adds

- Three environments (dev, staging, production) in one `wrangler.jsonc`, deployed with `npm run deploy:staging` and `npm run deploy:production`; the plain `deploy` script refuses to run.
- Release documents: `ENVIRONMENTS.md`, `RELEASE.md` (versioning, gradual rollout, rollback), `CHANGELOG.md`, `MANUAL-TEST-PLAN.md`, and the pipeline file `.github/workflows/step-18-release.yml` (staging on merge, production after a reviewer approves).
- `/mcp` stays stateless (`createMcpHandler`); no `McpAgent`.
- Fixes brought over from steps 16 and 17: the `cancel_task` output schema, `SET_DELIVERY_SQL` never overwriting a delivered row, the richer tool texts, and the test fixes.

## Client testing (done on the live production deployment)

- **claude.ai (connector "stockroom step 18"):** asked to list my companies, give the 2026 sales summary and list the 3 latest orders. It used only this connector: "star 18 company" (admin, shared tier), the sales and orders widgets, Rs 520,240 from 144 orders and 877 units, best month July (Rs 69,250), weakest May (Rs 27,490), latest order SO-1107 (Rs 3,520) (`claude.png`).
- **ChatGPT (custom MCP plugin "stock room 18"; the sign-in was done by the owner):** the same three requests; it showed the company, the monthly table (same totals) and the recent orders starting with SO-1107 (`chatgpt.png`). The chart widget did not draw in my browser capture, so the screenshot shows the table and the order card.
- These were read-only checks. I did not run a write, a confirmation or a task in the clients for this step, and I did not connect either client to staging.

## Test results

- Full `npm test`: **16 files, 215 tests, all passed** (after bringing over the fixes from steps 16 and 17 before the run). `npm run typecheck` passes.

## Not done / not tested

- I did not run the release pipeline (`.github/workflows/step-18-release.yml`): there is no GitHub Environment or secret set up and nothing was pushed to trigger it.
- I did not do a gradual rollout (`wrangler versions upload` / `versions deploy`) or a rollback; both environments were deployed directly with `wrangler deploy`.
- I did not run the evals (`npm run evals`; no Claude API key) or the whole `MANUAL-TEST-PLAN.md`.
- Staging was only checked to answer (HTTP 401 without a token); no account, demo data or client test there.
- No custom domain was added.
- I did not run the clients as a second user in another company; cross-company separation is covered by the tests.

## Reflection


- **What I learned:** Staging and production must be separate Workers with separate data, and a release needs a checklist and a rollback plan before it needs speed.
- **What was hard and how I got past it:** The account limits again: 10 D1 databases and 10 Hyperdrive configs. Deleting old resources broke earlier steps' live servers, so I learned to plan resources across the whole project. In the end I moved steps 16 to 18 to a second free Cloudflare account, and ran a gradual rollout, a rollback and a release through GitHub Actions with my own approval.
- **What I will learn next on my own:** A real staging environment between CI and production, and an automated eval gate once I have Claude API credit.

## Submission checklist

- [x] Your fork is synced with the bootcamp repo (merged the latest bootcamp updates on 2026-12-11)
- [x] All code for this step is in `step-18-deploy-and-test/`
- [x] No secrets are committed (`.dev.vars.example` only)
- [x] Staging and production are deployed to my own Cloudflare account and the production `/mcp` URL works
- [x] Tenant isolation: the cross-tenant suites pass (`test/tenancy/`, `test/security.test.ts`)
- [x] Release pipeline run end to end with a manual approval (simplified: no staging, manual eval gate; run 48673777826 on 2026-12-10, approved by me, deployed and smoke-checked; see "Release pipeline (simplified, 2026-12-10)")
- [x] Gradual rollout and rollback tried (10% then 100%, then rolled back; see "Gradual rollout and rollback (2026-12-08)")
- [x] It works in claude.ai
- [x] It works in ChatGPT (custom MCP server)
- [x] Screenshots are committed in this step's folder: `claude.png` and `chatgpt.png`
- [x] NOTES.md starts with this step's live `/mcp` URL
- [x] Reflection: see below
- [x] Tagged `step-18-done` and pushed
- [x] Submitted once through the form

## Gradual rollout and rollback (2026-12-08)

Production Worker `learn-mcp-step-18`, run from this folder.

1. Current version before the drill: `8cdd4341-40da-47f4-9256-dfb399806990` (100%), from `npx wrangler deployments status --env production`.
2. Built and uploaded a new version without sending it traffic:
   `npm run build:skills && npm run build:widgets`, then `npx wrangler versions upload --env production --message "step-18 gradual rollout drill"` → new version `31d1d52b-035b-4ffe-9a67-da962beb13ce`.
3. Gradual rollout: `npx wrangler versions deploy 31d1d52b-035b-4ffe-9a67-da962beb13ce@10% 8cdd4341-40da-47f4-9256-dfb399806990@90% --env production -y`. Deployment status showed the split: 10% new, 90% old.
4. Full rollout: `npx wrangler versions deploy 31d1d52b-035b-4ffe-9a67-da962beb13ce@100% --env production -y` → 100% new.
5. Rollback: `npx wrangler rollback 8cdd4341-40da-47f4-9256-dfb399806990 --env production -y` → old version back at 100% (status: `(100%) 8cdd4341-...`).

What I learned: `versions upload` puts code on Cloudflare without traffic, so a release can be checked at a small percentage first; a rollback is one command and takes seconds, and it brings back code only (secrets, D1, KV and Neon data are not rolled back), so schema changes must stay backward compatible.

## Moved to a second Cloudflare account (2026-12-10)

I first deployed this step on my main account and tested it live in Claude and ChatGPT (the `claude.png` and `chatgpt.png` screenshots here). Later, to stay inside Cloudflare's free-plan limits (10 D1 databases and 10 Hyperdrive configs per account), its Hyperdrive configs were deleted to make room for later steps, so that URL stopped reaching Neon.
On 2026-12-10 I redeployed it to a second free Cloudflare account, and it is live again at **https://learn-mcp-step-18.anees-stockroom.workers.dev/mcp** (the `production` environment).
There it has its own D1 sign-in database (with the old users and companies imported), KV namespace, queues with dead-letter queues, Workflow, and two new Hyperdrive configs with caching off on this step's existing Neon branch; no connection string is a Worker secret.
Steps 19 to 21 stay on my main account.
The new server answers and its sign-in flow works; on 2026-12-10 the Claude and ChatGPT connectors were still being reconnected to the new URL, so a signed-in tool call through it is not yet recorded here (the earlier `claude.png` and `chatgpt.png` show the step when it ran on the first account).

## Release pipeline status (2026-12-10)

The test job of `.github/workflows/step-18-release.yml` now runs on every push against a throwaway pgvector Postgres in the runner (no secrets) and passes (run 48665225960, green). The staging and production deploy jobs only run once the repository variable `RELEASE_ENABLED` is `true` and the Cloudflare token for the second account, the account ID and a `production` environment with a required reviewer exist, so the end-to-end release with a manual approval is still not done.

## Release pipeline (simplified, 2026-12-10)

`.github/workflows/step-18-release.yml` now has two paths:

- Every push and pull request: typecheck, architecture check and tests against a throwaway pgvector Postgres in the runner (no secrets, no deploy).
- A manual run (`workflow_dispatch`) or a tag `step-18-release-*`: tests, then a **manual eval gate** (the latest manual eval run must pass at least 75 percent; step 18 serves the same tools as step 17, so it reads step 17's `evals/manual-run-2026-12-10.md`, 19/23), then the `production` job, which waits for my **approval** (GitHub Environment `production` with me as required reviewer), deploys with `npm run deploy:production` to the second Cloudflare account using the `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` repository secrets, and finishes with a smoke check that `/mcp` answers 401 and publishes its sign-in metadata.

What this simplified version leaves out, compared with the step's design:

- No staging environment in between: it goes from tests straight to the approval and production.
- No automatic model-in-the-loop eval (no Anthropic API credit): the gate reads a manual run, which is weaker because a person writes that file.
- No database migrations in CI, so no Neon owner connection string is stored on GitHub: migrations are run by hand before approving.

First release through it: run 48673777826 (manual run, 2026-12-10). Tests passed, the eval gate passed (19/23), I approved the `production` deployment on GitHub, the deploy to the second account succeeded, and the smoke check passed.

## Project defence

- Project defence video: https://youtu.be/BxVJk896zWw (one video covering steps 4, 8, 10, 15 and 18)
