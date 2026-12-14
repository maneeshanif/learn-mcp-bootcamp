# Step 04 notes

**Live MCP URL:** https://learn-mcp-step-04.manees7865.workers.dev/mcp

Step 03's notes server, now behind sign-in. Better Auth is the OAuth server (inside the same Worker, data in D1), every user belongs to a company with a role, and the notes are private per user. A new admin-only tool, `list_company_members`, shows a role check.

## What I built

| File | What it does |
| --- | --- |
| `src/auth.ts` | Better Auth with D1: email and password, the `organization` plugin, `jwt()` (signing keys), `mcp()` (the OAuth server, built on the OAuth provider) and `cimd()` (Client ID Metadata Documents). Hooks give every new user a personal company (as admin) and start each session in it. |
| `src/index.ts` | The routes: `/mcp` (protected), `/api/auth/*` and `/.well-known/*` (Better Auth), and the three sign-in pages. |
| `src/identity.ts` | Turns the verified token into `{userId, orgId, role}`. The role comes from the database on every request. |
| `src/pages.ts` | `/sign-in`, `/select-company` and `/consent` as plain HTML with a strict Content-Security-Policy. |
| `src/cimd-fetch.ts` | The Workers version of the fetcher that downloads a client's metadata document: HTTPS only, no IP hosts, no redirects (301, 302, 303, 307, 308 are refused, 304 is allowed). |
| `src/notes-store.ts` | Every KV key is `org:<orgId>:user:<userId>:note:<noteId>`. |
| `migrations/0001_better_auth.sql` | The auth schema, generated from the plugin list by `npm run auth:generate`. |
| `.dev.vars.example` | Placeholders for the two settings; the real `.dev.vars` is git-ignored. |

Own resources for this step: Worker `learn-mcp-step-04`, KV namespace `learn-mcp-step-04-notes`, D1 database `learn-mcp-step-04-auth` (the `BETTER_AUTH_SECRET` is a Wrangler secret, not in git).

## Answers to the README's questions

**Which client registration do Claude and ChatGPT use?** ChatGPT used a Client ID Metadata Document: its `client_id` was `https://chatgpt.com/oauth/client.json`, and Better Auth fetched and stored it (I saw that row in `oauthClient`, with no registration step). Dynamic Client Registration is off (`registration_endpoint` is absent from the discovery document), so a client that can only register dynamically would be refused. I have not watched Claude connect in this session (see "Still open").

**How does the user's company get into a tool?** When someone connects, `postLogin` runs after sign-in. A person with one company goes straight on; with several they choose on `/select-company`. The chosen company is stored as the consent's reference ID and `customAccessTokenClaims` copies it into the access token as `https://learn-mcp.dev/org_id`. `resolveIdentity` reads it from the *verified* token. No tool takes a user or company as an argument.

**Why is the role not in the token?** A token lives up to an hour, so a role in it would be stale after a demotion. The role is read from the `member` table on every request. A test promotes, demotes and removes a user while holding the same token, and each change takes effect on the next call.

**Why `legacy: "stateless"` and not `"reject"`?** The Better Auth docs show `legacy: "reject"`. I kept `stateless` from step 2 so clients that still send the old `initialize` handshake can connect. Each POST gets a fresh server and no session ID is kept either way.

## Configuration choices (Better Auth)

- `baseURL` is the Worker's public address. It becomes the OAuth issuer (`.../api/auth`) and the base of the MCP resource (`.../mcp`). Tokens are bound to that resource and a token for another audience gets a 401.
- `disabledPaths: ["/token"]` and `jwt({ disableSettingJwtHeader: true })`: session JWTs share the signing key with access tokens, so only `/oauth2/token` may issue tokens.
- `organization({ creatorRole: "admin" })`: the creator of a company is an admin. Roles are `member` and `admin`.
- `mcp({ loginPage, consentPage, resource, postLogin, customAccessTokenClaims })`: `mcp()` is the OAuth provider, so there is no separate `oauthProvider()`.
- `cimd({ metadataProfile: "mcp-2026-07-28" })`: pins the client-ID document rules MCP requires.
- Email and password sign-in with at least 10 characters.
- `zod/v4` is aliased to `zod` in `wrangler.jsonc`. Without it the deployed Worker stopped with `ZodLazy is not a constructor` (two copies of Zod in the bundle), exactly as the README warns.
- Better Auth's CLI could not load a config that needs a Worker binding, so `scripts/generate-schema.ts` calls Better Auth's own migration compiler against a local empty D1. `npm run auth:generate` rewrites the SQL when the plugin list changes; `npm run db:migrate:remote` applies it.

## Deploy and connect checklist (Claude and ChatGPT)

1. `npx wrangler d1 migrations apply AUTH_DB --remote`
2. `npx wrangler secret put BETTER_AUTH_SECRET` (a new random value, never the `.dev.vars` one)
3. `npm run deploy`, then check: `/mcp` without a token returns 401 with `WWW-Authenticate: Bearer resource_metadata=...`, and `/.well-known/oauth-protected-resource` and `/.well-known/oauth-authorization-server/api/auth` return JSON.
4. ChatGPT: **Plugins → Add → Add custom MCP server**, name `Step 4`, the `/mcp` URL, authentication **OAuth**, tick the risk box, **Create**, then **Continue to Step 4**.
5. On the sign-in page create a test account (not a real password), allow the app, and start a chat with the plugin.
6. Claude (claude.ai or Desktop): **Settings → Connectors → Add custom connector**, name `Step 4`, the same URL, then sign in.

Test ChatGPT on the deployed URL, not `npm run dev`: its client metadata document is fetched by the auth server, which a local address cannot serve.

## Security review (prompt 8)

- **Token validation:** `requireMcpAuth` checks signature, issuer, audience and expiry against our own signing keys. Tests: no token, a garbage token, a token for another audience, a token with no company claim.
- **Redirect URIs:** Better Auth requires an exact match with the URIs in the client's metadata document. The consent page shows the redirect host and says what the app says about itself is not verified. It does not show the client's logo (hotlinking it would let the client change it later).
- **Client metadata fetcher:** `src/cimd-fetch.ts` refuses 301, 302, 303, 307 and 308 and lets 304 Not Modified through (Better Auth revalidates with `If-None-Match`). One test per status, plus tests for http, IP addresses, localhost, credentials in the URL and non-GET methods.
- **Secrets:** only `BETTER_AUTH_SECRET`, held by Wrangler and `.dev.vars`; `.dev.vars` is git-ignored and `.dev.vars.example` holds placeholders. The consent query is verified with `verifyOAuthQueryParams` before the page shows anything, so a tampered query gets a 400 (tested).
- **CORS:** `/mcp` uses the MCP handler's CORS; it carries bearer tokens, not cookies. The auth endpoints use Better Auth's default `trustedOrigins`, which is only our own address, and Better Auth checks `Origin` on cookie requests. The pages send `X-Frame-Options: DENY` and a nonce-based Content-Security-Policy.
- **Not done / known limits:**
  - A Worker cannot pin the DNS result for a client metadata fetch (the Node fetcher Better Auth ships does). We rely on Cloudflare's network refusing private addresses plus the checks above.
  - There is no email verification, so anyone can create an account with any address. Fine for a bootcamp server, not for a client.
  - Better Auth's rate limiter keeps its counters per running copy of the Worker, so it is weak. A real deployment needs a shared limiter (step 11 uses a Durable Object).
  - `handler.notify.resourcesChanged()` is a hint to every listener on the same Worker copy, not only the user who changed a note. It carries no data.

## SSO and Enterprise-Managed Authorization (prompt 9, optional: not built)

I did not add `@better-auth/sso` (it needs a test identity provider that I do not have), and I did not build ID-JAG support. What I read and found:

- **SSO** proves who a person is by sending them to their company's identity provider when they sign in, with a screen they see. Our auth server still decides what they may do.
- **Enterprise-Managed Authorization** has the company's identity provider hand the AI app an ID-JAG (a pass) with no consent screen, because an admin decided once which employees may use the server. Our auth server would then have to accept that pass in place of the sign-in: check its signature against the identity provider's published keys, issuer, audience and expiry, map its subject (and email, for an existing account) to a user and company, then issue our own token.
- **Better Auth support:** I searched the installed `better-auth` and `@better-auth/*` packages for ID-JAG and the matching grant and found only client-assertion code for authenticating a client, not the ID-JAG grant. So I treat it as not supported yet and did not build it.

## Tested

- `npm test`: 37 tests in the Workers runtime. The 19 from step 3 now run as a signed-in user, and 18 are new: 401 and discovery metadata, wrong audience and missing company, first sign-in creates one company with an admin, user A cannot read, list, attach as a resource or delete user B's note, two members of one company cannot see each other's notes, a token for a company you do not belong to gets 403, the admin tool for admins and members (and a role change taking effect at once), the sign-in page's security headers, a tampered consent link, and the metadata fetcher.
- Live: `/mcp` returns 401 with the discovery header; both discovery documents return the expected JSON; sign-up, sign-in, company and consent work end to end.
- **ChatGPT:** added as custom MCP server `Step 4` with OAuth. The sign-in opened my own sign-in page, I created a test account (not a real person's), allowed the app, and then asked ChatGPT to save a note, list my notes and list my company's members. It called the tools and the member list showed the one admin. Screenshot: `chatgpt.png` (the sidebar is cropped out).
- **Claude (claude.ai):** the `Step 4` custom connector was already signed in as the same test account. I asked Claude to save a note, list my notes and list my company's members. It called the connector's tools: the note was saved, the list showed it beside the earlier one, and the member list showed the one admin. Screenshot: `claude.png` (sidebar hidden).

## Still open

- **Claude (claude.ai and Desktop):** done (see Tested).
- **Project defence recording:** https://youtu.be/BxVJk896zWw (one video covering steps 4, 8, 10, 15 and 18)
- **Reflection:** the three lines below are my draft from what happened in this step; reword them in your own words.

## Reflection

- **What I learned:** the sign-in has two halves. Better Auth proves who the person is and which company they chose, and puts both in a signed token, while the server still looks up the role in the database on every call.
- **What was hard and how I got past it:** the deployed Worker crashed with `ZodLazy is not a constructor` (two copies of Zod); aliasing `zod/v4` to `zod` fixed it. Better Auth's CLI also could not load a Worker config, so I generated the schema with its migration compiler against a local D1.
- **What I will learn next on my own:** how the sign-in with a company's identity provider (SSO) and Enterprise-Managed Authorization work in practice, once I have a test identity provider.

## Submission checklist

- [x] Fork synced with the bootcamp repo (upstream/main merged before starting)
- [x] All code in `step-04-auth/` and pushed; no secrets committed (`.dev.vars.example` only)
- [x] Deployed to my Cloudflare account and the `/mcp` URL works
- [x] Works in claude.ai (connector `Step 4`)
- [x] Works in ChatGPT (custom MCP server)
- [x] Project defence recorded and linked: https://youtu.be/BxVJk896zWw
- [x] `claude.png` and `chatgpt.png` committed
- [x] NOTES.md starts with the live `/mcp` URL
- [x] Reflection (draft, to be reworded)
- [x] Tagged `step-04-done`
- [ ] Submitted through the form

## Status of the live server (2026-12-10)

I deployed this step as its own Worker, `learn-mcp-step-04`, and tested it live in Claude and ChatGPT; the `claude.png` and `chatgpt.png` screenshots in this folder were taken while it was live.
Later, to stay inside Cloudflare's free-plan limits (10 D1 databases and 10 Hyperdrive configs per account), I deleted its D1 sign-in database to make room for the next steps, so its URL now asks for sign-in but can no longer sign anyone in or reach its data.
The code, migrations, `step-04-done` tag and screenshots stay in the repo, and the step can be redeployed with `npm run deploy` after recreating those resources (see [costs and cleanup](../docs/costs-and-cleanup.md)).
Steps 16, 17 and 18 were redeployed on 2026-12-10 to a second free Cloudflare account and are live again; steps 19 to 21 stay on my main account.
