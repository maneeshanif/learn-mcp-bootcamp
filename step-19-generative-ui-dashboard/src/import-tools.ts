import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant, type TenantDatabase } from "./db";
import {
  BATCH_SIZE,
  CSV_HEADER,
  FAILED_ROWS_SQL,
  GET_IMPORT_SQL,
  INSERT_IMPORT_SQL,
  LIST_IMPORTS_SQL,
  MAX_CSV_CHARS,
  MAX_ROWS,
  REFUSE_IMPORT_SQL,
  batchesOf,
  parseOrdersCsv,
  type ImportMessage,
} from "./imports";
import { span } from "./log";
import type { Limiter } from "./rate-limit";
import { envelopeFor, type Tenant } from "./tenant";

type ToolErrorResult = { isError: true; content: { type: "text"; text: string }[] };
type Helpers = {
  toolError: (text: string) => ToolErrorResult;
  safely: <T>(action: string, work: () => Promise<T>) => Promise<T | ToolErrorResult>;
};

/** How many failed rows get_import_status lists. The rest are counted, so the answer stays small for the model. */
const FAILED_ROWS_SHOWN = 10;

/**
 * The import tools (step 12). bulk_import_orders answers at once with an import id and puts the work on a queue; the Worker's
 * queue consumer (src/import-consumer.ts) saves the rows later, in the background. get_import_status reports on it.
 */
export function registerImportTools(
  server: McpServer,
  deps: { database: TenantDatabase; identity: Tenant; queue: Queue<ImportMessage>; limiter: Limiter },
  { toolError, safely }: Helpers,
): void {
  const { database, identity, queue, limiter } = deps;

  server.registerTool(
    "bulk_import_orders",
    {
      title: "Import orders from CSV",
      description:
        "Admin only. Import many orders at once from CSV text, in the background. The first line must be exactly " +
        `"${CSV_HEADER.join(",")}" and each following line is ONE order with one product: order_date as YYYY-MM-DD (or empty for today), ` +
        `the customer's exact email or name, the exact product name, and a whole quantity from 1 to 10000. At most ${MAX_ROWS} rows and ` +
        `${MAX_CSV_CHARS.toLocaleString("en")} characters; put names with commas in double quotes. The tool does NOT wait for the rows to be saved: it ` +
        "returns an import_id straight away. Then call get_import_status with that id until it says the import is finished, and tell the user " +
        "which rows failed and why. Orders are saved only for the signed-in company. Re-sending the same CSV creates a NEW import and new orders, " +
        "so only send it when the user asks. Counts toward the per-user write limit.",
      inputSchema: z.object({
        csv: z.string().min(1).max(MAX_CSV_CHARS).describe(`The CSV text, with the header line "${CSV_HEADER.join(",")}".`),
      }),
      outputSchema: z.object({ import_id: z.string(), total_rows: z.number().int(), batches: z.number().int(), status: z.string() }),
      // It writes (many orders, later) but never deletes or overwrites, and running it twice makes a second import.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ csv }) => {
      if (identity.role !== "admin") {
        return toolError("403 Forbidden: only company admins can import orders. Your role in this company is member. Ask a company admin.");
      }
      const limited = await limiter("bulk_import_orders");
      if (limited) return limited;
      const parsed = parseOrdersCsv(csv);
      if (!parsed.ok) return toolError(`${parsed.error} Nothing was imported.`);

      const importId = crypto.randomUUID().replaceAll("-", "").slice(0, 16);
      const batches = batchesOf(parsed.rows, BATCH_SIZE);
      return safely("start the import", async () => {
        await forTenant(database, (db) => db.query(INSERT_IMPORT_SQL, [identity.orgId, importId, identity.userId, parsed.rows.length]));
        const envelope = envelopeFor(identity); // the step 7 tenant envelope: company, user and request, on every message
        try {
          await span("queue.send_import", { orgId: identity.orgId, requestId: identity.requestId }, () => queue.sendBatch(batches.map((rows) => ({ body: { kind: "import_batch" as const, envelope, importId, rows } }))));
        } catch (error) {
          // Nothing reached the queue: end the import now so it does not look "running" forever.
          console.error("could not send the import batches", error);
          await forTenant(database, (db) => db.query(REFUSE_IMPORT_SQL, [identity.orgId, importId, "The import could not be queued. Nothing was saved. Try again."]));
          return toolError("The import could not be put on the queue, so nothing was imported. Try again in a moment.");
        }
        const text =
          `Import ${importId} started: ${parsed.rows.length} row(s) in ${batches.length} batch(es), being saved in the background. ` +
          "Call get_import_status with this import_id to follow it.";
        return {
          content: [{ type: "text" as const, text }],
          structuredContent: { import_id: importId, total_rows: parsed.rows.length, batches: batches.length, status: "running" },
        };
      });
    },
  );

  server.registerTool(
    "get_import_status",
    {
      title: "Check an import",
      description:
        "Report how an order import is going: rows saved, rows failed (the first few with the reason, so the CSV can be fixed), and whether it " +
        "is finished. Give the import_id from bulk_import_orders, or leave it out to see the caller's most recent imports. Only the caller's " +
        "own company's imports exist for this tool. If the status is still 'running', wait a few seconds and call it again. Read-only.",
      inputSchema: z.object({
        import_id: z.string().regex(/^[a-z0-9]{8,32}$/, "The id returned by bulk_import_orders.").optional().describe("The import to check. Leave out to list your latest imports."),
      }),
      outputSchema: z.object({
        imports: z.array(
          z.object({
            import_id: z.string(),
            status: z.string(),
            total_rows: z.number(),
            rows_done: z.number(),
            rows_failed: z.number(),
            refused_reason: z.string().nullable().optional(),
            failed_rows: z.array(z.object({ row: z.number(), reason: z.string() })).optional(),
            more_failed_rows: z.number().optional(),
          }),
        ),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ import_id }) =>
      safely("check the import", async () => {
        const result = await forTenant(database, async (db) => {
          if (!import_id) {
            return (await db.query<ImportRowOut>(LIST_IMPORTS_SQL, [identity.orgId, identity.userId])).rows.map((r) => ({ ...r }));
          }
          const one = (await db.query<ImportRowOut & { started_by: string }>(GET_IMPORT_SQL, [identity.orgId, import_id])).rows[0];
          // Another company's import is invisible (row-level security); another person's in this company is hidden too.
          if (!one || one.started_by !== identity.userId) return [];
          const failed = one.rows_failed > 0 ? (await db.query<{ row_no: number; detail: string }>(FAILED_ROWS_SQL, [identity.orgId, import_id, FAILED_ROWS_SHOWN])).rows : [];
          const { started_by: _owner, ...rest } = one;
          return [
            {
              ...rest,
              failed_rows: failed.map((f) => ({ row: f.row_no, reason: f.detail })),
              more_failed_rows: Math.max(0, one.rows_failed - failed.length),
            },
          ];
        });
        if (import_id && result.length === 0) return toolError(`No import ${import_id} was found for you. Check the id, or call get_import_status without an id to list your imports.`);
        const text =
          result.length === 0
            ? "You have no imports yet."
            : result
                .map(
                  (i) =>
                    `Import ${i.import_id}: ${i.status} - ${i.rows_done} saved, ${i.rows_failed} failed, of ${i.total_rows} row(s).` +
                    (i.refused_reason ? ` Stopped: ${i.refused_reason}` : "") +
                    ("failed_rows" in i && i.failed_rows?.length ? `\n${i.failed_rows.map((f) => `- ${f.reason}`).join("\n")}` : "") +
                    ("more_failed_rows" in i && i.more_failed_rows ? `\n...and ${i.more_failed_rows} more failed row(s).` : ""),
                )
                .join("\n");
        return { content: [{ type: "text" as const, text }], structuredContent: { imports: result } };
      }),
  );
}

type ImportRowOut = { import_id: string; status: string; total_rows: number; rows_done: number; rows_failed: number; refused_reason?: string | null };
