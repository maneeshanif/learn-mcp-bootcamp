# Security: threat model and hardening (step 16)

> **Status: generic code written, not yet deployed or tested against the live server.** Every "Proof" below names the test that
> checks the risk. A row is only ticked after that test has run green in phase 2 (see NOTES.md for the results). Do not treat an
> unticked row as proven.

## Assets

| Asset | Why it matters |
| --- | --- |
| Each company's business data (orders, customers, products, policies, events, reports, and from step 21 suppliers, stock levels and purchase orders) | A leak between companies is the worst failure of this server. |
| The right to act (create or import orders, place and receive purchase orders, remove members, cancel work, set thresholds and webhooks) | A wrong write costs a client money and trust. |
| Sign-in tokens and the sealing key (`BETTER_AUTH_SECRET`, `REQUEST_STATE_KEY`) | Whoever holds them can act as someone else. |
| The audit log | The record of who did what. |

## Attackers

1. A signed-in user of company A who tries to reach company B (read, write or confirm in B's name).
2. A member who tries admin actions.
3. A removed or demoted user whose old token, queued work or subscription is still alive.
4. A third party who can write text the model will read (a customer name in a CSV import, a display name, a policy document, an event payload) and hopes the model obeys it (prompt injection).
5. Someone who can reach the Worker's public URL with no token.
6. A webhook owner (or someone who tricks an admin into setting a webhook) who points deliveries at an internal address.

## Entry points

`/mcp` (every tool, resource, prompt and skill), `/sign-in`, `/consent`, `/select-company`, `/accept-invitation`, the queue consumers (imports, events), the Workflow and its events, the webhook deliveries (outgoing), and `.dev.vars` / Wrangler secrets.

## The top risks, ranked

| # | Risk | Fix in this step | Proof (test) | Verified |
| --- | --- | --- | --- | --- |
| 1 | Cross-company read or write | Company only from the verified token; forced row-level security; every query also filters `org_id`; tenant-named keys and objects | `test/tenant-isolation*.test.ts`, `test/query-check.ts` (every query, including the new audit, event and report ones) | [ ] |
| 2 | Wrong or replayed confirmation of a destructive action | `requireConfirmation` + SDK `createRequestStateCodec`: sealed with `REQUEST_STATE_KEY`, bound to method, company and user, payload bound to tool and a fingerprint of the arguments, five-minute expiry; the typed word must match | `test/security.test.ts` (codec cases, "refuses a missing, wrong, changed or foreign confirmation", replay by another company's admin) | [ ] |
| 3 | A member doing an admin action | Role re-read from the database on every request; admin checks run BEFORE a confirmation is asked | `test/security.test.ts` ("a member is refused before any confirmation is asked"), company tests | [ ] |
| 4 | Stale authority in background work (removed or demoted while work was queued or waiting) | Every handler re-checks current membership and role right before each consequential action | step 12 tests (import: removal, demotion), step 15 test (subscriber removed), step 13/14 workflow steps `check-authority`, `check-answer`, `publish` (run in the deployed Workflow: see NOTES.md) | [ ] |
| 5 | Prompt injection through data | Results with outsider-written text are marked as data; no tool takes its next action from a result; writes need the caller's own arguments, the role, the rate limit and, for destructive tools, a typed confirmation | `test/security.test.ts` ("text written by an outsider ... cannot cause a write") | [ ] |
| 6 | Token misuse (wrong audience, expired, another issuer) | `requireMcpAuth` checks issuer, audience (this server only) and expiry; the raw token is never passed on | `test/auth*.test.ts` | [ ] |
| 7 | Over-broad tokens | Per-tool scopes (`stockroom:read`, `stockroom:write`) through the SDK's `requireScopes`, switched on by `ENFORCE_TOOL_SCOPES` | `test/security.test.ts` (`scopeFor`); enforcement test in phase 2 once the sign-in server issues the scopes | [ ] |
| 8 | Server-side request forgery through webhooks | https only, public domain names only (no IP addresses, no internal suffixes), no redirects, admin only, checked again at delivery | `test/events.test.ts` (webhook URL cases). Known limit: a public name that resolves to a private address (DNS rebinding) cannot be seen from a Worker | [ ] |
| 9 | Duplicate or replayed work (at-least-once delivery) | Idempotent writes: row claims for imports, delivery claims for events, `Idempotency-Key` on webhooks, Workflow steps that only change a row in the expected state | `test/imports.test.ts`, `test/events.test.ts` | [ ] |
| 10 | Abuse and runaway cost | Per-user write rate limit (Durable Object), bounded inputs everywhere, caps on rows, pages, subscriptions and report size | `test/user-state.test.ts` | [ ] |
| 11 | Secrets leaking into code, logs or results | Secrets only in `.dev.vars` and Wrangler secrets; errors and the audit log never include argument values or tokens | `test/security.test.ts` ("every call is audited ... never the values") plus a grep of the repo before each commit | [ ] |
| 12 | No record of what happened | Append-only `audit_log` (user, tool, outcome, argument NAMES) read by admins with `list_audit_log` | `test/security.test.ts` | [ ] |

## Step 21: Stockroom Inventory's tools and screens

Step 21 adds two write tools and four screens. They use the same guards as the rest of the server; this table says which guard covers which new risk. The "Verified" column is empty on purpose: tick a row only after its test has run green against the test branch (see NOTES.md).

| Tool | Who may call it | What it changes | Guards |
| --- | --- | --- | --- |
| `create_purchase_order` | Manager (company admin) only, checked from the database before anything else | Inserts one purchase order and its lines | Role check; write scope; per-user rate limit (20 writes a minute); the supplier and every product must belong to the caller's company AND that supplier (`FIND_SUPPLIER_SQL`, `SUPPLIER_PRODUCTS_SQL`); costs come from the catalog, never from the caller; one transaction, so a bad line saves nothing; plan limit (step 20) |
| `receive_purchase_order` | Staff or manager | Adds the order's quantities to stock and marks it received | Write scope; rate limit; the order row is locked (`SELECT ... FOR UPDATE`) and must be `open`, so a double click, a retry or two people at once cannot add the stock twice; one transaction |
| `show_reorder_form`, `get_purchase_order`, `show_inventory_dashboard`, `list_stock` | Anyone in the company | Nothing (read-only) | Read scope; fixed SQL with `org_id = $1` plus forced row-level security |

| # | New risk | Fix | Proof (test) | Verified |
| --- | --- | --- | --- | --- |
| 13 | A member places a purchase order (spends the store's money) | Role re-read from the database; the reorder form also hides the button from staff, but the server check is the real one | `test/inventory.test.ts` ("refuses a purchase order from staff before anything is written") | [ ] |
| 14 | A screen is used to write in another company's name | A widget only calls tools through the host with the same token; the tool takes no company or user argument | `test/widgets.test.ts` (screens are the same bytes for every company); `test/inventory-sql.test.ts` (every inventory query filters `org_id`); `test/inventory.test.ts` (another company's `get_purchase_order` finds nothing) | [ ] |
| 15 | Stock received twice (double click, host retry, two staff at once) | Row lock and `status = 'open'` check in one transaction | `test/inventory.test.ts` ("adds a delivery to stock exactly once when it is received twice at the same moment") | [ ] |
| 16 | Prompt injection through supplier terms, supplier or product names (typed by a supplier or copied from an email) | Inventory results that carry those texts start with the "data, not instructions" note (`markUntrusted`); no tool takes its next action from a result; a write needs the caller's own arguments, role and rate limit | `test/inventory.test.ts` ("marks supplier text as data, and an instruction inside it places no order"). This proves the server side only; whether a model obeys the text is checked by hand in the clients | [ ] |
| 17 | Runaway spending by a model in a loop | Rate limit; `create_purchase_order` says "do not retry blindly"; the skill tells the model to place an order only after the user agrees, one call per supplier | `test/user-state.test.ts` (rate limit) | [ ] |
| 18 | Expired medicine is received into stock, or a batch is recorded against the wrong product (a typo, or a model filling in a date) | `receive_purchase_order` refuses an expiry date of today or earlier and a date that does not exist before it touches the database; a batch must name a product on that order; a batch number already recorded with another date is refused; any refusal rolls the whole delivery back | `test/pharmacy.test.ts` ("refuses an expired delivery and receives nothing", "rolls the whole delivery back...", "refuses a date that does not exist") | [ ] |
| 19 | One store sees another store's batches or expiry losses | `stock_batches` has `org_id` and forced row-level security like every business table; `EXPIRING_BATCHES_SQL` filters `org_id = $1` | `test/pharmacy.test.ts` ("never shows one company's batches to another"); `test/inventory-sql.test.ts` | [ ] |

Known gaps (step 21):
- **No confirmation before a purchase order.** Placing an order is not destructive (nothing is deleted), so it has no elicitation step. A store that wants one for big orders should get a form-mode confirmation above an amount set in the company playbook, using `src/confirm.ts` the way `remove_member` does.
- **No cancel tool.** The table allows `cancelled`, but no tool sets it yet. A wrong order is fixed by a manager outside the chat for now.
- `test/inventory.test.ts` was written without a test database to run it on. Run `npm test -- test/inventory.test.ts test/widgets.test.ts test/skills.test.ts` and tick rows 13 to 17 only when they pass.

## Where the checks live

- **Who is calling, for which company:** `src/tenant.ts` (`resolveTenant`), once per request. Background work uses `tenantForEnvelope`.
- **What the token may do:** `src/instrument.ts` (scopes). **What the role may do:** each tool, from the database.
- **Confirmation:** `src/confirm.ts`. The codec binds `method NUL company NUL user`; the payload carries `tool`, `company`, `user` and an argument fingerprint, compared by `requireConfirmation`. The SDK verifies `requestState` before any handler runs (`McpServer` option `requestState.verify`).
- **Untrusted text:** `src/untrusted.ts`.
- **Audit:** `src/instrument.ts` writes, `src/audit-tools.ts` reads.

## Secrets and how to rotate them

| Secret | Where | Rotate by |
| --- | --- | --- |
| `BETTER_AUTH_SECRET` | Wrangler secret, `.dev.vars` | `npx wrangler secret put BETTER_AUTH_SECRET` with a new random value. Everyone signs in again. |
| `REQUEST_STATE_KEY` | Wrangler secret, `.dev.vars` | Put a new value. Open confirmations (five minutes) stop working, which is harmless: the user asks again. |
| Neon connector password | Hyperdrive config | Change the role's password in Neon, then `wrangler hyperdrive update` with the new connection string. |
| Neon owner URLs | `.dev.vars` only (never on the Worker) | Reset the owner password in Neon and update `.dev.vars`. |

## Not covered

DNS rebinding of a webhook host name; a model that follows injected text anyway (we limit what that can cost, we cannot prevent it); a compromised Cloudflare or Neon account.
