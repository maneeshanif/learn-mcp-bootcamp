import type { ConfirmationCodec } from "./confirm";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant, type TenantDatabase } from "./db";
import { registerOrderTools } from "./order-tools";
import { registerDashboardTools } from "./dashboard-tools";
import { registerInventoryTools } from "./inventory-tools";
import type { Relay } from "./event-relay";
import type { Limiter } from "./rate-limit";
import type { Tenant } from "./tenant";
import {
  ANOMALY_SQL,
  COMPARABLE_QUESTIONS,
  FLAT_SQL,
  QUESTIONS,
  QUESTION_NAMES,
  type ComparableQuestion,
} from "./questions";

/**
 * An error the model can act on. `isError: true` tells the host the call failed
 * without breaking the connection, and the text says what to do next.
 */
export function toolError(text: string) {
  return { isError: true as const, content: [{ type: "text" as const, text }] };
}

/**
 * Runs a tool's work and turns an unexpected failure (for example Neon being
 * briefly unreachable) into a recoverable tool error instead of a throw. The
 * details go to the Worker's logs, not to the model, so no internals leak.
 */
export async function safely<T>(action: string, work: () => Promise<T>) {
  try {
    return await work();
  } catch (error) {
    console.error(`tool failed while trying to ${action}`, error);
    return toolError(
      `Could not ${action} because the database had a temporary problem. ` +
        "Try the same call again in a moment. If it keeps failing, tell the user the sales database is unavailable.",
    );
  }
}

// A row from a business query: column name to a plain value.
const Row = z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null(), z.array(z.string())]));
type RowData = z.infer<typeof Row>;

const limitField = z
  .number()
  .int()
  .min(1)
  .max(20)
  .optional()
  .describe("For ranking questions (top_products, best_customers): how many rows to return, 1 to 20. Defaults to 5.");

const questionList = QUESTION_NAMES.map((q) => `${q} (${QUESTIONS[q].about})`).join(" ");

/** A few columns of a table, as text a model can read. */
function asTable(rows: RowData[]): string {
  if (rows.length === 0) return "(no rows)";
  const columns = Object.keys(rows[0]!);
  const body = rows.map((r) => columns.map((c) => String(Array.isArray(r[c]) ? (r[c] as string[]).join(" / ") : r[c])).join(" | "));
  return [columns.join(" | "), ...body].join("\n");
}

/**
 * Registers the Stockroom sales tools on a server. Called from the factory on
 * every request. All three business tools are read-only and run FIXED SQL: the
 * model chooses a question by name and never writes a query. Every query is
 * filtered by the signed-in caller's company.
 *
 * Descriptions are written for the model: they say what the tool does, when to
 * use it, what comes back and which sibling tool to use instead.
 */
export function registerTools(
  server: McpServer,
  // The database this company's data lives in, chosen by the tenant router (src/router.ts) from the
  // verified token. Tools never learn whether it is the shared database or a dedicated one.
  tenant: TenantDatabase,
  // The signed-in caller, resolved from the verified token. Every query is
  // scoped to it; no tool takes a user or company as input.
  identity: Tenant,
  db: D1Database,
  // Step 11: the per-user rate limit for write tools, backed by the caller's UserState Durable Object.
  limiter?: Limiter,
  relay?: Relay,
  codec?: ConfirmationCodec,
): void {
  // Every business query runs through forTenant: one transaction, the company set from the verified token.
  server.registerTool(
    "describe_schema",
    {
      title: "Describe the sales database",
      description:
        "Show the sales database's tables, their columns and their keys. Use it when the user asks how the " +
        "data is organized, what can be asked, or to explain the design (primary keys, foreign keys and the " +
        "normalized tables customers, categories, products, orders and order_items). The `staging` schema " +
        "holds the original flat spreadsheet and the 1NF and 2NF steps. Read-only. To get actual numbers use " +
        "answer_business_question instead.",
      inputSchema: z.object({
        schema: z
          .enum(["public", "staging"])
          .optional()
          .describe("'public' is the normalized design; 'staging' is the flat spreadsheet and the 1NF/2NF steps. Omit for both."),
      }),
      outputSchema: z.object({
        tables: z.array(
          z.object({
            schema: z.string(),
            table: z.string(),
            columns: z.array(z.object({ name: z.string(), type: z.string(), nullable: z.boolean() })),
            constraints: z.array(z.string()).describe("Primary keys, foreign keys, unique and check constraints."),
          }),
        ),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ schema }) =>
      safely("describe the schema", async () => {
        const schemas = schema ? [schema] : ["public", "staging"];
        const { columns, constraints } = await forTenant(tenant, async (client) => ({
          columns: (
            await client.query<{ schema: string; table: string; column: string; type: string; nullable: string }>(
              `SELECT c.table_schema AS schema, c.table_name AS table, c.column_name AS column,
                      c.data_type AS type, c.is_nullable AS nullable
                 FROM information_schema.columns c
                 JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
                WHERE t.table_type = 'BASE TABLE' AND c.table_schema = ANY($1)
                  AND c.table_name <> 'schema_migrations'
                ORDER BY c.table_schema, c.table_name, c.ordinal_position`,
              [schemas],
            )
          ).rows,
          constraints: (
            await client.query<{ schema: string; table: string; definition: string }>(
              `SELECT n.nspname AS schema, cl.relname AS table, pg_get_constraintdef(con.oid) AS definition
                 FROM pg_constraint con
                 JOIN pg_class cl ON cl.oid = con.conrelid
                 JOIN pg_namespace n ON n.oid = cl.relnamespace
                WHERE n.nspname = ANY($1) AND con.contype IN ('p', 'f', 'u', 'c')
                  AND cl.relname <> 'schema_migrations'
                ORDER BY n.nspname, cl.relname, con.contype DESC, con.conname`,
              [schemas],
            )
          ).rows,
        }));

        const tables = new Map<string, { schema: string; table: string; columns: { name: string; type: string; nullable: boolean }[]; constraints: string[] }>();
        for (const c of columns) {
          const key = `${c.schema}.${c.table}`;
          if (!tables.has(key)) tables.set(key, { schema: c.schema, table: c.table, columns: [], constraints: [] });
          tables.get(key)!.columns.push({ name: c.column, type: c.type, nullable: c.nullable === "YES" });
        }
        for (const k of constraints) tables.get(`${k.schema}.${k.table}`)?.constraints.push(k.definition);

        const list = [...tables.values()];
        const text = list
          .map(
            (t) =>
              `${t.schema}.${t.table}\n` +
              t.columns.map((c) => `  ${c.name} ${c.type}${c.nullable ? "" : " NOT NULL"}`).join("\n") +
              (t.constraints.length ? "\n  constraints:\n" + t.constraints.map((c) => `    ${c}`).join("\n") : ""),
          )
          .join("\n\n");
        return { content: [{ type: "text" as const, text }], structuredContent: { tables: list } };
      }),
  );

  server.registerTool(
    "answer_business_question",
    {
      title: "Answer a business question",
      description:
        "Answer one named question about the caller's company's sales from the normalized database. Pick the " +
        `question by name. The questions are: ${questionList} ` +
        "Use it whenever the user asks for sales numbers, rankings or trends. It runs a fixed, reviewed query, " +
        "so you cannot ask anything outside this list; if the user wants something else, say which of these " +
        "is closest. Money is in rupees. Read-only. To explain the design use describe_schema; to show why the " +
        "old spreadsheet gave wrong answers use compare_designs.",
      inputSchema: z.object({
        question: z.enum(QUESTION_NAMES).describe("Which question to answer, from the list in the tool description."),
        limit: limitField,
      }),
      outputSchema: z.object({
        question: z.string(),
        about: z.string(),
        rows: z.array(Row),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ question, limit }) =>
      safely("answer the question", async () => {
        const q = QUESTIONS[question];
        const params: unknown[] = q.ranked ? [identity.orgId, limit ?? 5] : [identity.orgId];
        const result = await forTenant(tenant, (client) => client.query<RowData>(q.sql, params));
        const rows = result.rows;
        const text = rows.length === 0 ? `No rows for ${question}. ${q.about}` : `${q.about}\n${asTable(rows)}`;
        return { content: [{ type: "text" as const, text }], structuredContent: { question, about: q.about, rows } };
      }),
  );

  server.registerTool(
    "compare_designs",
    {
      title: "Compare the flat spreadsheet with the normalized design",
      description:
        "Ask the SAME question of the original flat spreadsheet (staging.flat_sales) and of the normalized " +
        "tables, then report how the answers differ and which anomalies in the flat sheet cause it (a " +
        "customer with two cities, one product in two categories or at two prices, rows with several " +
        "products in one cell). Use it when the user asks why the spreadsheet gave odd or conflicting " +
        "answers, or why normalization matters. The spreadsheet is shared sample data; the normalized side is " +
        "the caller's company. Read-only.",
      inputSchema: z.object({
        question: z.enum(COMPARABLE_QUESTIONS).describe("The question to ask both designs."),
        limit: limitField,
      }),
      outputSchema: z.object({
        question: z.string(),
        flat: z.object({ rows: z.array(Row), skippedRows: z.number().describe("Rows the flat query could not read because a cell holds several values.") }),
        normalized: z.object({ rows: z.array(Row) }),
        differences: z.array(z.string()),
        anomalies: z.array(z.string()),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ question, limit }) =>
      safely("compare the designs", async () => {
        const n = limit ?? 5;
        const ranked = QUESTIONS[question].ranked;
        const data = await forTenant(tenant, async (client) => {
          const flatParams: unknown[] = ranked ? [n] : [];
          const normParams: unknown[] = ranked ? [identity.orgId, n] : [identity.orgId];
          const flat = await client.query<RowData>(FLAT_SQL[question as ComparableQuestion], flatParams);
          const normalized = await client.query<RowData>(QUESTIONS[question].sql, normParams);
          const multi = (await client.query<{ rows: number; order_refs: string[] }>(ANOMALY_SQL.multiValueRows)).rows[0]!;
          const cities = (await client.query<{ customer: string; cities: string[] }>(ANOMALY_SQL.customersWithManyCities)).rows;
          const categories = (await client.query<{ product: string; categories: string[] }>(ANOMALY_SQL.productsWithManyCategories)).rows;
          const prices = (await client.query<{ product: string; prices: string[] }>(ANOMALY_SQL.productsWithManyPrices)).rows;
          const one = (await client.query<{ customers: string[] | null; products: string[] | null }>(ANOMALY_SQL.factsInOneRow)).rows[0]!;
          return { flat: flat.rows, normalized: normalized.rows, multi, cities, categories, prices, one };
        });

        const anomalies: string[] = [];
        if (data.multi.rows > 0)
          anomalies.push(
            `${data.multi.rows} spreadsheet rows (${data.multi.order_refs.join(", ")}) put several products in one cell, ` +
              "so they cannot be added up and are left out of the flat answer (first normal form is broken).",
          );
        for (const c of data.cities)
          anomalies.push(`${c.customer} appears with ${c.cities.length} cities (${c.cities.join(", ")}): the customer's city is repeated on every row, so it drifted (update anomaly).`);
        for (const c of data.categories)
          anomalies.push(`${c.product} is filed under ${c.categories.length} category spellings (${c.categories.join(", ")}).`);
        for (const p of data.prices)
          anomalies.push(`${p.product} was sold at ${p.prices.length} prices (${p.prices.join(", ")}): the price is repeated on every row.`);
        if (data.one.customers?.length || data.one.products?.length)
          anomalies.push(
            `Some facts live in a single row: customer(s) ${data.one.customers?.join(", ") ?? "none"}; product(s) ${data.one.products?.join(", ") ?? "none"}. ` +
              "Delete that row and the customer or product is lost (delete anomaly). A product that has never sold cannot be recorded at all (insert anomaly).",
          );

        // Compare the two answers by their first column (the label of each row).
        const differences: string[] = [];
        const labelOf = (r: RowData) => String(Object.values(r)[0]);
        const normByLabel = new Map(data.normalized.map((r) => [labelOf(r), r]));
        const flatByLabel = new Map(data.flat.map((r) => [labelOf(r), r]));
        for (const [label, flatRow] of flatByLabel) {
          const normRow = normByLabel.get(label);
          if (!normRow) {
            differences.push(`"${label}" is in the flat answer but not in the normalized one.`);
          } else if (JSON.stringify(flatRow) !== JSON.stringify(normRow)) {
            differences.push(`"${label}": flat ${JSON.stringify(flatRow)} vs normalized ${JSON.stringify(normRow)}.`);
          }
        }
        for (const label of normByLabel.keys()) {
          if (!flatByLabel.has(label)) differences.push(`"${label}" is in the normalized answer but not in the flat one.`);
        }
        if (differences.length === 0) differences.push("The two answers match for this question.");

        const text = [
          `Question: ${question}`,
          `Flat spreadsheet:\n${asTable(data.flat)}`,
          `Normalized design:\n${asTable(data.normalized)}`,
          `Differences:\n${differences.slice(0, 12).map((d) => `- ${d}`).join("\n")}`,
          `Anomalies in the flat sheet:\n${anomalies.map((a) => `- ${a}`).join("\n")}`,
        ].join("\n\n");
        return {
          content: [{ type: "text" as const, text }],
          structuredContent: {
            question,
            flat: { rows: data.flat, skippedRows: data.multi.rows },
            normalized: { rows: data.normalized },
            differences: differences.slice(0, 12),
            anomalies,
          },
        };
      }),
  );

  // The production data tools: list_orders, get_sales_summary and create_order.
  registerOrderTools(server, tenant, identity, { toolError, safely }, limiter, relay);
  // Step 19: the dashboard tools (KPI cards and the one-screen dashboard).
  registerDashboardTools(server, tenant, identity, { toolError, safely });
  // Step 21: Stockroom Inventory core tools (stock, suppliers, purchase orders).
  registerInventoryTools(server, tenant, identity, { toolError, safely }, limiter, codec);

  server.registerTool(
    "list_company_members",
    {
      title: "List company members",
      description:
        "List the people in the caller's company with their role (member or admin). Admin only: " +
        "a member gets a 403-style error. Use it when an admin asks who has access.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        members: z.array(z.object({ name: z.string(), email: z.string(), role: z.string() })),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      // The role was looked up in the membership table for THIS request, not read from the token.
      if (identity.role !== "admin") {
        return toolError(
          "403 Forbidden: only company admins can list members. Your role is member. Ask a company admin.",
        );
      }
      return safely("list company members", async () => {
        const { results } = await db
          .prepare(
            `SELECT u.name AS name, u.email AS email, m.role AS role
               FROM member m JOIN user u ON u.id = m.userId
              WHERE m.organizationId = ?1 ORDER BY m.createdAt LIMIT 200`,
          )
          .bind(identity.orgId)
          .all<{ name: string; email: string; role: string }>();
        return {
          content: [
            {
              type: "text" as const,
              text: [`${results.length} member(s):`, ...results.map((m) => `- ${m.name} <${m.email}> (${m.role})`)].join("\n"),
            },
          ],
          structuredContent: { members: results },
        };
      });
    },
  );
}
