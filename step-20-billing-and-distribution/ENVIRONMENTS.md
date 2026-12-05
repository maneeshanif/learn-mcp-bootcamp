# Environments (step 18)

Three environments, each with its **own** Worker and its **own** data, so a bad release in one cannot touch another.
Nothing in this file is a secret. Secret values live only in `.dev.vars` (local), `wrangler secret` (Cloudflare) and GitHub Actions secrets.

| | dev | staging | production |
| --- | --- | --- | --- |
| Worker | `npm run dev` (local) | `learn-mcp-step-20-staging` | `learn-mcp-step-20` |
| Config | top level of `wrangler.jsonc` | `env.staging` | `env.production` |
| Neon branch | `step-20-dev` | `step-20-staging` | `step-20` |
| D1 sign-in database | local (Miniflare) | `learn-mcp-step-20-staging-auth` | `learn-mcp-step-20-auth` |
| Hyperdrive (shared + Acme) | `.dev.vars` URL | own two configs | own two configs |
| KV, queues, Workflow | local | `...-staging-...` names | `learn-mcp-step-20-...` names |
| Durable Objects | local | own (they belong to the Worker) | own |
| Deployed by | you | CI on merge to `main` | CI after a manual approval |
| Custom domain | none | optional | optional (`routes` + `custom_domain: true`) |

Why separate: the Durable Objects, queues and Workflow are named per Worker, so staging can never consume production's messages
or read its state. Neon branches keep a migration from breaking production data while staging is still testing it.

## Secrets, per environment (never in a file that is committed)

| Name | Where it is set | Used by |
| --- | --- | --- |
| `BETTER_AUTH_SECRET` | `npx wrangler secret put BETTER_AUTH_SECRET --env staging` (and `--env production`), a **different** value in each | Worker |
| `REQUEST_STATE_KEY` | `npx wrangler secret put REQUEST_STATE_KEY --env <name>`, different per environment | Worker |
| `STRIPE_SECRET_KEY` (sk_test_...), `STRIPE_WEBHOOK_SECRET` (whsec_...) | `npx wrangler secret put STRIPE_SECRET_KEY --env staging` (and `--env production`). Stripe TEST mode only. Each environment has its OWN webhook endpoint in the Stripe test dashboard (`https://<that Worker>/stripe/webhook`) and so its own `whsec_` value | Worker |
| `OWNER_STAGING_URL`, `OWNER_PRODUCTION_URL` | `.dev.vars` locally; GitHub secrets for CI | migrations only |
| `CONNECTOR_PASSWORD` | `.dev.vars`; GitHub secret | migrations (sets the `stockroom_app` password) |
| `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` | GitHub secrets | CI deploys. Scope the token to Workers, D1, KV, Queues and Hyperdrive, not the whole account |
| `ANTHROPIC_API_KEY`, `STAGING_MCP_TOKEN` | GitHub secrets | the eval gate only |

Rotate a secret by putting a new value in every place that holds it, then re-deploying. See `SECURITY.md` for `REQUEST_STATE_KEY`.

## One-time setup per environment (done once, by hand)

1. Neon: create the branch from the previous one (`step-20-staging`, `step-20`), then `npm run db:migrate:staging`.
2. D1, KV, Hyperdrive (query caching **off**), queues and their dead-letter queues: create each with the names above and paste the real ids into `env.<name>` in `wrangler.jsonc`.
3. `wrangler secret put ...` for each secret in the table, for that environment.
4. GitHub: create the Environments `staging` and `production`; add **required reviewers** to `production`. That is the manual approval.
5. Seed the demo company in staging only (`npm run db:seed -- <orgId> staging`). Production gets real companies, never demo data.
