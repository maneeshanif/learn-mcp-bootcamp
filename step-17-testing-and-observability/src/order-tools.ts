import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { WIDGETS } from "./widgets";
import { forTenant, type TenantDatabase } from "./db";
import type { Tenant } from "./tenant";
import type { Limiter } from "./rate-limit";
import { recordOrderEvents } from "./events";
import { markUntrusted } from "./untrusted";
import type { Relay } from "./event-relay";
import {
  FIND_CUSTOMER_SQL,
  FIND_PRODUCTS_SQL,
  INSERT_ITEMS_SQL,
  INSERT_ORDER_SQL,
  LIST_ORDERS_SQL,
  SOME_PRODUCTS_SQL,
  SUMMARY_GROUPS,
  SUMMARY_TOTAL_SQL,
  summarySql,
} from "./queries";

/** What tools.ts shares with this file: the error shape and the "turn a database fault into a recoverable error" wrapper. */
type Helpers = {
  toolError: (text: string) => { isError: true; content: { type: "text"; text: string }[] };
  safely: <T>(action: string, work: () => Promise<T>) => Promise<T | { isError: true; content: { type: "text"; text: string }[] }>;
};

type OrderRow = { order_id: string; order_ref: string; order_date: string; customer: string; items: number; total: number };
type GroupRow = { label: string; orders: number; units: number; revenue: number };
type TotalRow = { orders: number; units: number; revenue: number };

/** A problem with what the caller asked for (not a database fault). Throwing it rolls the transaction back. */
class OrderProblem extends Error {}

/** Where the next page starts: the last row of this page, by (order_date, order_id). */
type Cursor = { d: string; id: string };
const encodeCursor = (c: Cursor) => btoa(JSON.stringify(c)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
function decodeCursor(text: string): Cursor | null {
  try {
    return z
      .object({ d: z.iso.date(), id: z.string().regex(/^[0-9]{1,18}$/) })
      .parse(JSON.parse(atob(text.replaceAll("-", "+").replaceAll("_", "/"))));
  } catch {
    return null;
  }
}

/** The model's text goes into ILIKE: make % and _ ordinary characters (the SQL says ESCAPE backslash). */
const escapeLike = (text: string) => text.replace(/[\\%_]/g, (ch) => "\\" + ch);

type PlacedOrder = {
  order_id: string;
  order_ref: string;
  order_date: string;
  customer: string;
  lines: { product: string; quantity: number; unit_price: number }[];
  total: number;
};
export type OrderRequest = {
  customer: string;
  items: { product: string; quantity: number }[];
  order_date?: string | undefined;
  order_ref?: string | undefined;
};
type PlaceResult = { ok: true; order: PlacedOrder } | { ok: false; error: ReturnType<Helpers["toolError"]> };

/**
 * The order logic behind create_order (steps 6 to 10), now a function so submit_draft (step 11) saves a draft
 * with exactly the same checks: one transaction, today's prices, the company set from the verified token.
 * A problem the caller can fix comes back as { ok: false, error }, and nothing was saved.
 */
export async function placeOrder(
  tenant: TenantDatabase,
  identity: Tenant,
  { customer, items, order_date, order_ref }: OrderRequest,
  toolError: Helpers["toolError"],
): Promise<PlaceResult> {
  const today = new Date().toISOString().slice(0, 10);
  if (order_date && order_date > today) return { ok: false, error: toolError(`order_date ${order_date} is in the future. Use ${today} or earlier.`) };
  const wanted = items.map((i) => i.product.toLowerCase());
  if (new Set(wanted).size !== wanted.length) {
    return { ok: false, error: toolError("A product appears on more than one line. Combine the quantities into one line per product.") };
  }
  try {
    const order = await forTenant(tenant, async (client) => {
      const found = (await client.query<{ customer_id: string; name: string }>(FIND_CUSTOMER_SQL, [identity.orgId, customer])).rows;
      if (found.length === 0) {
        throw new OrderProblem(`No customer matches "${customer}". Use the customer's exact email or exact name (list_orders shows customer names).`);
      }
      if (found.length > 1) throw new OrderProblem(`"${customer}" matches more than one customer. Use the customer's exact email.`);
      const buyer = found[0]!;

      const products = (await client.query<{ product_id: string; name: string; price: number }>(FIND_PRODUCTS_SQL, [identity.orgId, wanted])).rows;
      const byName = new Map(products.map((p) => [p.name.toLowerCase(), p]));
      const missing = items.filter((i) => !byName.has(i.product.toLowerCase())).map((i) => i.product);
      if (missing.length) {
        const some = (await client.query<{ name: string }>(SOME_PRODUCTS_SQL, [identity.orgId])).rows.map((r) => r.name);
        throw new OrderProblem(`No product matches: ${missing.map((m) => `"${m}"`).join(", ")}. Use exact product names, for example: ${some.join(", ")}.`);
      }

      const ref = order_ref ?? `ORD-${(order_date ?? today).replaceAll("-", "")}-${crypto.randomUUID().slice(0, 6).toUpperCase()}`;
      const inserted = (
        await client.query<{ order_id: string; order_ref: string; order_date: string }>(INSERT_ORDER_SQL, [
          identity.orgId,
          ref,
          buyer.customer_id,
          order_date ?? today,
          identity.userId,
        ])
      ).rows[0]!;
      const lines = (
        await client.query<{ line_no: number; product_id: string; quantity: number; unit_price: number }>(INSERT_ITEMS_SQL, [
          identity.orgId,
          inserted.order_id,
          items.map((_, index) => index + 1),
          items.map((i) => byName.get(i.product.toLowerCase())!.product_id),
          items.map((i) => i.quantity),
        ])
      ).rows;
      const nameOf = new Map(products.map((p) => [p.product_id, p.name]));
      const outLines = lines
        .sort((a, b) => a.line_no - b.line_no)
        .map((l) => ({ product: nameOf.get(l.product_id)!, quantity: l.quantity, unit_price: l.unit_price }));
      const total = Math.round(outLines.reduce((sum, l) => sum + l.quantity * l.unit_price, 0) * 100) / 100;
      // Step 15: the event is written in THIS transaction (the outbox), so a rolled-back order leaves no event behind.
      await recordOrderEvents(client, identity, { order_id: inserted.order_id, order_ref: inserted.order_ref, order_date: inserted.order_date, customer: buyer.name, total, lines: outLines.length });
      return { ...inserted, customer: buyer.name, lines: outLines, total };
    });
  return { ok: true, order };
  } catch (error) {
    // A problem the caller can fix. The whole transaction was rolled back, so nothing was saved.
    if (error instanceof OrderProblem) return { ok: false, error: toolError(`${error.message} Nothing was saved.`) };
    if ((error as { code?: string }).code === "23505") {
      return {
    ok: false,
    error: toolError(
        `An order with reference ${order_ref ?? "(generated)"} already exists, so this one was not saved. ` +
          "If you are retrying, check list_orders: the first attempt may have worked. Otherwise use a different order_ref.",
    ),
  };
    }
    console.error("tool failed while trying to create the order", error);
    return {
    ok: false,
    error: toolError(
      "Could not create the order because the database had a temporary problem. Nothing was saved. " +
        "Check list_orders to see whether it was recorded, then try again if it was not.",
    ),
  };
  }
}

/**
 * The production data tools: list_orders (filters and cursor pagination), get_sales_summary (totals
 * that fit the model's context) and create_order (validated, transactional). Like every tool, they
 * take no company or user as input: the company comes from the verified token, through forTenant.
 */
export function registerOrderTools(
  server: McpServer,
  tenant: TenantDatabase,
  identity: Tenant,
  { toolError, safely }: Helpers,
  // Step 11: the per-user rate limit. Every write tool calls it first.
  limiter?: Limiter,
  // Step 15: after the order is committed, publish its events from the outbox (never throws).
  relay?: Relay,
): void {
  registerAppTool(
    server,
    "list_orders",
    {
      title: "List orders",
      description:
        "List the caller's company's orders, newest first, one page at a time. Filters (all optional): " +
        "date_from and date_to (YYYY-MM-DD, inclusive), customer (part of the customer's name) and product " +
        "(part of a product name on the order). Each order shows its reference, date, customer, number of lines and total " +
        "in rupees. A page holds `limit` orders (default 20, at most 50). If more orders match, the result has a " +
        "`next_cursor`: pass it back as `cursor` with the SAME filters to get the next page, and stop when it is null. " +
        "Use it to browse or find specific orders. Where the app can show screens it opens an interactive orders TABLE " +
        "(sortable, with a Load more button), so show orders this way instead of retyping them. " +
        "For totals and rankings use get_sales_summary instead. For a whole monthly review (several calls, then a written summary) follow the monthly-sales-review skill rather than improvising. Read-only.",
      inputSchema: z.object({
        date_from: z.iso.date().optional().describe("Only orders on or after this date, YYYY-MM-DD."),
        date_to: z.iso.date().optional().describe("Only orders on or before this date, YYYY-MM-DD."),
        customer: z.string().trim().min(1).max(100).optional().describe("Part of a customer's name, any case."),
        product: z.string().trim().min(1).max(100).optional().describe("Part of a product name; matches orders that contain it."),
        limit: z.number().int().min(1).max(50).optional().describe("Orders per page, 1 to 50. Defaults to 20."),
        cursor: z.string().max(200).optional().describe("The next_cursor from the previous page. Leave out for the first page."),
      }),
      outputSchema: z.object({
        orders: z.array(
          z.object({
            order_id: z.string(),
            order_ref: z.string(),
            order_date: z.string(),
            customer: z.string(),
            items: z.number(),
            total: z.number().describe("Order total in rupees."),
          }),
        ),
        returned: z.number(),
        next_cursor: z.string().nullable().describe("Pass as `cursor` for the next page, or null when this was the last page."),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
      // The screen to show with this tool's result (MCP Apps). Hosts without screens ignore it and show the text.
      _meta: { ui: { resourceUri: WIDGETS.ordersTable.uri } },
    },
    async ({ date_from, date_to, customer, product, limit, cursor }) =>
      safely("list the orders", async () => {
        let after: Cursor | null = null;
        if (cursor) {
          after = decodeCursor(cursor);
          if (!after) {
            return toolError("That cursor is not valid. Call list_orders again without a cursor to start from the first page.");
          }
        }
        const pageSize = limit ?? 20;
        const rows = await forTenant(
          tenant,
          async (client) =>
            (
              await client.query<OrderRow>(LIST_ORDERS_SQL, [
                identity.orgId,
                date_from ?? null,
                date_to ?? null,
                customer ? escapeLike(customer) : null,
                product ? escapeLike(product) : null,
                after?.d ?? null,
                after?.id ?? null,
                pageSize + 1, // one extra row says whether another page exists
              ])
            ).rows,
        );
        const hasMore = rows.length > pageSize;
        const orders = rows.slice(0, pageSize);
        const last = orders.at(-1);
        const next_cursor = hasMore && last ? encodeCursor({ d: last.order_date, id: last.order_id }) : null;
        const text =
          orders.length === 0
            ? "No orders match."
            : [
                `${orders.length} order(s)${next_cursor ? " (more available: call again with the cursor)" : " (last page)"}:`,
                ...orders.map((o) => `- ${o.order_date} ${o.order_ref} | ${o.customer} | ${o.items} line(s) | Rs ${o.total}`),
                next_cursor ? `next_cursor: ${next_cursor}` : "",
              ]
                .filter(Boolean)
                .join("\n");
        return { content: [{ type: "text" as const, text: markUntrusted(text) }], structuredContent: { orders, returned: orders.length, next_cursor } };
      }),
  );

  registerAppTool(
    server,
    "get_sales_summary",
    {
      title: "Summarize sales",
      description:
        "Totals of the caller's company's sales (orders, units and revenue in rupees) grouped by month, " +
        "product or customer, optionally within a date range (date_from and date_to, YYYY-MM-DD, inclusive). " +
        "Months come oldest first; products and customers come highest revenue first, at most `limit` of them " +
        "(default 12, at most 50), plus the grand total so you can say how much the list leaves out. " +
        "Use it for 'how much did we sell', trends and rankings. Where the app can show screens it opens a bar CHART " +
        "with buttons to regroup by month, product or customer, so prefer it whenever the user wants to see or compare " +
        "numbers. To see individual orders use list_orders. For a whole monthly review (several calls, then a written summary) follow the monthly-sales-review skill rather than improvising. Read-only.",
      inputSchema: z.object({
        group_by: z.enum(SUMMARY_GROUPS).describe("Group the totals by month, product or customer."),
        date_from: z.iso.date().optional().describe("Only orders on or after this date, YYYY-MM-DD."),
        date_to: z.iso.date().optional().describe("Only orders on or before this date, YYYY-MM-DD."),
        limit: z.number().int().min(1).max(50).optional().describe("How many groups to return, 1 to 50. Defaults to 12."),
      }),
      outputSchema: z.object({
        group_by: z.string(),
        groups: z.array(z.object({ label: z.string(), orders: z.number(), units: z.number(), revenue: z.number() })),
        total: z.object({ orders: z.number(), units: z.number(), revenue: z.number() }),
        omitted_groups: z.boolean().describe("True when more groups exist than were returned."),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: WIDGETS.salesChart.uri } },
    },
    async ({ group_by, date_from, date_to, limit }) =>
      safely("summarize the sales", async () => {
        const n = limit ?? 12;
        const { groups, total } = await forTenant(tenant, async (client) => {
          const dates = [date_from ?? null, date_to ?? null];
          const found = await client.query<GroupRow>(summarySql(group_by), [identity.orgId, ...dates, n + 1]);
          const all = await client.query<TotalRow>(SUMMARY_TOTAL_SQL, [identity.orgId, ...dates]);
          return { groups: found.rows, total: all.rows[0]! };
        });
        const omitted_groups = groups.length > n;
        let shown = groups.slice(0, n);
        // Months were fetched newest first so the limit keeps the recent ones; read them oldest first.
        if (group_by === "month") shown = shown.reverse();
        const text = [
          `Sales by ${group_by}${date_from || date_to ? ` (${date_from ?? "start"} to ${date_to ?? "today"})` : ""}:`,
          ...shown.map((g) => `- ${g.label}: Rs ${g.revenue} (${g.orders} orders, ${g.units} units)`),
          omitted_groups ? `(showing ${n}; more exist)` : "",
          `Total: Rs ${total.revenue} (${total.orders} orders, ${total.units} units)`,
        ]
          .filter(Boolean)
          .join("\n");
        return {
          content: [{ type: "text" as const, text }],
          structuredContent: { group_by, groups: shown, total, omitted_groups },
        };
      }),
  );

  server.registerTool(
    "create_order",
    {
      title: "Create an order",
      description:
        "Record a NEW order for one of the caller's company's customers. Give the customer (their exact email or exact name), " +
        "one to 20 lines each with a product name (exact, any case) and a quantity, and optionally the order date " +
        "(YYYY-MM-DD, today or earlier; default today) and an order_ref of your own to make a retry safe. " +
        "Each line is priced at today's catalog price, which is copied onto the order. The order and all its lines are saved " +
        "together or not at all. It writes data, so only call it when the user asks to record an order, and show them the result. " +
        "If a name is not found the error says what to fix. To check the result use list_orders. " +
        "When the user wants to enter an order by hand and has not given every detail, call show_order_form instead; " +
        "its form calls this tool when the user presses Record order.",
      inputSchema: z.object({
        customer: z.string().trim().min(1).max(200).describe("The customer's exact email or exact name."),
        items: z
          .array(
            z.object({
              product: z.string().trim().min(1).max(120).describe("Exact product name, any case."),
              quantity: z.number().int().min(1).max(10_000).describe("Units ordered, a whole number from 1."),
            }),
          )
          .min(1)
          .max(20)
          .describe("The order lines. A product may appear only once."),
        order_date: z.iso.date().optional().describe("YYYY-MM-DD, today or earlier. Defaults to today."),
        order_ref: z
          .string()
          .regex(/^[A-Za-z0-9-]{3,40}$/, "Letters, digits and dashes, 3 to 40 characters.")
          .optional()
          .describe("Your own reference, to make a retry safe: the same reference cannot be saved twice. Generated if omitted."),
      }),
      outputSchema: z.object({
        order: z.object({
          order_id: z.string(),
          order_ref: z.string(),
          order_date: z.string(),
          customer: z.string(),
          lines: z.array(z.object({ product: z.string(), quantity: z.number(), unit_price: z.number() })),
          total: z.number().describe("Order total in rupees."),
        }),
      }),
      // It writes (readOnlyHint false) but never deletes or overwrites (destructiveHint false). Running it twice
      // makes two orders, so it is not idempotent unless the caller passes the same order_ref.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (args) => {
      // Step 11: the same per-user rate limit as every other write tool, checked before anything else.
      const limited = await limiter?.("create_order");
      if (limited) return limited;
      const placed = await placeOrder(tenant, identity, args, toolError);
      if (!placed.ok) return placed.error;
      const order = placed.order;
      await relay?.();
      const text =
        `Recorded ${order.order_ref} for ${order.customer} on ${order.order_date}:\n` +
        order.lines.map((l) => `- ${l.quantity} x ${l.product} at Rs ${l.unit_price}`).join("\n") +
        `\nTotal: Rs ${order.total}`;
      return { content: [{ type: "text" as const, text }], structuredContent: { order } };
    },
  );
}
