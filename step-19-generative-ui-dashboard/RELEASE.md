# Release checklist (step 18)

One release = one version number, one changelog entry, one run through this list. Production only ever changes through the pipeline
(`.github/workflows/step-19-release.yml`), after a person approves.

## 1. Versioning and changelog

- [ ] Set the version in `package.json` (semver: patch = fix, minor = new tool or widget, major = a tool is renamed or removed or its input changed).
- [ ] Add an entry to `CHANGELOG.md`: date, version, what changed **for the model and the user** (tools added, renamed or removed; schema changes; behaviour changes).
- [ ] A renamed or removed tool is a breaking change for connected clients: keep the old name working for one release if you can.

## 2. Before merging

- [ ] `npm run typecheck`, `npm test` and `npm run check:architecture` pass.
- [ ] Database migrations are **additive** (add a column or table; never drop or rename in the same release as the code that stops using it). Old code must keep working against the new schema, because the migration runs before the new code serves traffic and rollback leaves it in place.
- [ ] New secrets or bindings exist in staging **and** production (`ENVIRONMENTS.md`).
- [ ] `MANUAL-TEST-PLAN.md` has no open `fail` in section 4 (isolation).

## 3. Staging (automatic on merge to main)

- [ ] Staging is migrated, then deployed.
- [ ] The eval gate passed (`evals/results-*.md`, artifact `eval-results`): pass rate at or above 0.9 and no more than 0.05 below `evals/baseline.json`.
- [ ] The manual plan is done in claude.ai, Claude Desktop and ChatGPT against staging.

## 4. Production (manual approval)

- [ ] A reviewer approves the `production` Environment in GitHub Actions.
- [ ] **Gradual rollout:** upload the version without sending it traffic (`npm run versions:upload:production`), then split traffic in steps and watch between them:
  `npx wrangler versions deploy <new>@10 <old>@90 --env production`, then 50/50, then 100. Pause at each step for at least 15 minutes of normal traffic.
- [ ] Smoke test production with a TEST company: connect, one read tool, one write tool, one widget.

## 5. What to watch (Workers Logs and traces, see OBSERVABILITY.md)

- [ ] `tool_call` lines with `outcome=error`: rate versus the previous version.
- [ ] Latency of `db.transaction` spans and of the slowest tools.
- [ ] Queue backlog and dead-letter queue depth; Workflow instances stuck in `waiting` longer than expected.
- [ ] Authentication failures (a spike after a release usually means a token or audience problem).
- [ ] Any `cross-tenant` or RLS error: roll back at once.

## 6. Rollback

Roll back when the error rate rises, a tool misbehaves, or isolation is in doubt. Do not debug in production first.

1. Send traffic back: `npm run rollback:production` (or `npx wrangler versions deploy <old>@100 --env production`). Code returns in seconds.
2. Leave the additive migration in place (old code runs fine on it). Never run a down-migration under pressure.
3. If a secret changed, restore the old value with `wrangler secret put`.
4. Write down what happened and add a test or a check so it cannot ship again.

### Practice rollback (do this once, on staging, before the first real release)

- [ ] Deploy a deliberately broken version to staging (for example, a tool that throws).
- [ ] Confirm the manual plan or a smoke test catches it.
- [ ] Roll back with `npx wrangler rollback --env staging` and confirm the tool works again.
- [ ] Record the time it took, and the commands you used, in `NOTES.md`.
