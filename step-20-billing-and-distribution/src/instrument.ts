import type { McpServer } from "@modelcontextprotocol/server";
import { requireScopes } from "@modelcontextprotocol/server";
import { forTenant, type TenantDatabase } from "./db";
import { errorTypeOf, logToolCall } from "./log";
import type { Tenant } from "./tenant";

/** The three scopes a token can carry. A tool needs exactly one. The ROLE check (admin or member) stays in the database. */
export const SCOPE_READ = "stockroom:read";
export const SCOPE_WRITE = "stockroom:write";
export const SCOPES = [SCOPE_READ, SCOPE_WRITE] as const;

/** A read-only tool needs the read scope; every other tool needs the write scope. (Write includes the right to read.) */
export function scopeFor(annotations: { readOnlyHint?: boolean } | undefined): string {
  return annotations?.readOnlyHint === true ? SCOPE_READ : SCOPE_WRITE;
}

export const INSERT_AUDIT_SQL = `
  INSERT INTO audit_log (org_id, user_id, tool, outcome, arg_names, request_id)
  VALUES ($1, $2, $3, $4, $5::text[], $6)`;
export const RECENT_AUDIT_SQL = `
  SELECT tool, outcome, user_id, arg_names, to_char(at, 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS at
    FROM audit_log WHERE org_id = $1 ORDER BY at DESC, audit_id DESC LIMIT $2`;

export type Outcome = "ok" | "error" | "denied" | "confirmation_requested";

/** How a tool result ended, for the audit log. Looks at the result only; never copies any of its text. */
export function outcomeOf(result: unknown): Outcome {
  const r = result as { isError?: boolean; resultType?: string; content?: { text?: string }[]; structuredContent?: { confirmation_required?: boolean } } | null;
  if (r?.resultType === "input_required" || r?.structuredContent?.confirmation_required) return "confirmation_requested";
  if (r?.isError) return r.content?.[0]?.text?.startsWith("403") || r.content?.[0]?.text?.startsWith("402") ? "denied" : "error";
  return "ok";
}

/**
 * Wraps registerTool once, in the server factory, so EVERY tool (including ones added later) gets two things without
 * each tool remembering them:
 *   1. a per-tool OAuth scope check (the SDK's requireScopes), switched on by ENFORCE_TOOL_SCOPES, because a token only
 *      carries these scopes once the sign-in server issues them (see SECURITY.md);
 *   2. (step 20) the plan check: one usage unit per ordinary call, a recoverable 402 when the plan's limit is reached;
 *   3. an audit row for every call: user, tool, how it ended, and the NAMES of the arguments (never their values).
 * The audit write is best effort: a failed write is logged and never breaks the tool.
 */
export function instrument(server: McpServer, deps: { database: TenantDatabase; identity: Tenant; enforceScopes: boolean; billing?: { gate: (tool: string) => Promise<{ isError: true; content: { type: "text"; text: string }[] } | null> } }): void {
  const { database, identity, enforceScopes, billing } = deps;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the wrapper passes any tool's config and callback straight through
  const original = server.registerTool.bind(server) as (name: string, config: any, callback: any) => unknown;

  const audit = async (tool: string, outcome: Outcome, args: unknown) => {
    try {
      const names = args && typeof args === "object" ? Object.keys(args as object).filter((k) => k !== "confirmation_token" && k !== "confirm_word") : [];
      await forTenant(database, (db) => db.query(INSERT_AUDIT_SQL, [identity.orgId, identity.userId, tool, outcome, names, identity.requestId]));
    } catch (error) {
      console.error("audit write failed", error instanceof Error ? error.message : error);
    }
  };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- see above
  server.registerTool = ((name: string, config: any, callback: any) => {
    // Step 20 (directory review): every tool must carry annotations.title as well as its hints. The title is already written once, as the tool's
    // `title`, so it is copied into the annotations here instead of being written twice in every tool.
    const annotated = config?.title && config?.annotations && !config.annotations.title ? { ...config, annotations: { ...config.annotations, title: config.title } } : config;
    const withScope = enforceScopes ? { ...annotated, scopeChallenge: requireScopes(scopeFor(annotated?.annotations)) } : annotated;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- see above
    const audited = async (...callArgs: any[]) => {
      const started = Date.now();
      const base = { tool: name, orgId: identity.orgId, userId: identity.userId, requestId: identity.requestId };
      let result: unknown;
      try {
        // Step 20: the plan check, at the start of EVERY tool call. A call over the limit returns a recoverable 402 message and runs nothing.
        const blocked = billing ? await billing.gate(name) : null;
        result = blocked ?? (await callback(...callArgs));
      } catch (error) {
        logToolCall({ ...base, durationMs: Date.now() - started, outcome: "error", errorType: errorTypeOf(error) });
        await audit(name, "error", callArgs[0]);
        throw error;
      }
      const outcome = outcomeOf(result);
      // One structured line per tool call (step 17): who, which tool, how long, how it ended. Never arguments or results.
      logToolCall({ ...base, durationMs: Date.now() - started, outcome });
      await audit(name, outcome, callArgs[0]);
      return result;
    };
    return original(name, withScope, audited);
  }) as typeof server.registerTool;
}
