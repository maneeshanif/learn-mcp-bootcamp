# TENANCY.md: how Stockroom keeps companies apart

Stockroom's server serves many companies from one deployment. This record compares the three ways to keep their data
apart, says which this server uses and why, lists every place company data is touched, and records the test results.
Book lessons: 18.9, 18.10, 18.12, 19.7, 19.9, 19.12. Neon guide: <https://neon.com/docs/guides/multitenancy>.

## 1. The three isolation models

| | Shared schema + row-level security (pool) | Schema per company (bridge) | Database per company (silo) |
| --- | --- | --- | --- |
| **Isolation** | Postgres policies on every row. Strong if every table has them and the role cannot bypass them; one forgotten table is a leak | Better than rows: a company's tables are separate, but one connection can still reach another schema if grants slip | Strongest: a different database, credentials and backups; a query cannot reach another company |
| **Cost** | Lowest: one database, one set of tables | Medium: tables multiply by the number of companies | Highest: a database (or Neon project) each, idle ones still cost something |
| **Migrations** | One run | One run per schema (hundreds of times, slow, partial failures) | One run per database; must be scripted and checked |
| **Noisy neighbours** | One company's heavy query slows everyone, mitigated with limits and indexes that start with `org_id` | Same compute, so the same problem | None: its own compute and limits |
| **Backups and restore** | One backup holds everyone; restoring one company means extracting its rows | Per-schema dump is possible | Restore or delete one company independently (good for exit and "forget me") |
| **Compliance** | Fine for most; hard if a contract says "our data must be in its own database" | Rarely asked for | What regulated and large customers ask for (data residency, own keys) |

## 2. Decision

- **Most companies: shared schema with row-level security** (step 6, unchanged). Every business row has `org_id`, every table
  has `ENABLE` + `FORCE ROW LEVEL SECURITY` with `USING` and `WITH CHECK`, the company is set per transaction with
  `set_config('app.tenant_id', $1, true)`, and the Worker connects as `stockroom_app` (no `BYPASSRLS`).
- **Enterprise tier: a dedicated Neon database.** The large retailer that insists on its own database (Acme Distribution) gets
  database `enterprise_acme` on the same Neon branch, behind its own Hyperdrive config (`HYPERDRIVE_ACME`, caching off).
  The same numbered migrations are applied to it, the same tables and the same policies exist in it, and the company is still set
  per transaction, so the same SQL runs unchanged and a mistake in routing still cannot cross companies.
  A stricter deployment can put the dedicated database in its own Neon *project* (own compute, own backups); only the
  Hyperdrive connection string changes.
- **Schema per company is not used.** It costs the migration pain of the silo model and gives less isolation than a database.

**The router.** `src/router.ts` is the only place that turns a tenant into a database. The D1 `tenants` table
(`org_id`, `tier`, `db_binding`) says where each company's data is; a company with no row is shared. Bindings are checked
against an allowlist in `src/tenant.ts`, a shared company cannot be pointed at a dedicated binding or the other way round, and
two companies cannot share a dedicated binding (a unique index). Anything unexpected fails closed with a 403.
Tools get a `TenantDatabase` and never see the tier. Adding a dedicated company means: create its database on each branch, add a
Hyperdrive binding, add the name to `src/tenant.ts` and `scripts/tenant-databases.ts`, run `npm run db:migrate:all`, insert one
`tenants` row.

**Why the `tenants` table lives in D1, not Neon.** The server must know *which* Neon database to open before it can open any.

## 3. Where company data is touched, and how each gets the tenant context

| Place | How it is scoped |
| --- | --- |
| Tools (`describe_schema`, `answer_business_question`, `compare_designs`, `list_orders`, `get_sales_summary`, `create_order`) | Take the database from the router and call `forTenant(db, ...)`: one transaction, company from the verified token, RLS on every table. No tool has an `org_id` or `user_id` input |
| Company tools (`list_my_companies`, `get_company_settings`, `update_company_settings`, `invite_member`, `remove_member`) | Same context. Admin-only tools check the role looked up for this request |
| Resources and prompts | This server has none. A read of `org://…` or a prompt named after another company returns an error (tested) |
| Workers KV (settings cache) | Key built by `tenantKey(ctx, "settings")` = `org:<orgId>:settings`; cleared on update; expires after 5 minutes |
| D1 (sign-in data) | Queries filter by the caller's own company or user id taken from the token, never from input |
| Logs | The `tenant` log line carries `org`, `tier`, `database` and `requestId`; tool errors log the failure only, not row data |
| Durable Objects, queues, Workflows, tasks, events (steps 11 to 15) | Names from `tenantObjectName(ctx)`; messages carry a `TenantEnvelope` (`orgId`, `userId`, `requestId`) that the handler re-checks with `parseEnvelope` and a membership check |
| Caches (HTTP, Hyperdrive) | Hyperdrive query caching is off: a cached answer is keyed by the query text, not the company |

## 4. One tenant context per request

`resolveTenant()` (`src/tenant.ts`) runs once per `/mcp` request. The company comes only from the verified token (the user
chose it when connecting; a token speaks for one company for its whole life, and there is no switch-company tool). **Membership,
role and tier are read from D1 on every request**, so a removed member or a demoted admin loses access on the next call, even
though their token is valid for up to an hour (this closes the gap book lesson 18.14 describes). Membership decides *which*
company's data a call may reach; the role decides what it may do there.

## 5. Companies, members and invitations

- `list_my_companies` shows every company the user belongs to and which one this connection works in. To work in another one
  the user disconnects and reconnects the connector and picks it on the company page.
- `update_company_settings`, `invite_member` and `remove_member` are admin-only. The Better Auth organization plugin's own
  endpoints expect a signed-in browser session, not an OAuth access token, so the tools check the caller's admin role themselves
  and write through Better Auth's database adapter.
- The server sends no email. `invite_member` records the invitation and tells the admin what to tell the invitee: sign in at
  `/sign-in?next=/accept-invitation` with that email address and press Accept. Acceptance requires a signed-in session whose
  account email equals the invited address, a pending and unexpired invitation (7 days), and a POST from the site's own page.
- `remove_member` refuses to remove yourself (a company is never left without an admin by its own hand).
- **Closing a company** is not a tool: it would delete rows in D1 and in the company's database, which needs the confirmation
  step built in step 16. The `tenants` and member rows cascade from the organization row.

### Limits (written down on purpose)

- **Email is not verified.** Because no email is sent, a password sign-up is not proven to own its address. Anyone who registers
  the invited address first could accept the invitation. Before real customers use invitations, turn on email verification
  (Better Auth `requireEmailVerification` with an email provider) or require single sign-on. The check "signed-in user whose
  email matches" is real, but only as strong as the sign-in.
- KV is eventually consistent: after a settings update another location may serve the old copy for up to a minute.
- A dedicated company needs a deploy (a new binding). That is the price of keeping each database's credentials in Hyperdrive.

## 6. Optional: per-company single sign-on (not built)

Better Auth's SSO plugin links one company's OIDC provider to its organization, so staff who sign in through it land in that
company as `member`. It differs from step 4, where one sign-in method served everyone: here the provider belongs to a company,
and the plugin matches the person's email domain to that company. A person who belongs to two companies still chooses one on the
company page when connecting, because a token speaks for one company; SSO decides how they prove who they are, not which
company a connection is for. This step does not wire the plugin up.

## 7. Test results

`npm test` runs against real Neon test databases (shared and dedicated) in the Workers runtime. The cross-tenant suite is
`test/tenancy/`. Every attempt below must fail, and does.

| Attempt | Result |
| --- | --- |
| A lists B's customer, B lists A's | Refused (not returned) |
| A passes B's order id (and guesses) as a list cursor | Only A's rows |
| A creates an order for B's customer | "No customer matches" |
| A sends `org_id` / `user_id` arguments naming B | Ignored; the token decides |
| Any tool schema with an `org_id`, `user_id`, `company_id` or `tenant_id` property | None |
| `resources/read` and `prompts/get` for B's names | Error |
| A query with its `WHERE` removed (shared and dedicated database) | Returns only the caller's rows |
| Connector with no company set | 0 rows in every business table |
| A's data in B's database, B's data in the shared database | 0 rows (physically separate) |
| B updates settings; A reads | A is unchanged; KV keys all start `org:<id>:` |
| Token for a company the user is not in | HTTP 403 |
| Removed member, same token | HTTP 403 on the next call |
| Demoted admin, same token | 403-style error from admin tools |
| Member calls update_company_settings, invite_member, remove_member | 403-style error |
| Wrong user, no session, cross-site POST, reused or expired invitation | Refused (403 or 401) |

Results of the last full run are in `NOTES.md`.

## Step 20: plans and billing

- **Billing is per company and lives in the shared database**, even for a company with its own dedicated database. `billing_accounts`, `billing_checkouts` and `billing_events` carry `org_id` and have forced row-level security.
- **The usage meter** is a Durable Object named `org:<orgId>` by the tenant helper from the verified company. No tool takes a company as input.
- **The webhook has no signed-in user.** The only query that runs without a company is `lookupCompany` in `src/db.ts`: it calls one of two fixed SQL functions that return only a company id for a Stripe id our own rows hold. Everything after it runs through `forTenant`.
- **The company is never read from Stripe metadata**, only from the session or subscription id we recorded against it.
- **Background work re-checks the plan** from the database before each report page, before publishing and before each import batch.
