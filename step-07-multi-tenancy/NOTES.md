# Step 07 notes

**Live server:** https://learn-mcp-step-07.manees7865.workers.dev/mcp

Worker `learn-mcp-step-07`. Sign-in test account: `step7.tester@example.com` (its password is in the git-ignored `.dev.vars.test-account`, not committed). The account is admin of "Step7 Tester company" (shared tier) and a plain member of "Acme Distribution" (enterprise tier, its own Neon database).

## What I built

- `src/tenant.ts`: one tenant context per request. The company comes only from the verified token; membership, role and tier are re-read from D1 on every request. Also `tenantKey`, `tenantObjectName` and `TenantEnvelope` helpers with unit tests.
- `migrations/0002_tenants.sql` (D1) and `src/router.ts`: the `tenants` table (org, tier, Hyperdrive binding) and the router that turns a tenant into a database. Tools only get a `TenantDatabase` and never see the tier.
- Two Hyperdrive configs (caching off): `HYPERDRIVE` (shared database, row-level security) and `HYPERDRIVE_ACME` (database `enterprise_acme` on the same Neon branch). `npm run db:migrate:all` applies the same numbered migrations to both.
- Company tools: `list_my_companies`, `get_company_settings`, admin-only `update_company_settings`, `invite_member`, `remove_member`. Settings live in Neon (`company_settings`, forced RLS) and are cached in KV under `org:<orgId>:settings`.
- `/accept-invitation`: signed-in page, accepts only an invitation sent to the signed-in account's exact email.
- `test/tenancy/`: the cross-tenant suite. `TENANCY.md`: model comparison, decision, touch points, limits, test results.

## Answers to the README prompts

- **Decision:** shared schema with RLS for most companies, a dedicated Neon database for the enterprise tier. Schema per company is not used (migration pain of the silo model, less isolation than a database). Details in TENANCY.md.
- **Removed or demoted member:** because the role is read from D1 on every request, the next call after a removal gets HTTP 403, and the next admin-tool call after a demotion gets a 403-style error, even though the token is still valid. Both are tested.
- **Optional step 6 (per-company SSO):** I did not build it. TENANCY.md explains how it differs from step 4 and what happens when someone belongs to two companies (a token still speaks for one company, chosen on the company page).
- **Which database did a company's queries reach?** Three ways: (1) `get_company_settings` returns `database` (`neondb` for the shared tier, `enterprise_acme` for Acme), taken from `current_database()` inside the tenant transaction; (2) the Worker logs `{event:"tenant", org, tier, database, requestId}` on every request; (3) with the owner connection, `SELECT count(*) FROM orders` in each database shows Acme's rows only in `enterprise_acme` and the tester company's rows only in the shared database.
- **Company picker on the deployed server:** the user with two companies connected once per company (sign in, pick on `/select-company`, consent). It did not loop on the deployed Worker; it was just slow the first time.

## Client behaviour

- **Claude (claude.ai):** the connector "stockroom Step 7" works. The connection was for Acme Distribution as a member. Claude listed both companies and said which one the connection is for, showed the Acme settings (database `enterprise_acme`), the currency change got `403 Forbidden: only company admins can change the company settings`, and the 3 latest orders came back. Asked for the other company's orders it said it cannot switch companies from a tool and told me to reconnect; `invite_member` as a member was refused with 403 and no invitation was created. Screenshots: `claude.png`, `claude-cross-company.png`.
- **ChatGPT (custom MCP plugin, "Stockroom Multi-Tenant Seven"):** same results (member refused, correct database, 3 orders). It also noted that being admin of the other company does not grant anything in Acme. Screenshots: `chatgpt.png`, `chatgpt-companies.png`.
- Both clients cache the OAuth connection for one company, so "switch company" means disconnect, reconnect and pick the other one. An abandoned OAuth link in ChatGPT expires after about 10 minutes and leaves a stuck plugin; deleting and re-adding the plugin fixed it.
- Two shared sign-in bugs were found only on the deployed Worker (the sign-in button did nothing because a backslash escape in the page's inline script was lost inside a template literal); fixed by using `String.fromCharCode(92)`.

## Test results

The final full `npm test` run is recorded below (real Neon test branches, Workers runtime).

`npm test`: 6 test files passed, 88 tests passed (0 failed), including the 26 cross-tenant and helper tests in `test/tenancy/` for a shared-tier and a dedicated-tier company.

## Known limits

- Email is not verified, so invitation acceptance is only as strong as the sign-in (written down in TENANCY.md).
- KV is eventually consistent, so another location may show old settings for up to a minute after an update.
- A new dedicated company needs a new Hyperdrive binding and a deploy.
- The two-users-in-different-companies check was done with one person who belongs to two companies and connects to each in turn.

## Reflection

I learned that tenancy is a routing problem plus a proof problem: one place decides which database a request may touch, and tests that try to cross it matter more than the policy itself.
The hard part was the deployed sign-in and company picker, which worked locally but stuck in Claude and ChatGPT; I got past it by reading the page's served script in the browser and finding the lost backslash, then reconnecting cleanly.
Next I will learn to turn on verified email or single sign-on for invitations on my own, and to measure how the dedicated database behaves under load.
