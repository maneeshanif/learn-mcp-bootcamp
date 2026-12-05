import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant, type TenantDatabase } from "./db";
import { RECENT_AUDIT_SQL } from "./instrument";
import type { Tenant } from "./tenant";

type ToolErrorResult = { isError: true; content: { type: "text"; text: string }[] };
type Helpers = {
  toolError: (text: string) => ToolErrorResult;
  safely: <T>(action: string, work: () => Promise<T>) => Promise<T | ToolErrorResult>;
};

/** Admin only: the recent tool calls of the company. Names of arguments, never values. */
export function registerAuditTools(server: McpServer, deps: { database: TenantDatabase; identity: Tenant }, { toolError, safely }: Helpers): void {
  const { database, identity } = deps;
  server.registerTool(
    "list_audit_log",
    {
      title: "List the audit log",
      description: "Admin only. The company's most recent tool calls: when, who (user id), which tool and how it ended (ok, error, denied, confirmation_requested). Argument names only, never their values. Read-only.",
      inputSchema: z.object({ limit: z.number().int().min(1).max(100).default(20).describe("How many entries, 1 to 100.") }),
      outputSchema: z.object({ entries: z.array(z.object({ at: z.string(), user_id: z.string(), tool: z.string(), outcome: z.string(), arg_names: z.array(z.string()) })) }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ limit }) => {
      if (identity.role !== "admin") return toolError("403 Forbidden: only company admins can read the audit log. Your role in this company is member. Ask a company admin.");
      return safely("read the audit log", async () => {
        const entries = (await forTenant(database, (db) => db.query<{ at: string; user_id: string; tool: string; outcome: string; arg_names: string[] }>(RECENT_AUDIT_SQL, [identity.orgId, limit]))).rows;
        const text = entries.length === 0 ? "The audit log is empty." : entries.map((e) => `${e.at} ${e.user_id} ${e.tool} ${e.outcome}`).join("\n");
        return { content: [{ type: "text" as const, text }], structuredContent: { entries } };
      });
    },
  );
}
