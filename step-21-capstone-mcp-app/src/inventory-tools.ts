import type { CallToolResult, ServerContext } from "@modelcontextprotocol/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import { forTenant, type TenantDatabase } from "./db";
import type { Tenant } from "./tenant";
import type { Limiter } from "./rate-limit";
import { markUntrusted } from "./untrusted";
import { WIDGETS } from "./widgets";
import { confirmationFields, requireConfirmation, type ConfirmationCodec } from "./confirm";
import {
  ADD_STOCK_SQL, EXPIRING_BATCHES_SQL, FIND_SUPPLIER_SQL, INSERT_BATCH_SQL, GET_PO_SQL, INSERT_PO_LINES_SQL, INSERT_PO_SQL, INVENTORY_KPIS_SQL, LIST_POS_SQL, LIST_STOCK_SQL,
  LIST_SUPPLIERS_SQL, LOCK_OPEN_PO_SQL, MARK_PO_RECEIVED_SQL, PO_DETAIL_LINES_SQL, PO_LINES_SQL, PO_PRODUCTS_BY_NAME_SQL, REORDER_CANDIDATES_SQL, SUPPLIER_PRODUCTS_SQL,
} from "./inventory-queries";

type ToolErrorResult = { isError: true; content: { type: "text"; text: string }[] };
type Helpers = {
  toolError: (text: string) => ToolErrorResult;
  safely: <T>(action: string, work: () => Promise<T>) => Promise<T | ToolErrorResult>;
};

/** A problem the caller can fix. Throwing it rolls the transaction back, so nothing is saved. */
class InventoryProblem extends Error {}
const escapeLike = (text: string) => text.replace(/[\\%_]/g, (ch) => "\\" + ch);

type StockRow = { product_id: string; name: string; supplier: string; on_hand: number; reorder_point: number; reorder_qty: number; low: boolean };
const StockRowSchema = z.object({ product_id: z.string(), name: z.string(), supplier: z.string(), on_hand: z.number(), reorder_point: z.number(), reorder_qty: z.number(), low: z.boolean() });
type PoSummary = { po_id: string; po_ref: string; supplier: string; status: string; created: string; lines: number; total: number };
const PoSummarySchema = z.object({ po_id: z.string(), po_ref: z.string(), supplier: z.string(), status: z.string(), created: z.string(), lines: z.number(), total: z.number() });

/** What the purchase-order card shows: the header, every line and the total. Used by get, create and receive. */
const PoCardSchema = z.object({
  po_ref: z.string(),
  supplier: z.string(),
  status: z.enum(["open", "received", "cancelled"]),
  created: z.string(),
  received: z.string().nullable(),
  lines: z.array(z.object({ product: z.string(), quantity: z.number(), unit_cost: z.number() })),
  total: z.number(),
});
type PoCard = z.infer<typeof PoCardSchema>;

/** A batch that has expired or expires soon (list_expiring_stock). */
const ExpiringBatchSchema = z.object({
  product: z.string(), batch_no: z.string(), expiry_date: z.string(), days_left: z.number(), quantity: z.number(),
  unit_cost: z.number(), value_at_risk: z.number(), supplier: z.string(), expired: z.boolean(),
});
type ExpiringBatch = z.infer<typeof ExpiringBatchSchema>;

/** A calendar date the user typed, checked to be a real date (2026-02-30 is refused). */
const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use the date as YYYY-MM-DD, for example 2027-06-30.")
  .refine((d) => !Number.isNaN(Date.parse(d)) && new Date(d).toISOString().slice(0, 10) === d, "That is not a real date.");

/** The transaction client forTenant hands a callback (typed from forTenant, so this file never imports the driver: ARCHITECTURE.md rule 3). */
type Tx = Parameters<Parameters<typeof forTenant>[1]>[0];

/** Reads one purchase order for the card, inside the caller's transaction (so it sees the company's rows only). */
async function loadPo(c: Tx, orgId: string, poRef: string): Promise<PoCard | null> {
  const head = (await c.query<{ po_id: string; po_ref: string; supplier: string; status: PoCard["status"]; created: string; received: string | null }>(GET_PO_SQL, [orgId, poRef])).rows[0];
  if (!head) return null;
  const lines = (await c.query<{ product: string; quantity: number; unit_cost: number }>(PO_DETAIL_LINES_SQL, [orgId, head.po_id])).rows;
  const total = Math.round(lines.reduce((s, l) => s + l.quantity * l.unit_cost, 0) * 100) / 100;
  return { po_ref: head.po_ref, supplier: head.supplier, status: head.status, created: head.created, received: head.received, lines, total };
}

/** The card as text, for clients that show no screens and for the model's own next step. */
const poText = (po: PoCard) =>
  [`${po.po_ref} from ${po.supplier}: ${po.status}, created ${po.created}${po.received ? `, received ${po.received}` : ""}, total ${po.total}.`,
    ...po.lines.map((l) => `- ${l.product}: ${l.quantity} at ${l.unit_cost}`)].join("\n");

/**
 * Stockroom Inventory's core tools (step 21). None takes a company or a user: both come from the verified token.
 * Roles: a member is "staff" (reads, and receives stock), an admin is a "manager" (also places purchase orders).
 *  - list_stock, list_suppliers, list_purchase_orders, get_inventory_kpis, list_expiring_stock: read-only.
 *  - show_inventory_dashboard, show_reorder_form, get_purchase_order: read-only, each opens a screen.
 *  - create_purchase_order: manager only. Writes one order with today's catalog costs, in one transaction.
 *  - receive_purchase_order: staff or manager. Adds the ordered quantities to stock, once (the order is locked first), and records
 *    each line's batch number and expiry date when the user gives them (the pharmacy client's main need, CLIENT.md).
 *
 * Screens (MCP Apps, step 9 and 19): the model picks one from the user's intent, guided by the descriptions below.
 *   "what is low / how much X do we have"     -> list_stock               -> stock table
 *   "how is the stockroom / overview"         -> show_inventory_dashboard -> inventory dashboard
 *   "reorder / restock the low items"         -> show_reorder_form        -> reorder form (which calls create_purchase_order)
 *   "show PO-... / order placed / delivery in"-> get_purchase_order, create_purchase_order, receive_purchase_order -> purchase-order card
 * Every result also carries the same facts as text, so a client without screens loses nothing.
 */
export function registerInventoryTools(
  server: McpServer,
  tenant: TenantDatabase,
  identity: Tenant,
  { toolError, safely }: Helpers,
  limiter?: Limiter,
  // Step 21 follow-up: a purchase order commits the company to pay a supplier, so it is confirmed first (the step 16 pattern).
  codec?: ConfirmationCodec,
): void {
  registerAppTool(
    server,
    "list_stock",
    {
      title: "Stock levels",
      description:
        "List products with units on hand, reorder point and supplier, lowest stock first. Use it for 'what is running low', 'how much X do we have' " +
        "or a weekly stock check. Set low_only to see only items at or below their reorder point. Where the app can show screens it opens a " +
        "STOCK TABLE the user can filter. For an overview use show_inventory_dashboard; to order the low items use show_reorder_form. Read-only.",
      inputSchema: z.object({
        low_only: z.boolean().optional().describe("Only items at or below their reorder point. Default false."),
        name: z.string().trim().min(1).max(80).optional().describe("Part of a product name to filter by."),
        limit: z.number().int().min(1).max(100).optional().describe("How many rows, 1 to 100. Default 25."),
      }),
      outputSchema: z.object({ items: z.array(StockRowSchema) }),
      annotations: { readOnlyHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: WIDGETS.stockTable.uri } },
    },
    async ({ low_only, name, limit }) =>
      safely("list stock", async () => {
        const items = await forTenant(tenant, async (c) =>
          (await c.query<StockRow>(LIST_STOCK_SQL, [identity.orgId, low_only ?? false, name ? escapeLike(name) : null, limit ?? 25])).rows,
        );
        const low = items.filter((i) => i.low).length;
        return {
          content: [{ type: "text" as const, text: markUntrusted([`${items.length} item(s), ${low} at or below the reorder point.`, ...items.map((i) => `- ${i.name} (product ${i.product_id}): ${i.on_hand} on hand, reorder at ${i.reorder_point}, reorder qty ${i.reorder_qty}, supplier ${i.supplier}${i.low ? " [LOW]" : ""}`)].join("\n")) }],
          structuredContent: { items },
        };
      }),
  );

  server.registerTool(
    "list_suppliers",
    {
      title: "Suppliers",
      description: "List the company's suppliers with contact email, lead time in days and terms. Use it before ordering. Read-only.",
      inputSchema: z.object({ limit: z.number().int().min(1).max(100).optional().describe("How many suppliers. Default 25.") }),
      outputSchema: z.object({ suppliers: z.array(z.object({ supplier_id: z.string(), name: z.string(), email: z.string(), lead_days: z.number(), terms: z.string() })) }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ limit }) =>
      safely("list suppliers", async () => {
        const suppliers = await forTenant(tenant, async (c) =>
          (await c.query<{ supplier_id: string; name: string; email: string; lead_days: number; terms: string }>(LIST_SUPPLIERS_SQL, [identity.orgId, limit ?? 25])).rows,
        );
        return { content: [{ type: "text" as const, text: markUntrusted([`${suppliers.length} supplier(s).`, ...suppliers.map((s) => `- ${s.name} (supplier ${s.supplier_id}): ${s.email}, lead time ${s.lead_days} days, terms ${s.terms}`)].join("\n")) }], structuredContent: { suppliers } };
      }),
  );

  server.registerTool(
    "list_expiring_stock",
    {
      title: "Expiring stock",
      description:
        "List batches (with batch number and expiry date) that have EXPIRED or expire within the next N days, soonest first, with the quantity " +
        "and the money at risk. Use it for 'what is expiring', 'which medicines expire this month', 'what must go back to the distributor', " +
        "'near expiry' or a monthly expiry check. Expired batches are marked so the user can take them off the shelf; this tool never changes " +
        "stock. For low stock use list_stock instead. Read-only.",
      inputSchema: z.object({
        within_days: z.number().int().min(1).max(365).optional().describe("Look this many days ahead. Default 90."),
        include_expired: z.boolean().optional().describe("Also list batches already past their expiry date. Default true."),
        limit: z.number().int().min(1).max(100).optional().describe("How many batches. Default 25."),
      }),
      outputSchema: z.object({ within_days: z.number(), batches: z.array(ExpiringBatchSchema), expired_count: z.number(), value_at_risk: z.number() }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ within_days, include_expired, limit }) =>
      safely("list expiring stock", async () => {
        const days = within_days ?? 90;
        const rows = await forTenant(tenant, async (c) =>
          (await c.query<Omit<ExpiringBatch, "expired">>(EXPIRING_BATCHES_SQL, [identity.orgId, days, include_expired ?? true, limit ?? 25])).rows,
        );
        const batches = rows.map((b) => ({ ...b, expired: b.days_left < 0 }));
        const expired = batches.filter((b) => b.expired).length;
        const atRisk = Math.round(batches.reduce((s, b) => s + b.value_at_risk, 0) * 100) / 100;
        const text = batches.length
          ? [
              `${batches.length} batch(es) expired or expiring within ${days} days, ${expired} already expired, ${atRisk} at cost.`,
              ...batches.map((b) => `- ${b.product}, batch ${b.batch_no}: ${b.quantity} unit(s), ${b.expired ? `EXPIRED ${-b.days_left} day(s) ago` : `expires ${b.expiry_date} (${b.days_left} day(s))`}, ${b.value_at_risk} at cost${b.supplier ? `, supplier ${b.supplier}` : ""}`),
            ].join("\n")
          : `No batch has expired or expires within ${days} days. (Only stock received with a batch number and expiry date is tracked.)`;
        return { content: [{ type: "text" as const, text: markUntrusted(text) }], structuredContent: { within_days: days, batches, expired_count: expired, value_at_risk: atRisk } };
      }),
  );

  server.registerTool(
    "list_purchase_orders",
    {
      title: "Purchase orders",
      description:
        "List purchase orders with supplier, status (open, received, cancelled), line count and total, newest first. " +
        "To show ONE order with its lines use get_purchase_order. Read-only.",
      inputSchema: z.object({
        status: z.enum(["open", "received", "cancelled"]).optional().describe("Only orders with this status."),
        limit: z.number().int().min(1).max(50).optional().describe("How many orders. Default 20."),
      }),
      outputSchema: z.object({ orders: z.array(PoSummarySchema) }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ status, limit }) =>
      safely("list purchase orders", async () => {
        const orders = await forTenant(tenant, async (c) => (await c.query<PoSummary>(LIST_POS_SQL, [identity.orgId, status ?? null, limit ?? 20])).rows);
        return { content: [{ type: "text" as const, text: markUntrusted([`${orders.length} purchase order(s).`, ...orders.map((o) => `- ${o.po_ref} (${o.status}) from ${o.supplier}: ${o.lines} line(s), total ${o.total}, created ${o.created}`)].join("\n")) }], structuredContent: { orders } };
      }),
  );

  server.registerTool(
    "get_inventory_kpis",
    {
      title: "Inventory KPIs",
      description:
        "Headline inventory numbers only: products tracked, items low on stock, units on hand and open purchase orders. " +
        "For a screen with these numbers plus the low items and recent orders use show_inventory_dashboard. Read-only.",
      inputSchema: z.object({}),
      outputSchema: z.object({ products: z.number(), low_items: z.number(), units_on_hand: z.number(), open_pos: z.number() }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () =>
      safely("read inventory numbers", async () => {
        const row = await forTenant(tenant, async (c) =>
          (await c.query<{ products: number; low_items: number; units_on_hand: number; open_pos: number }>(INVENTORY_KPIS_SQL, [identity.orgId])).rows[0]!,
        );
        return {
          content: [{ type: "text" as const, text: `${row.products} products, ${row.low_items} low, ${row.units_on_hand} units on hand, ${row.open_pos} open purchase orders.` }],
          structuredContent: row,
        };
      }),
  );

  registerAppTool(
    server,
    "show_inventory_dashboard",
    {
      title: "Inventory dashboard",
      description:
        "ONE screen that answers 'how is the stockroom doing?': the four inventory KPIs (products, low items, units on hand, open purchase " +
        "orders), the items most below their reorder point and the latest purchase orders. Use it when the user asks for an overview, a " +
        "dashboard, a morning check or 'show me everything'. For just the numbers use get_inventory_kpis; to browse every product use " +
        "list_stock. Where the app cannot show screens the text gives the same figures. Read-only.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        kpis: z.object({ products: z.number(), low_items: z.number(), units_on_hand: z.number(), open_pos: z.number() }),
        low_items: z.array(StockRowSchema),
        recent_orders: z.array(PoSummarySchema),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: WIDGETS.inventoryDashboard.uri } },
    },
    async () =>
      safely("build the inventory dashboard", async () => {
        const out = await forTenant(tenant, async (c) => ({
          kpis: (await c.query<{ products: number; low_items: number; units_on_hand: number; open_pos: number }>(INVENTORY_KPIS_SQL, [identity.orgId])).rows[0]!,
          low_items: (await c.query<StockRow>(LIST_STOCK_SQL, [identity.orgId, true, null, 8])).rows,
          recent_orders: (await c.query<PoSummary>(LIST_POS_SQL, [identity.orgId, null, 5])).rows,
        }));
        const text = [
          `${out.kpis.products} products, ${out.kpis.low_items} low, ${out.kpis.units_on_hand} units on hand, ${out.kpis.open_pos} open purchase orders.`,
          out.low_items.length ? "Most below their reorder point:" : "Nothing is at or below its reorder point.",
          ...out.low_items.map((i) => `- ${i.name}: ${i.on_hand} on hand, reorder at ${i.reorder_point} (${i.supplier})`),
          out.recent_orders.length ? "Latest purchase orders:" : "No purchase orders yet.",
          ...out.recent_orders.map((o) => `- ${o.po_ref} (${o.status}) from ${o.supplier}, total ${o.total}`),
        ].join("\n");
        return { content: [{ type: "text" as const, text: markUntrusted(text) }], structuredContent: out };
      }),
  );

  registerAppTool(
    server,
    "show_reorder_form",
    {
      title: "Reorder form",
      description:
        "Open a REORDER FORM pre-filled with every item at or below its reorder point, grouped by supplier, with the suggested reorder " +
        "quantity and today's cost. The user adjusts the quantities and places one purchase order per supplier from the form (a manager " +
        "must place it). Use it for 'reorder the low items', 'restock', 'prepare an order for the supplier'. It saves nothing itself. " +
        "Where the app cannot show screens, read the suggested lines from the text and call create_purchase_order after the user agrees. Read-only.",
      inputSchema: z.object({ supplier: z.string().trim().min(1).max(120).optional().describe("Only this supplier's items (exact name). Default: all suppliers.") }),
      outputSchema: z.object({
        can_order: z.boolean().describe("True when the caller is a manager and may place the order."),
        filter_supplier: z.string().nullable().describe("The supplier the form was filtered to, or null for all suppliers."),
        low_elsewhere: z.array(z.object({ supplier: z.string(), count: z.number() })).describe("Low items left out by the supplier filter, per supplier."),
        suppliers: z.array(z.object({
          supplier: z.string(),
          items: z.array(z.object({ product: z.string(), on_hand: z.number(), reorder_point: z.number(), suggested_qty: z.number(), unit_cost: z.number() })),
        })),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: WIDGETS.reorderForm.uri } },
    },
    async ({ supplier }) =>
      safely("prepare the reorder form", async () => {
        const rows = await forTenant(tenant, async (c) =>
          (await c.query<{ product: string; supplier: string; on_hand: number; reorder_point: number; reorder_qty: number; unit_cost: number }>(REORDER_CANDIDATES_SQL, [identity.orgId, 100])).rows,
        );
        const groups = new Map<string, { supplier: string; items: { product: string; on_hand: number; reorder_point: number; suggested_qty: number; unit_cost: number }[] }>();
        // Low items from other suppliers that the filter leaves out, so an empty form can say why it is empty.
        const elsewhere = new Map<string, number>();
        for (const r of rows) {
          if (supplier && r.supplier.toLowerCase() !== supplier.toLowerCase()) {
            elsewhere.set(r.supplier, (elsewhere.get(r.supplier) ?? 0) + 1);
            continue;
          }
          const g = groups.get(r.supplier) ?? { supplier: r.supplier, items: [] };
          // Suggest the reorder quantity, or at least enough to get back above the reorder point.
          g.items.push({ product: r.product, on_hand: r.on_hand, reorder_point: r.reorder_point, suggested_qty: Math.max(r.reorder_qty, r.reorder_point - r.on_hand + 1, 1), unit_cost: r.unit_cost });
          groups.set(r.supplier, g);
        }
        const suppliers = [...groups.values()];
        const canOrder = identity.role === "admin";
        const text = suppliers.length
          ? [
              `Suggested reorder, ${suppliers.length} supplier(s)${canOrder ? "" : " (a manager must place the order)"}:`,
              ...suppliers.flatMap((g) => [`${g.supplier}:`, ...g.items.map((i) => `- ${i.product}: ${i.on_hand} on hand, reorder at ${i.reorder_point}, suggest ${i.suggested_qty} at ${i.unit_cost}`)]),
            ].join("\n")
          : supplier
            ? `Nothing from "${supplier}" is at or below its reorder point.` +
              (elsewhere.size ? ` Other suppliers have low items: ${[...elsewhere].map(([s, n]) => `${s} (${n})`).join(", ")}. Open the form without a supplier to see them.` : " No other item is low either.")
            : "Nothing is at or below its reorder point, so there is nothing to reorder.";
        const low_elsewhere = [...elsewhere].map(([s, count]) => ({ supplier: s, count }));
        return { content: [{ type: "text" as const, text: markUntrusted(text) }], structuredContent: { can_order: canOrder, suppliers, filter_supplier: supplier ?? null, low_elsewhere } };
      }),
  );

  registerAppTool(
    server,
    "get_purchase_order",
    {
      title: "Purchase order",
      description:
        "Show ONE purchase order by its reference (for example PO-20261204-AB12CD) with every line, the cost and the status. Where the app can " +
        "show screens it opens a PURCHASE-ORDER CARD with a button to mark it received. Use it for 'show PO-...', 'what did we order from X'. Read-only.",
      inputSchema: z.object({ po_ref: z.string().trim().min(1).max(40).describe("The purchase order reference.") }),
      outputSchema: PoCardSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: WIDGETS.poCard.uri } },
    },
    async ({ po_ref }) => {
      const result = await safely("read the purchase order", () => forTenant(tenant, (c) => loadPo(c, identity.orgId, po_ref)));
      if (result && "isError" in result) return result;
      if (!result) return toolError(`No purchase order has the reference "${po_ref}". Check list_purchase_orders.`);
      return { content: [{ type: "text" as const, text: markUntrusted(poText(result)) }], structuredContent: result };
    },
  );

  type PoArgs = { supplier: string; items: { product: string; quantity: number }[] };
  const managerOnly = (): ReturnType<typeof toolError> | undefined =>
    identity.role !== "admin" ? toolError("Only a manager (company admin) can place purchase orders. Ask a manager, or ask them to change your role.") : undefined;
  // Without a codec (unit wiring only) the order is placed directly; the deployed server always passes one.
  // registerAppTool's callback type only names a normal tool result; the SDK passes the input_required result through unchanged,
  // so the wrapper is cast to that callback type (the same wrapper is used with server.registerTool in steps 16 and 20).
  const confirmPurchaseOrder = (handler: (args: PoArgs) => Promise<unknown>) =>
    (codec
      ? requireConfirmation<PoArgs>({ codec, identity, toolError }, {
          tool: "create_purchase_order",
          precheck: () => managerOnly(),
          summary: ({ supplier, items }) =>
            `This will place a purchase order with ${supplier} for: ${items.map((i) => `${i.quantity} x ${i.product}`).join(", ")}. The supplier will be asked to deliver it and the company to pay for it.`,
          word: () => "order",
        }, (args) => handler(args))
      : async (args: PoArgs) => managerOnly() ?? handler(args)) as unknown as (args: PoArgs & { confirmation_token?: string; confirm_word?: string }, ctx: ServerContext) => Promise<CallToolResult>;

  registerAppTool(
    server,
    "create_purchase_order",
    {
      title: "Create purchase order",
      description:
        "Place a purchase order with ONE supplier for products that supplier provides. Managers only. Costs are copied from the catalog today. " +
        "Use exact supplier and product names (list_suppliers and list_stock show them). Creates a new order each call, so do not retry blindly: " +
        "check list_purchase_orders first. The user must confirm the order (they type 'order'): a client that can show a form asks them; otherwise the " +
        "first call returns confirmation_required and a confirmation_token, and you call again with the same arguments plus the token and confirm_word " +
        "set to what the user typed. The result opens the PURCHASE-ORDER CARD. If the user has not said quantities, open show_reorder_form instead.",
      inputSchema: z.object({
        supplier: z.string().trim().min(1).max(120).describe("The supplier's exact name."),
        items: z.array(z.object({ product: z.string().trim().min(1).max(120), quantity: z.number().int().min(1).max(100000) })).min(1).max(30),
        ...confirmationFields,
      }),
      // Either the placed order, or (first call without a form) the confirmation request.
      outputSchema: PoCardSchema.partial().extend({ confirmation_required: z.boolean().optional(), confirm_word_hint: z.string().optional(), confirmation_token: z.string().optional() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      _meta: { ui: { resourceUri: WIDGETS.poCard.uri } },
    },
    confirmPurchaseOrder(async ({ supplier, items }: PoArgs) => {
      const names = items.map((i) => i.product.toLowerCase());
      if (new Set(names).size !== names.length) return toolError("A product appears on more than one line. Combine the quantities into one line per product.");
      const limited = await limiter?.("create_purchase_order");
      if (limited) return limited;
      try {
        const po = await forTenant(tenant, async (c) => {
          const found = (await c.query<{ supplier_id: string; name: string }>(FIND_SUPPLIER_SQL, [identity.orgId, supplier])).rows;
          if (found.length !== 1) throw new InventoryProblem(`No single supplier is named "${supplier}". Use the exact name from list_suppliers.`);
          const sup = found[0]!;
          const products = (await c.query<{ product_id: string; name: string; price: number }>(SUPPLIER_PRODUCTS_SQL, [identity.orgId, sup.supplier_id, names])).rows;
          const byName = new Map(products.map((p) => [p.name.toLowerCase(), p]));
          const missing = items.filter((i) => !byName.has(i.product.toLowerCase())).map((i) => i.product);
          if (missing.length) throw new InventoryProblem(`${sup.name} does not provide: ${missing.map((m) => `"${m}"`).join(", ")}. Check list_stock for each product's supplier.`);
          const ref = `PO-${new Date().toISOString().slice(0, 10).replaceAll("-", "")}-${crypto.randomUUID().slice(0, 6).toUpperCase()}`;
          const inserted = (await c.query<{ po_id: string; po_ref: string }>(INSERT_PO_SQL, [identity.orgId, ref, sup.supplier_id, identity.userId])).rows[0]!;
          await c.query(INSERT_PO_LINES_SQL, [
            identity.orgId, inserted.po_id, items.map((_, i) => i + 1), items.map((i) => byName.get(i.product.toLowerCase())!.product_id), items.map((i) => i.quantity),
          ]);
          return (await loadPo(c, identity.orgId, inserted.po_ref))!;
        });
        return { content: [{ type: "text" as const, text: `Placed ${poText(po)}` }], structuredContent: po };
      } catch (error) {
        if (error instanceof InventoryProblem) return toolError(`${error.message} Nothing was saved.`);
        return safely("create the purchase order", async () => { throw error; });
      }
    }),
  );

  registerAppTool(
    server,
    "receive_purchase_order",
    {
      title: "Receive purchase order",
      description:
        "Mark an open purchase order as received and add its quantities to stock. Use it when a delivery arrives. Works once per order: " +
        "receiving an already received or cancelled order is refused. If the user reads out batch numbers and expiry dates from the delivery, pass " +
        "them in batches (one per product) so list_expiring_stock can warn before they expire; a batch that is already expired is refused, and " +
        "then nothing is received. The result opens the PURCHASE-ORDER CARD.",
      inputSchema: z.object({
        po_ref: z.string().trim().min(1).max(40).describe("The purchase order reference, for example PO-20261204-AB12CD."),
        batches: z.array(z.object({
          product: z.string().trim().min(1).max(120).describe("The product's exact name, as on the order."),
          batch_no: z.string().trim().min(1).max(40).describe("The batch (lot) number printed on the pack."),
          expiry_date: IsoDate.describe("The expiry date printed on the pack, as YYYY-MM-DD. A month-only date (06/2027) means its last day, 2027-06-30."),
        })).max(30).optional().describe("Optional. Batch number and expiry date for products on this order, one entry per product."),
      }),
      outputSchema: PoCardSchema.extend({ units_added: z.number(), products_updated: z.number(), batches_recorded: z.number() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: WIDGETS.poCard.uri } },
    },
    async ({ po_ref, batches }) => {
      const given = (batches ?? []).map((b) => b.product.toLowerCase());
      if (new Set(given).size !== given.length) return toolError("A product appears in more than one batch entry. Give one batch per product for each delivery.");
      const today = new Date().toISOString().slice(0, 10);
      const expired = (batches ?? []).filter((b) => b.expiry_date <= today);
      if (expired.length) return toolError(`Refused: ${expired.map((b) => `${b.product} batch ${b.batch_no} expires ${b.expiry_date}`).join("; ")}, which is today or earlier. Do not accept expired stock; return it to the distributor. Nothing was received.`);
      const limited = await limiter?.("receive_purchase_order");
      if (limited) return limited;
      try {
        const out = await forTenant(tenant, async (c) => {
          const po = (await c.query<{ po_id: string; po_ref: string; status: string }>(LOCK_OPEN_PO_SQL, [identity.orgId, po_ref])).rows[0];
          if (!po) throw new InventoryProblem(`No purchase order has the reference "${po_ref}". Check list_purchase_orders.`);
          if (po.status !== "open") throw new InventoryProblem(`${po.po_ref} is already ${po.status}, so its stock was not added again.`);
          const lines = (await c.query<{ product_id: string; quantity: number }>(PO_LINES_SQL, [identity.orgId, po.po_id])).rows;
          for (const l of lines) await c.query(ADD_STOCK_SQL, [identity.orgId, l.product_id, l.quantity]);
          if (batches?.length) {
            const onOrder = new Map((await c.query<{ key: string; product_id: string; quantity: number }>(PO_PRODUCTS_BY_NAME_SQL, [identity.orgId, po.po_id])).rows.map((r) => [r.key, r]));
            const notOnOrder = batches.filter((b) => !onOrder.has(b.product.toLowerCase())).map((b) => `"${b.product}"`);
            if (notOnOrder.length) throw new InventoryProblem(`${po.po_ref} does not include ${notOnOrder.join(", ")}. Use the product names on the order (get_purchase_order shows them).`);
            for (const b of batches) {
              const line = onOrder.get(b.product.toLowerCase())!;
              const saved = await c.query(INSERT_BATCH_SQL, [identity.orgId, line.product_id, b.batch_no, b.expiry_date, line.quantity, po.po_id]);
              if (!saved.rowCount) throw new InventoryProblem(`Batch ${b.batch_no} of ${b.product} is already recorded with a different expiry date. Check the pack and try again.`);
            }
          }
          await c.query(MARK_PO_RECEIVED_SQL, [identity.orgId, po.po_id]);
          const card = (await loadPo(c, identity.orgId, po.po_ref))!;
          return { ...card, units_added: lines.reduce((s, l) => s + l.quantity, 0), products_updated: lines.length, batches_recorded: batches?.length ?? 0 };
        });
        return { content: [{ type: "text" as const, text: `Received ${out.po_ref}: ${out.units_added} unit(s) added across ${out.products_updated} product(s)${out.batches_recorded ? `, ${out.batches_recorded} batch(es) with expiry dates recorded` : ""}.\n${poText(out)}` }], structuredContent: out };
      } catch (error) {
        if (error instanceof InventoryProblem) return toolError(`${error.message} Nothing was changed.`);
        return safely("receive the purchase order", async () => { throw error; });
      }
    },
  );
}
