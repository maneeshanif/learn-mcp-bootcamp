# Test plan (step 17)

| What | Unit (pure logic) | Integration over MCP (two companies, real test branch) | Eval (does the model pick the right tool?) | Manual pass |
| --- | --- | --- | --- | --- |
| Tools (sales, orders, drafts, imports, reports, tasks, events, company, audit) | CSV parsing, report math, task status mapping, webhook URL check, confirmation codec | `test/*.test.ts` call every tool as two people | `npm run evals` choice-only and read-only runs | each client |
| Resources, prompts, skills | skill packing | `skills.test.ts`, `search.test.ts` | prompts that should (not) use a skill | each client |
| Widgets | `widgets/` typecheck, parse functions | `widgets.test.ts` (resource served, tool points at it) | | the screens in each client |
| Auth and tenancy | `tenant.ts` helpers, envelope parsing | `tenant-isolation*.test.ts`, `query-check.ts` (every SQL statement filters `org_id` itself) | | sign in, choose company, switch |
| Durable Objects | rate window math | `user-state.test.ts` (30 simultaneous calls: exactly 20 allowed) | | |
| Queue consumers | batching, idempotent refs | `imports.test.ts`, `events.test.ts` (duplicate delivery, removal and demotion mid-run) | | |
| Workflows, tasks | `report-math.test.ts`, `tasks.test.ts` pure parts | `reports.test.ts`, `tasks.test.ts` (tool side); the Workflow steps run in the deployed Worker | | start, watch, cancel in each client |
| Events | event definitions, hints | `events.test.ts` | | trigger each event |
| Security | codec, scopes, redaction | `security.test.ts` | | the manual check in `SECURITY.md` |

What each kind catches that the others do not:
- **Unit tests** are fast and pin down logic (a wrong total, a bad URL rule) without a database.
- **Integration tests** catch what only shows when the pieces meet: a missing grant, a policy that lets a row through, a tool that forgot the role check.
- **Evals** catch what no code test can: the model choosing the wrong tool or wrong arguments because of how a name or description reads.
- **The manual pass** catches what differs between clients (widgets, confirmations, sign-in).
