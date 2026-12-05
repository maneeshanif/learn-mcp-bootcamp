# Security: threat model and hardening (step 16)

> **Status: generic code written, not yet deployed or tested against the live server.** Every "Proof" below names the test that
> checks the risk. A row is only ticked after that test has run green in phase 2 (see NOTES.md for the results). Do not treat an
> unticked row as proven.

## Assets

| Asset | Why it matters |
| --- | --- |
| Each company's business data (orders, customers, products, policies, events, reports) | A leak between companies is the worst failure of this server. |
| The right to act (create or import orders, remove members, cancel work, set thresholds and webhooks) | A wrong write costs a client money and trust. |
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
