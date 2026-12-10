# Step 06 notes

**Live MCP URL:** https://learn-mcp-step-06.manees7865.workers.dev/mcp

Step 5's sales server, made production-ready: it reaches Neon through **Hyperdrive** as a **least-privilege role**, every business table has **forced row-level security**, and three new tools page, summarize and write: `list_orders`, `get_sales_summary` and `create_order`. The step 5 tools (`describe_schema`, `answer_business_question`, `compare_designs`, `list_company_members`) are still there, and now run through the same safe path.

## What I built

| File | What it does |
| --- | --- |
| `db/migrations/0005_least_privilege_role.sql` | Creates the `stockroom_app` role in SQL with `NOBYPASSRLS` and no password, grants it read and write on the five business tables (no TRUNCATE, no schema changes), revokes TRUNCATE from the owner, and adds `orders.created_by`. |
| `db/migrations/0006_row_level_security.sql` | `ENABLE` and `FORCE ROW LEVEL SECURITY` on every business table, with one policy each for all roles: `USING` and `WITH CHECK` on `org_id = current_setting('app.tenant_id', true)`. |
| `src/db.ts` | `forTenant(ctx, fn)`: opens a transaction, runs `set_config('app.tenant_id', $1, true)` with the company from the verified token, runs the tool's queries, commits. Every tool uses it. |
| `src/queries.ts`, `src/order-tools.ts` | The SQL and the three new tools. |
| `scripts/connection.ts`, `migrate*.ts`, `seed-*.ts`, `dev.ts` | Owner-role migrations (which also set the connector's password), a seed that sets the company the way the Worker does, and a `dev` script that points the Hyperdrive binding at the dev branch. |
| `test/` | 62 tests in the Workers runtime against a real Neon branch (details below). |

Own resources for this step: Worker `learn-mcp-step-06`, D1 database `learn-mcp-step-06-auth`, Hyperdrive config `learn-mcp-step-06` (caching disabled), and Neon branches **`step-06`** (live, from `step-05`), **`step-06-dev`** and **`step-06-test`**. The only Wrangler secret is `BETTER_AUTH_SECRET`: the Worker holds **no connection string**. Hyperdrive holds the connector role's credentials, and `.dev.vars` (git-ignored) holds the owner strings and the connector password for migrations, seeds and tests.

## Hyperdrive, branches and the two roles

- **What pooling changes.** In step 5 every tool call opened a TLS connection all the way to Neon (about half a second). A Worker still creates a short-lived `pg` client per call, but its connection now goes to Hyperdrive's pooler, which keeps warm connections to Neon and reuses them. The Worker stays stateless.
- **Branch per environment.** `step-06` is the live data (Hyperdrive points at it), `step-06-dev` is for `npm run dev` and experiments, `step-06-test` is wiped and rebuilt by every test run. Hyperdrive in local development is switched to the dev branch with an environment variable, so no password is ever written into `wrangler.jsonc`.
- **Two roles.** `neondb_owner` owns the tables and runs migrations and seeds; it never reaches the Worker. `stockroom_app` is what Hyperdrive connects as. A role made in the Neon console joins `neon_superuser` and gets `BYPASSRLS` (the owner has it too: a test checks it), so the connector is made in a migration. Its password is set by `npm run db:migrate` from `.dev.vars`, so nothing secret is in git.
- **Caching off, and why.** Hyperdrive's query cache is keyed on the query text and parameters, not on the company set for the transaction. A cached answer for `SELECT ... FROM orders` could therefore be served to a different company. With caching disabled every query reaches Postgres, where row-level security applies.
- **Confirming requests go through Hyperdrive.** The deployed Worker has the `HYPERDRIVE` binding and no database secret, so it has no other way to reach Neon. `npx wrangler hyperdrive get <id>` shows the origin user is `stockroom_app` and `caching.disabled` is true, and the Hyperdrive page of the Cloudflare dashboard shows the connection and query metrics rising after a tool call.

## The tools

- `list_orders`: filters (date range, customer, product) and **keyset** cursor pagination on `(order_date, order_id)`. It fetches one more row than the page size to know whether a next page exists, and returns `next_cursor` or null. `%` and `_` in a filter are escaped. A made-up cursor is a recoverable error.
- `get_sales_summary`: totals by month, product or customer with a limit and the grand total, so it can say how much it left out. The group is an enum, and the SQL fragments are fixed text.
- `create_order`: validates the input with Zod (1 to 20 lines, whole quantities, date not in the future, optional `order_ref` that makes a retry safe), looks the customer and products up inside the company, inserts the order and all its lines **in one transaction**, copying today's catalog price into `unit_price` and the signed-in user into `created_by`. Annotations: `readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: false`. Every failure says what to fix and that nothing was saved.

## Row-level security and the gaps it does not cover (lesson 19.10)

- Forced on all five tables with `USING` and an explicit `WITH CHECK`, for all roles. With no company set `current_setting(..., true)` is null, so a query sees nothing: it **fails closed**. A test proves it on every table, and another proves the setting is gone after the transaction ends.
- **Same "not found".** A customer that belongs to another company gets exactly the same error as one that does not exist.
- **No SECURITY DEFINER function, no materialized view, no view that skips the policies**, and **neither role may TRUNCATE** a business table (RLS does not apply to TRUNCATE, so the only protection is not having the right). Tests read the catalogs so adding one later fails.
- **Logs and errors.** Tool failures log the error to the Worker's logs and return a fixed message; no row is put in either.
- **Seeds under RLS.** The old seed copied across two companies with one `INSERT ... SELECT`, which forced RLS rightly forbids. The new one reads `org_demo` with the company set to it, then writes the target with the company set to that, one statement per table.

## Which check catches which bug

| Planted bug | Data matrix | Query check |
| --- | --- | --- |
| A policy whose `WITH CHECK` is `true` | **Catches it** (`orders: wrote a row for another company`) | not its job |
| A query that runs on a connection that still remembers the last company (the pooled-connection bug of lesson 19.9) | **Catches it** (reads another company's rows) | not its job |
| A tool query with **no `org_id` in its WHERE clause** | **Cannot**: RLS still hides the other company's rows, so the answer is right and the matrix reports nothing | **Catches it** |
| A query that mentions `org_id = $1` but filters nothing (`... OR $1 IS NOT NULL`) | Cannot, for the same reason | **Catches it**; a text search would be fooled, the run is not |

The query check runs every query a tool uses twice for the same company: once as the **owner** (which bypasses RLS on Neon, so it sees what the query's own `WHERE` lets through) and once as the connector through `forTenant`. If the two answers differ, the query was leaning on the database instead of filtering itself. It also fails any query whose SQL has no `org_id = $1`. The matrix proves the **database** keeps companies apart; the query check proves **my code** does too. I need both, because a missing filter is invisible until the day RLS is turned off or a query runs as a role that bypasses it.

## Tested

- `npm run typecheck` is clean. `npm test` runs **62 tests** in the Workers runtime against a real Postgres (the `step-06-test` branch, wiped and rebuilt from `db/migrations/` before every run), reaching it through the Hyperdrive binding as the connector role, like production. The suite is 30 tests from step 5 (still passing, now through `forTenant` and RLS), 18 for `list_orders`, `get_sales_summary` and `create_order` (every page once and only once, filters add up, `%` is not a wildcard, a bad cursor, a limit that keeps the newest months, rollback when one line is wrong, a duplicate reference, price copied at order time, `created_by`, identical "not found"), and 14 for security (role attributes, no schema changes, no TRUNCATE, no definer functions or loose views, RLS enabled and forced with a policy that has `USING` and `WITH CHECK`, fails closed, per-transaction company, the data matrix in both directions on every table and through every tool, the planted bugs, and the query check).
- The matrix is slow (about 35 connections per pass), so those tests have long timeouts.
- Live: `/mcp` returns 401 with the discovery header, the discovery documents answer, and both clients ran the tools end to end.

## Prompts to try in Claude and ChatGPT

1. "List my 5 most recent orders, then fetch the next page of 5." (`list_orders`, the cursor)
2. "Show total sales by month." (`get_sales_summary`)
3. "Which 3 customers bought the most in 2026?" (`get_sales_summary` by customer, with dates)
4. "Record a new order for Karachi Foods with 2 Basmati Rice 5kg, then show the newest orders." (`create_order`, then `list_orders`)
5. "Record an order for Karachi Foods with 1 Unobtainium." (a recoverable error, nothing saved)

## Client behavior

- **Claude (claude.ai):** custom connector `stockroom Step 6`. It paged through the orders (two pages of five), summarized sales by month, recorded 3 x Basmati Rice 5kg for Karachi Foods at the catalog price of Rs 1,520, and listed the newest orders with the new one first. It noticed that the order was dated 2 December although it was already 3 December in Karachi: the server uses the UTC date, which is correct but worth a note to the user. Screenshots: `claude.png` (the new order and the newest orders) and `claude-paging.png` (two pages).
- **ChatGPT:** custom MCP server `Stockroom Step 06`. It did the same four steps in 40 seconds, showed the new order as "Verified in database" and noted that its monthly summary ran before the order was created. Screenshots: `chatgpt.png` (the created order), `chatgpt-paging.png` (the first page) and `chatgpt-verify.png`.
- Both clients showed the order the other had created, because they use the same test company. Before the connector was authorized, ChatGPT said the Step 6 tools were not available and refused to guess, which is the right behavior. My first plugin named `Step 6` got stuck connecting after I interrupted its sign-in, so I used a second one named `Stockroom Step 06`.
- The test account is `step6.tester@example.com`, signed in by the person who owns the account; the screenshots show nothing private.

## Submission checklist

- [x] Fork synced with the bootcamp repo (upstream/main merged before starting; there was nothing new)
- [x] All code in `step-06-neon-production/` and pushed; no secrets committed (`.dev.vars.example` only)
- [x] Deployed to my Cloudflare account and the `/mcp` URL works
- [x] Row-level security is forced on every business table, the connector role has no BYPASSRLS, and the data matrix and the query check pass and caught each planted bug
- [x] Works in claude.ai
- [x] Works in ChatGPT (custom MCP server)
- [x] `claude.png` and `chatgpt.png` committed, showing paging through orders and creating an order (plus paging screenshots)
- [x] NOTES.md starts with the live `/mcp` URL
- [x] Reflection below
- [x] Tagged `step-06-done`
- [ ] Submitted through the form

## Reflection

- **What I learned:** the database can keep companies apart even when my query forgets to, but that very safety hides the bug: the data matrix passed while a query had no `org_id` filter, and only running the query as a role that skips RLS showed it.
- **What was hard and how I got past it:** forced RLS broke my seed script, because one statement could not copy from the demo company into another. I solved it by setting the company twice, once to read and once to write. Making slow tests reliable was also hard (every connection costs time), so I batched the seed inserts and gave the matrix its own timeouts.
- **What I will learn next on my own:** how to design a tenant router for companies that need their own database (step 7), and how to read `EXPLAIN` output to check that the `org_id`-first indexes are really used.

## Status of the live server (2026-12-10)

I deployed this step as its own Worker, `learn-mcp-step-06`, and tested it live in Claude and ChatGPT; the `claude.png` and `chatgpt.png` screenshots in this folder were taken while it was live.
Later, to stay inside Cloudflare's free-plan limits (10 D1 databases and 10 Hyperdrive configs per account), I deleted its D1 sign-in database and its Hyperdrive configs to make room for the next steps, so its URL now asks for sign-in but can no longer sign anyone in or reach its data.
The code, migrations, `step-06-done` tag and screenshots stay in the repo, and the step can be redeployed with `npm run deploy` after recreating those resources (see [costs and cleanup](../docs/costs-and-cleanup.md)).
Steps 16, 17 and 18 were redeployed on 2026-12-10 to a second free Cloudflare account and are live again; steps 19 to 21 stay on my main account.
