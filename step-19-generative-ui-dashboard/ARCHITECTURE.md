# Architecture rules (step 17)

> **Proposed rules, written from what the code does today. They become rules only when YOU decide each one** (the step's prompt asks
> you one question at a time). An AI agent may propose a change to a rule, but never changes a rule and the code it governs in the
> same commit. `scripts/check-architecture.sh` enforces the rules a text search can check, on every push (CI) and before every commit.

| # | Rule | Why | Checked by |
| --- | --- | --- | --- |
| 1 | Only `src/db.ts` opens a database transaction or sets the tenant (`BEGIN`, `set_config`, `app.tenant_id`). | One place guarantees the company is set for every transaction, so row-level security always has something to compare. | `check-architecture.sh` rule 1 |
| 2 | Only `src/db.ts` imports the `pg` driver as a value. Type-only imports are fine elsewhere. | Tools reach data only through `forTenant`. | rule 2 |
| 3 | Tool, widget and skill files never import the driver at all. | A tool that opens its own connection skips the tenant. | rule 3 |
| 4 | Durable Object names are built only in `src/index.ts`, `src/rate-limit.ts` and `src/event-consumer.ts`, from `tenantObjectName`. | A name built by hand could point at another company's object. | rule 4 |
| 5 | The settings KV is read and written only in `src/settings.ts`, which builds keys with `tenantKey`. | A key without the company prefix could collide across companies. | rule 5 |
| 6 | No tool input schema has a company or user field. | The company and user come only from the verified token. | rule 6 |
| 7 | Secrets (`BETTER_AUTH_SECRET`, `REQUEST_STATE_KEY`) are read from `env` only in `src/index.ts` and `src/auth.ts`. | Fewer places that can leak a secret. | rule 7 |
| 8 | No import across step folders, and widgets never import server code. | Each step stands alone; widgets run in the browser. | rule 8 |

## What no check can see

Rules that depend on what code does at run time (a handler that re-checks authority, a tool that forgets its role check) are
covered by tests, not by this file. See `SECURITY.md` for those, and `scripts/check-architecture.sh` for the list of what the search
cannot catch.

## Changing a rule

1. Say why the rule is wrong, in `NOTES.md`.
2. Change the rule here **and** the script **in one commit that touches no other code**.
3. Change the code in a different commit.
