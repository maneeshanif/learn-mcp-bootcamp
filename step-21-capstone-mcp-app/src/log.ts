/**
 * Structured logs and spans (step 17). One JSON object per line, so Workers Logs can index every field and a person can filter
 * ("tool = remove_member and outcome = denied"). Rules:
 *   - IDs and names only: company id, user id, request id, tool name. Never an argument value, a token, a connection string, an
 *     email address or any text a person typed;
 *   - an error is logged by its TYPE, never its message (a message can carry data);
 *   - `redact` is the last line of defence for any object that is logged: it drops keys that look like secrets or personal data.
 */
const SENSITIVE_KEY = /token|secret|password|passwd|authorization|cookie|api[-_]?key|connection|credential|email|phone|key$/i;

/** Returns a copy without any key that looks sensitive, at any depth. Long strings are cut so a log line stays small. */
export function redact(value: unknown, depth = 0): unknown {
  if (value === null || typeof value !== "object") return typeof value === "string" && value.length > 200 ? `${value.slice(0, 200)}...` : value;
  if (depth > 4) return "[deep]";
  if (Array.isArray(value)) return value.slice(0, 20).map((v) => redact(v, depth + 1));
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).filter(([k]) => !SENSITIVE_KEY.test(k)).map(([k, v]) => [k, redact(v, depth + 1)]));
}

export function logEvent(event: string, fields: Record<string, unknown>): void {
  console.log(JSON.stringify({ event, ...(redact(fields) as Record<string, unknown>) }));
}

/** The kind of an error ("TypeError", "NoAccessError", a Postgres code like "23505"), never its message. */
export function errorTypeOf(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === "string" && code.length <= 12) return code;
  return error instanceof Error ? error.name : typeof error;
}

export type ToolCallLog = { tool: string; orgId: string; userId: string; requestId: string; durationMs: number; outcome: string; errorType?: string };
export const logToolCall = (entry: ToolCallLog) => logEvent("tool_call", entry);

/**
 * A custom span around work that talks to something else (the database, a queue, a Workflow, a webhook). It logs the name, how long
 * it took and whether it failed. With Workers tracing switched on in wrangler.jsonc the platform adds its own spans for the same
 * calls; this one is the part we name ourselves, and it shows up in Workers Logs even where tracing is off.
 */
export async function span<T>(name: string, attributes: { orgId?: string; requestId?: string }, work: () => Promise<T>): Promise<T> {
  const started = Date.now();
  let failed: string | undefined;
  try {
    return await work();
  } catch (error) {
    failed = errorTypeOf(error);
    throw error;
  } finally {
    logEvent("span", { name, durationMs: Date.now() - started, ...attributes, ...(failed ? { errorType: failed } : {}) });
  }
}
