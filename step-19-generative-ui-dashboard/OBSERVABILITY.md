# Observability (step 17): where to look when something breaks

## What is recorded

| Signal | Where it comes from | What it holds |
| --- | --- | --- |
| **Tool-call line** (`event: "tool_call"`) | `src/instrument.ts` through `src/log.ts`, one per tool call | tool, company id, user id, request id, duration, outcome (`ok`, `error`, `denied`, `confirmation_requested`), error type. **Never** arguments, results, tokens or email addresses. |
| **Span line** (`event: "span"`) | `span()` in `src/log.ts` around database transactions, queue sends and Workflow starts | name (`db.transaction`, `queue.send_events`, `queue.send_import`, `workflow.create`), duration, company id, error type |
| **Workers Logs** | `observability.enabled` in `wrangler.jsonc` | every `console.log` line above, searchable by field |
| **Workers traces** | `observability.traces.enabled` | automatic spans for the request, subrequests and bindings, joined into one trace per request |
| **Audit log** | `audit_log` table (step 16) | who called which tool and how it ended, for admins (`list_audit_log`) |

## Where to look

1. **"A tool returned an error."** Cloudflare dashboard → Workers & Pages → this Worker → Observability → Logs. Filter `event = tool_call` and `outcome = error`; the `requestId` ties it to the spans of the same request.
2. **"It is slow."** Filter `event = span`, sort by `durationMs`. `db.transaction` slow means Neon or Hyperdrive; `queue.send_*` slow means the queue; `workflow.create` slow means the Workflow service.
3. **"Something was denied."** Filter `outcome = denied`, or ask an admin to call `list_audit_log`.
4. **"A background job did not finish."** Imports: `get_import_status`. Reports and tasks: `get_report_status` / `get_task`. Events: `list_recent_events`, and Queues → this queue → the dead-letter queue.
5. **"Is it one company?"** Add `orgId = <id>` to any filter.

## What must never be logged

Tokens, secrets, connection strings, request bodies, tool arguments or results, email addresses, names a person typed. `redact()` in `src/log.ts` drops keys that look like these, but the rule is: **do not pass them in**.

## Metrics to watch (Cloudflare dashboard)

Requests and errors per status; CPU time; Hyperdrive queries and latency; Queue backlog and dead-letter depth; Workflow instance failures.
