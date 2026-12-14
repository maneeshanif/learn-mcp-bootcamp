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

## Second pass (screens, extras, eval, security, client role-play)

Written by Claude in a project thread on 2026-12-06 at the learner's request. **Not deployed and not tested yet**: the typecheck, the widget build and the architecture check pass, but the test suite needs the Neon test branch (`OWNER_TEST_URL`), which that session did not have. Run the tests and deploy before ticking anything below.

### The client

Stockroom Inventory for a **small neighbourhood medical store** (pharmacy) in Karachi: one owner who is also the manager, two or three counter staff, 300 to 1,500 products, five to ten distributors who visit or take orders by phone or WhatsApp. The client in `CLIENT.md` is **Babar Ali**, owner of Al Noor Medical Store in Sector 20, Landhi Industrial Area, Karachi: a real store owner I showed the app to on 4 December 2026 (stock counts and the dashboard; his words: "Top notch, munna"). He is on a free two-month trial; after it I will ask him for Rs 1,000 per month (not agreed yet). He asked to use it from WhatsApp instead of Claude: that is future work, not built (an MCP server has no WhatsApp client; it would need a WhatsApp bot in front of the same tools). My plan: first an email alert with Resend, then a WhatsApp message about what is low and expiring; the design is still to brainstorm (see CLIENT.md). The acceptance tests are still to do with him.

### Screens (Core row "Screens in the chat")

| The user says | Tool the model picks | Screen |
| --- | --- | --- |
| "What is running low?", "How much paracetamol 500 do we have?" | `list_stock` | Stock table (`widgets/stock-table`), with All / Low only and a product search |
| "How is the stockroom?", "Morning check", "Dashboard" | `show_inventory_dashboard` | Inventory dashboard (`widgets/inventory-dashboard`): four KPIs, the items most below their reorder point, the latest purchase orders |
| "Reorder the low items", "Prepare the restock" | `show_reorder_form` | Reorder form (`widgets/reorder-form`): low items grouped by supplier with suggested quantities; a manager places one purchase order per supplier from it |
| "Show PO-...", "Order 60 Omeprazole from Indus", "The delivery came, batch OMP-2512, expiry 01/2028" | `get_purchase_order`, `create_purchase_order`, `receive_purchase_order` | Purchase-order card (`widgets/po-card`) with a Mark received button |

`get_inventory_kpis`, `list_suppliers`, `list_purchase_orders` and `list_expiring_stock` stay text only. Every screen's facts are also in the text result, so a client without screens loses nothing. The two write tools now also go through the per-user rate limit, and inventory text that carries supplier or product names is marked as data (`markUntrusted`).

## Niche pass (pharmacy: batches and expiry)

Written by Claude in a project thread on 2026-12-08. **Tested locally, not deployed.** What it checked first: the second pass applied cleanly and, against a local Postgres with pgvector (standing in for the Neon test branch), `npm run typecheck`, `npm run check:architecture` and the full `npm test` passed (21 files, 272 tests). One real problem: a fresh `npm install` failed (peer conflict between `better-auth` 1.7.29 and `@better-auth/oauth-provider` 1.7.30), because step 21 had no `package-lock.json`. Fixed by adding step 20's lockfile with the name changed.

**Niche chosen: a neighbourhood medical store, with a kiryana (general store) as the backup** (reasons in `CLIENT.md`, "Why this niche"). A pharmacy's second-biggest stock loss after running out is medicine expiring on the shelf, which the first version could not see, so this pass adds:
- `db/migrations/0018_batches_expiry.sql`: `stock_batches` (batch number, expiry date, quantity, the delivery it came on), `org_id` and forced row-level security.
- `list_expiring_stock` (read-only, staff and manager): batches expired or expiring within N days, soonest first, with the money at risk at cost.
- `receive_purchase_order` takes optional `batches` (product, batch number, expiry date). It refuses an expired or impossible date, a product that is not on the order, and a batch number already recorded with another date; any refusal rolls the whole delivery back.
- The `weekly-reorder-review` skill (1.1.0) now has an expiry step.
- A sample medical store: `npm run db:seed:pharmacy -- <orgId> [dev|deploy]` loads 4 fictional distributors, 24 generic medicines and baby or first-aid items, stock levels (about 10 low) and batches whose expiry dates are counted from today (2 expired, several within 30 days). Use a new company for it: it refuses one that already has suppliers.
- `test/pharmacy.test.ts` (8 tests, including a cross-tenant one), SECURITY.md rows 18 and 19, eval prompts renamed to the sample store with three expiry prompts.

Results after this pass, same local database: full `npm test` passed (22 files, 283 tests), typecheck and architecture check pass.

To make it live: `npm install`, `npm run db:migrate:all -- staging` and `-- production` (applies 0018), deploy staging, run `npm run evals:inventory`, deploy production, then create a new company for the demo and run `npm run db:seed:pharmacy -- <orgId> deploy`.

### The extras we chose (and why)

**1. Know-how: the `weekly-reorder-review` skill plus the company playbook** (`skills/weekly-reorder-review/`, Skills over MCP, step 10)
- **Need:** a medical store orders on fixed days, must catch near-expiry stock while the distributor still takes it back, and each store has its own rules (keep two weeks of insulin, never overstock short-expiry syrups, the owner approves anything over a set amount). The staff who run the check change from week to week.
- **Why something simpler is not enough:** a tool can return the low items, but it cannot carry the store's own way of deciding. Without the skill every staff member asks differently and the model reorders blindly. The skill gives the same steps every week (dashboard, open orders, reorder form, expiry check, supplier lead times, approvals) and reads the store's rules from its own playbook, served only to that store.
- **Running cost:** nothing extra. The skill is a static file in the Worker; the playbook is one row in Neon and one read per review.
- **Fallback:** clients that do not load skills still have `get_company_playbook` and the same tools; the skill tells the model to use it.

**2. Self-serve plans and billing** (step 20, carried over and now covering the inventory tools)
- **Need:** Stockroom sells this to many small stores, each paying monthly. Every tool call, including the new inventory ones, is counted per company and checked against its plan.
- **Why something simpler is not enough:** invoicing by hand works for one bespoke client, not for dozens of shops paying a few thousand rupees each. The plan check also stops one store from running up costs that the others pay for.
- **Running cost:** the meter is one Durable Object call per tool call (fractions of a cent per thousand); Stripe takes a fee per payment. Stripe stays in **test mode**; a real launch in Pakistan would need a local payment gateway, which is out of scope.

### Extras we left out (one line each)

- **Reference data and starter prompts:** the skill already gives staff one clear way to run the weekly check.
- **Company sign-in (SSO):** a three-person shop has no identity provider.
- **Enterprise tier (dedicated database):** no small store needs its own database; the carried-over Acme database stays only for the tests.
- **Search by meaning:** the store has no long documents to search yet; supplier terms are a few lines.
- **Fast, slightly stale data (KV):** stock must be exact; only settings and the plan are cached, as before.
- **Consistent per-user state:** the reorder form builds the order on one screen, so no draft across messages is needed.
- **Background work (CSV import):** worth adding when a store moves its first full stock count in; not needed for the first month.
- **Multi-step job with waiting (approval workflow):** the owner is the manager, so there is no one to wait for.
- **Long-running work (stock valuation report):** the dashboard numbers are enough for a small shop.
- **Events (`stock.low`):** stock only changes through purchase orders today (sales do not reduce it yet), so a low-stock event would never fire.
- **Directory listing:** Stockroom sells directly to stores first.

### Architecture

```mermaid
flowchart LR
  U[Staff or owner in Claude / ChatGPT] -->|MCP over HTTPS, OAuth token| W[Worker learn-mcp-step-21 /mcp]
  W --> A[Better Auth + D1: users, stores, roles]
  W --> T[tenant module: company from the token, role re-read]
  T --> H[Hyperdrive] --> N[(Neon: products, suppliers, stock_levels, stock_batches, purchase_orders, forced RLS)]
  W --> M[CompanyMeter Durable Object: plan usage]
  W --> R[UserState Durable Object: write rate limit]
  W --> S[skills: weekly-reorder-review + company playbook]
  W --> UI[ui:// screens: stock table, reorder form, PO card, dashboard]
```

### Setup for a new store

1. The owner signs in once through the connector; the first sign-in creates their company with them as admin (manager).
2. Load the store's distributors and starting stock (for the demo: `npm run db:seed:pharmacy -- <orgId>`; for a real store, adapt `scripts/seed-pharmacy-lib.ts` to its list; a CSV import is the next extra to add).
3. The owner writes reorder rules and the approver in the playbook (`update_company_playbook`).
4. The owner invites staff with `invite_member` (they join as members, which means staff).
5. Add the connector in Claude or ChatGPT on each counter computer or phone.

### Known limits and fallbacks

- Sales at the counter do not reduce stock yet; stock changes only when a purchase order is received. A store would need its sales or a daily count connected.
- Batches record what was received; selling at the counter does not reduce them, so a batch can show stock that was already sold. Stock counted before batch tracking has no expiry on record.
- Prescriptions and the controlled-drugs register are out of scope; the store keeps them as today.
- No tool to cancel a purchase order (see SECURITY.md).
- Clients without screens get the same facts as text; clients without skills use `get_company_playbook`.

### Three-minute demo script

1. (0:00) "Which store am I in?" -> `list_my_companies`.
2. (0:20) "Give me a morning check of the stockroom" -> inventory dashboard.
3. (0:50) "What is running low?" -> stock table, switch to Low only.
4. (1:10) "What expires this month? Anything already expired?" -> expiry list (2 expired batches first, then the money at risk).
5. (1:30) "Reorder the low items" -> reorder form, change one quantity, place the order for one distributor.
6. (2:05) "The delivery for that order came, batch OMP-2512, expiry 01/2028" -> purchase-order card shows it received; the batch is recorded.
7. (2:40) Say in one line how the server stops another store from seeing this order.

### Price (my assumption, check before quoting it)

Suggested: **Pro plan, $29 a month (about Rs 8,000)** per store, 5,000 tool calls a month. A store doing a daily check and a weekly reorder uses a few hundred calls a month. Costs behind it: the Workers Paid plan ($5 a month for the whole account, shared by every store), Neon (free plan for a pilot; a paid plan, shared by every store, once there are several), Durable Object and KV calls that cost cents per store. With 10 stores the platform cost per store is well under $5, so $29 leaves room for support time. Check the current figures on [Cloudflare Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/) and [Neon pricing](https://neon.com/pricing) and write the real numbers here. Whether a Karachi store would pay this is exactly what the client talk in `CLIENT.md` must test.

### Evaluation (25 prompts)

`evals/inventory-prompts.json`: 25 prompts from a store helper and the owner, using the sample medical store's names (three are expiry questions), each with the expected tool, arguments and screen. Run it with `npm run evals:inventory` (needs `ANTHROPIC_API_KEY`, `STAGING_MCP_URL`, `STAGING_MCP_TOKEN` in `.dev.vars`, and the new code deployed to staging). The automated run is not done (no API key); the manual run is below.

| Run | Where | Right tool | Right screen | Notes |
| --- | --- | --- | --- | --- |
| not run | `npm run evals:inventory` | | | No Anthropic API key |
| 2026-12-10 | claude.ai, by hand (22 of 25) | 20/22 | | 2 blocked by a skill permission prompt; see `evals/manual-run-2026-12-10.md` |
| not run | ChatGPT, by hand | | | |

### Required reading


After reading [Sell the work, not the software](https://agentfactory.panaversity.org/from-skills-to-income/sell-the-work-not-the-software/): I am the founder of Conclave AI, which makes automations, agentic apps and custom apps, and I sell SaaS. Its operations are paused for now because of funding; once I have some savings I will invest in it again. The first work I will sell is not "software" but a result for one shop: **stock that never runs out and medicines that are returned before they expire**, delivered as Stockroom Inventory for small neighbourhood medical stores in Karachi. My first customer is Babar Ali (Al Noor Medical Store, Landhi): a free two-month trial, then a planned **Rs 1,000 per store per month** (he has not agreed yet; I will visit him soon). He asked for it on WhatsApp too, so that is the next thing to build. After this I am creating more MCP apps for clients: a hospital management system (I plan to meet a doctor first) and a dashboard for local medspas, which I am already working on but need a real client to finish.

### Links

- Project defence video: https://youtu.be/u6WLBao0mTs
- Three-minute demo video: `step-21-demo.mp4` in this folder (72 s, captioned, no voice; recorded on production on 8 Dec 2026). Upload it (YouTube unlisted or Google Drive) and add the link here: _add the link_

## Client testing, pharmacy niche (2026-12-08, production, Al-Noor Medical Store (demo))

- **claude.ai (connector "stockroom step 21"):** asked for a morning check and got the inventory dashboard (24 products, 10 low, 849 units, 0 open orders). "What is running low?" showed the stock table filtered to low items. "What expires in the next 30 days?" called `list_expiring_stock`: 2 expired batches (LOP-2401, IBU-2402) and 4 expiring (MVS, AZI, PCS, GRW), Rs 7,800 at cost, the same numbers as `test/pharmacy.test.ts`. "Reorder the low items from Clifton Health Wholesale" showed the reorder form; I placed PO-20261208-CB8E9A (Rs 34,400) from the form, then received it with batches AMX-2512, AZI-2512 and GLS-2512 and their expiry dates. Claude reminded me to sell the old AZI-2402 batch first. (`claude.png`)
- **ChatGPT (plugin "stockroom step 21"):** the dashboard now showed 7 low, 949 units and the received PO; the expiry check gave the same 2 expired and 4 expiring batches and Rs 7,800; the reorder form for Shifa Medical Distributors opened with 3 items (Rs 18,780). I did not place that order. (`chatgpt.png`)

## Client testing, first pass (2026-12-05)

- **claude.ai (connector "stockroom step 21"):** I found a real bug first: `list_stock`, `list_suppliers` and `list_purchase_orders` returned the rows only in `structuredContent` and a one-line count in the text, so the client could say "5 items are low" but not which, and refused to order. I put the rows in the text too and redeployed. Then, in a fresh chat: it listed "star 21 company" (admin, shared), showed the KPIs (13 products, 5 low, 1,376 units, 0 open orders), listed the low stock and created purchase order PO-20261205-157B73 for 200 units of Tea Leaves 900g from Karachi Grain Traders. A follow-up received it: stock went from 10 to 210 and the product was no longer low (`claude.png`). I clicked nothing for the owner: the owner approved the connector's permission prompt.
- **ChatGPT (custom MCP plugin "stockroom step 21", opened with "Try in chat"):** companies, KPIs (13 products, 4 low after the receive, 1,576 units, 0 open orders), the four remaining low-stock products with supplier and reorder point (`chatgpt.png`).
- I did not run create/receive in ChatGPT and did not connect either client to staging.

## Test results

- Full `npm test` (20 files, 262 tests): **261 passed, 1 failed** - the rate-limit test "makes the 21st write tool call return a recoverable error" timed out at 60 s, because 22 calls each open a database connection to the new Neon project (about 2.5 s each from this machine). It is a latency problem, not a logic one; I gave that one test a 180 s timeout and re-ran `test/user-state` (13 passed). I did not re-run the whole suite after that change.
- `npm run typecheck` and `npm run check:architecture` pass.
- Mistakes found by my first runs were in the tests, not the server: the inventory SQL test regex did not accept an INSERT's `(org_id, ...) VALUES ($1, ...)`, the sales test's table list lacked the five new tables, and the tenancy KV test expected only the settings key (step 20 also caches the plan, under `org:<id>:plan`).
- This machine's network dropped now and then ("proxy request failed", "No such host"); those runs were repeated.

- Real Neon run, 2026-12-08 (on my PC): `npm run typecheck` and `npm run check:architecture` pass. The first full `npm test` against Neon gave 149 passed, 15 failed and 119 skipped; the failures were in test setup, where my PC could not resolve the Neon host ("No such host is known"). The re-run result is not recorded, so run `npm test` again before submitting. Migration 0018 is applied on staging and production, and production runs version c6722123.

## Not done / not tested

- The 25-prompt eval could not run automatically (no ANTHROPIC_API_KEY), so I ran it by hand in claude.ai on 2026-12-10; see "Evals (2026-12-10)" below.
- Not decided: whether to remove the carried-over sales code. It stays for now; decide after the client talk.
- No project defence video, no run of `MANUAL-TEST-PLAN.md`, no real client talk.

## Reflection


- **What I learned:** The capstone was about choices, not technology: picking a niche (a neighbourhood medical store), building only what it needs (expiry tracking, the weekly review) and saying no to extras it does not.
- **What was hard and how I got past it:** A fresh npm install failed without a lockfile, and the first version could not see expiry dates, which matter most to a pharmacy. Talking through the client's real problem changed what I built. My manual eval showed that a purchase order was placed with no confirmation, so I added a typed "order" confirmation; and the Stripe upgrade did nothing until I gave step 21 its own webhook endpoint.
- **What I will learn next on my own:** Email and WhatsApp alerts for Babar Ali's store, and more MCP apps for clients: a hospital management system and a medspa dashboard.

## Submission checklist

- [x] Your fork is synced with the bootcamp repo (merged the latest bootcamp updates on 2026-12-11)
- [x] Core code for this step is in `step-21-capstone-mcp-app/` (capstone design items above are not done)
- [x] No secrets are committed (`.dev.vars.example` only)
- [x] Staging and production are deployed to my own Cloudflare account and the production `/mcp` URL works
- [x] Tenant isolation: every inventory table has `org_id` and forced row-level security; the cross-tenant suites pass
- [x] At least two justified extras: the weekly-reorder-review skill with the playbook, and self-serve plans and billing (see above; not tested yet)
- [ ] `CLIENT.md` (role-play written, your real notes and results still to fill in); 25-prompt eval: run by hand in claude.ai on 2026-12-10, 20 of 22 run passed (see `evals/manual-run-2026-12-10.md`)
- [x] It works in claude.ai
- [x] It works in ChatGPT (custom MCP server)
- [x] Screenshots showing at least three screens chosen from intent in Claude and in ChatGPT (dashboard, stock table, expiry list, reorder form, received PO)
- [x] Demo video: shown in the step 21 video, https://youtu.be/u6WLBao0mTs
- [x] Required reading paragraph (see "Required reading")
- [x] NOTES.md starts with this step's live `/mcp` URL
- [x] Project defence video: https://youtu.be/u6WLBao0mTs
- [x] Reflection: see below
- [x] Tagged `step-21-done` and pushed
- [x] Submitted once through the form

## Evals (2026-12-10)

`npm run evals:inventory` needs an Anthropic API key, which I don't have, so I ran the 25 inventory prompts by hand in claude.ai against the live server (the zero-cost route). I ran 22 (three would have changed live stock or created more purchase orders): 20 passed, 2 were blocked before any tool call by a skill-file permission prompt, and none picked a wrong tool. Results, and what I will change, are in `evals/manual-run-2026-12-10.md`. The run created one real purchase order in the demo data (PO-20261210-300BA7), which showed that `create_purchase_order` has no confirmation step.

Fixes after the eval (2026-12-10, evening; deployed to production the same night, see below): `create_purchase_order` now needs the person to type "order" (step 16 confirmation pattern, also in the reorder form), and a supplier-filtered reorder form names the suppliers that do have low items. Tests cover both. See `evals/manual-run-2026-12-10.md`.

## Production deploy of the eval fixes (2026-12-10)

- `npm run deploy:production` from commit e7a1f5e. Previous version `c6722123-8e40-4617-b3d4-bc3c7201ca66`, new version `647f2c48-a8f9-40ba-a297-5498f1b7d6a5`.
- Rollback if needed: `npm run rollback:production -- c6722123-8e40-4617-b3d4-bc3c7201ca66` (code only; no data or schema changed).
- Checked live in claude.ai: asking to order 5 strips of Omeprazole 20mg made `create_purchase_order` show the confirmation form ("This will place a purchase order with Indus Pharma Supply for: 5 x Omeprazole 20mg capsules (strip of 14) ... To confirm, type: order"). I declined it, and the server reported that nothing was changed. Screenshot: `claude-po-confirmation-2026-12-10.png`.

Stripe in production (2026-12-11): my first test-card payments did not change the plan, because step 21 had no Stripe webhook endpoint of its own (only step 20 had one). After I added a test-mode endpoint for step 21 (`/stripe/webhook`) with its own signing secret, a new test payment moved the demo store from Free to Pro, shown in the defence video. Checked again on 2026-12-14 with `get_my_plan`: Pro, active, 85 of 5,000 units used (screenshot: `stripe-pro-plan.png`).
