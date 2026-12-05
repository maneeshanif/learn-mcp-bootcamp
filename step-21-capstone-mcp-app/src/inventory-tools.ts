import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant, type TenantDatabase } from "./db";
import type { Tenant } from "./tenant";
import {
  ADD_STOCK_SQL, FIND_SUPPLIER_SQL, INSERT_PO_LINES_SQL, INSERT_PO_SQL, INVENTORY_KPIS_SQL, LIST_POS_SQL, LIST_STOCK_SQL,
  LIST_SUPPLIERS_SQL, LOCK_OPEN_PO_SQL, MARK_PO_RECEIVED_SQL, PO_LINES_SQL, SUPPLIER_PRODUCTS_SQL,
} from "./inventory-queries";

type ToolErrorResult = { isError: true; content: { type: "text"; text: string }[] };
type Helpers = {
  toolError: (text: string) => ToolErrorResult;
  safely: <T>(action: string, work: () => Promise<T>) => Promise<T | ToolErrorResult>;
};

/** A problem the caller can fix. Throwing it rolls the transaction back, so nothing is saved. */
class InventoryProblem extends Error {}
const escapeLike = (text: string) => text.replace(/[\\%_]/g, (ch) => "\\" + ch);

/**
 * Stockroom Inventory's core tools (step 21). None takes a company or a user: both come from the verified token.
 * Roles: a member is "staff" (reads, and receives stock), an admin is a "manager" (also places purchase orders).
 *  - list_stock, list_suppliers, list_purchase_orders, get_inventory_kpis: read-only.
 *  - create_purchase_order: manager only. Writes one order with today's catalog costs, in one transaction.
 *  - receive_purchase_order: staff or manager. Adds the ordered quantities to stock, once (the order is locked first).
 */
export function registerInventoryTools(server: McpServer, tenant: TenantDatabase, identity: Tenant, { toolError, safely }: Helpers): void {
  server.registerTool(
    "list_stock",
    {
      title: "Stock levels",
      description:
        "List products with units on hand, reorder point and supplier, lowest stock first. Use it for 'what is running low', 'how much X do we have' " +
        "or a weekly stock check. Set low_only to see only items at or below their reorder point. Read-only.",
      inputSchema: z.object({
        low_only: z.boolean().optional().describe("Only items at or below their reorder point. Default false."),
        name: z.string().trim().min(1).max(80).optional().describe("Part of a product name to filter by."),
        limit: z.number().int().min(1).max(100).optional().describe("How many rows, 1 to 100. Default 25."),
      }),
      outputSchema: z.object({
        items: z.array(z.object({ product_id: z.string(), name: z.string(), supplier: z.string(), on_hand: z.number(), reorder_point: z.number(), reorder_qty: z.number(), low: z.boolean() })),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ low_only, name, limit }) =>
      safely("list stock", async () => {
        const items = await forTenant(tenant, async (c) =>
          (await c.query<{ product_id: string; name: string; supplier: string; on_hand: number; reorder_point: number; reorder_qty: number; low: boolean }>(
            LIST_STOCK_SQL, [identity.orgId, low_only ?? false, name ? escapeLike(name) : null, limit ?? 25])).rows,
        );
        const low = items.filter((i) => i.low).length;
        return {
          content: [{ type: "text" as const, text: [`${items.length} item(s), ${low} at or below the reorder point.`, ...items.map((i) => `- ${i.name} (product ${i.product_id}): ${i.on_hand} on hand, reorder at ${i.reorder_point}, reorder qty ${i.reorder_qty}, supplier ${i.supplier}${i.low ? " [LOW]" : ""}`)].join("\n") }],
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
        return { content: [{ type: "text" as const, text: [`${suppliers.length} supplier(s).`, ...suppliers.map((s) => `- ${s.name} (supplier ${s.supplier_id}): ${s.email}, lead time ${s.lead_days} days, terms ${s.terms}`)].join("\n") }], structuredContent: { suppliers } };
      }),
  );

  server.registerTool(
    "list_purchase_orders",
    {
      title: "Purchase orders",
      description: "List purchase orders with supplier, status (open, received, cancelled), line count and total, newest first. Read-only.",
      inputSchema: z.object({
        status: z.enum(["open", "received", "cancelled"]).optional().describe("Only orders with this status."),
        limit: z.number().int().min(1).max(50).optional().describe("How many orders. Default 20."),
      }),
      outputSchema: z.object({ orders: z.array(z.object({ po_id: z.string(), po_ref: z.string(), supplier: z.string(), status: z.string(), created: z.string(), lines: z.number(), total: z.number() })) }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ status, limit }) =>
      safely("list purchase orders", async () => {
        const orders = await forTenant(tenant, async (c) =>
          (await c.query<{ po_id: string; po_ref: string; supplier: string; status: string; created: string; lines: number; total: number }>(
            LIST_POS_SQL, [identity.orgId, status ?? null, limit ?? 20])).rows,
        );
        return { content: [{ type: "text" as const, text: [`${orders.length} purchase order(s).`, ...orders.map((o) => `- ${o.po_ref} (${o.status}) from ${o.supplier}: ${o.lines} line(s), total ${o.total}, created ${o.created}`)].join("\n") }], structuredContent: { orders } };
      }),
  );

  server.registerTool(
    "get_inventory_kpis",
    {
      title: "Inventory KPIs",
      description: "Headline inventory numbers: products tracked, items low on stock, units on hand and open purchase orders. Read-only.",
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

  server.registerTool(
    "create_purchase_order",
    {
      title: "Create purchase order",
      description:
        "Place a purchase order with ONE supplier for products that supplier provides. Managers only. Costs are copied from the catalog today. " +
        "Use exact supplier and product names (list_suppliers and list_stock show them). Creates a new order each call, so do not retry blindly: " +
        "check list_purchase_orders first.",
      inputSchema: z.object({
        supplier: z.string().trim().min(1).max(120).describe("The supplier's exact name."),
        items: z.array(z.object({ product: z.string().trim().min(1).max(120), quantity: z.number().int().min(1).max(100000) })).min(1).max(30),
      }),
      outputSchema: z.object({ po_id: z.string(), po_ref: z.string(), supplier: z.string(), total: z.number(), lines: z.number() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ supplier, items }) => {
      if (identity.role !== "admin") return toolError("Only a manager (company admin) can place purchase orders. Ask a manager, or ask them to change your role.");
      const names = items.map((i) => i.product.toLowerCase());
      if (new Set(names).size !== names.length) return toolError("A product appears on more than one line. Combine the quantities into one line per product.");
      try {
        const out = await forTenant(tenant, async (c) => {
          const found = (await c.query<{ supplier_id: string; name: string }>(FIND_SUPPLIER_SQL, [identity.orgId, supplier])).rows;
          if (found.length !== 1) throw new InventoryProblem(`No single supplier is named "${supplier}". Use the exact name from list_suppliers.`);
          const sup = found[0]!;
          const products = (await c.query<{ product_id: string; name: string; price: number }>(SUPPLIER_PRODUCTS_SQL, [identity.orgId, sup.supplier_id, names])).rows;
          const byName = new Map(products.map((p) => [p.name.toLowerCase(), p]));
          const missing = items.filter((i) => !byName.has(i.product.toLowerCase())).map((i) => i.product);
          if (missing.length) throw new InventoryProblem(`${sup.name} does not provide: ${missing.map((m) => `"${m}"`).join(", ")}. Check list_stock for each product's supplier.`);
          const ref = `PO-${new Date().toISOString().slice(0, 10).replaceAll("-", "")}-${crypto.randomUUID().slice(0, 6).toUpperCase()}`;
          const po = (await c.query<{ po_id: string; po_ref: string }>(INSERT_PO_SQL, [identity.orgId, ref, sup.supplier_id, identity.userId])).rows[0]!;
          await c.query(INSERT_PO_LINES_SQL, [
            identity.orgId, po.po_id, items.map((_, i) => i + 1), items.map((i) => byName.get(i.product.toLowerCase())!.product_id), items.map((i) => i.quantity),
          ]);
          const total = Math.round(items.reduce((s, i) => s + i.quantity * byName.get(i.product.toLowerCase())!.price, 0) * 100) / 100;
          return { po_id: po.po_id, po_ref: po.po_ref, supplier: sup.name, total, lines: items.length };
        });
        return { content: [{ type: "text" as const, text: `Placed ${out.po_ref} with ${out.supplier}: ${out.lines} line(s), total ${out.total}.` }], structuredContent: out };
      } catch (error) {
        if (error instanceof InventoryProblem) return toolError(`${error.message} Nothing was saved.`);
        return safely("create the purchase order", async () => { throw error; });
      }
    },
  );

  server.registerTool(
    "receive_purchase_order",
    {
      title: "Receive purchase order",
      description:
        "Mark an open purchase order as received and add its quantities to stock. Use it when a delivery arrives. Works once per order: " +
        "receiving an already received or cancelled order is refused.",
      inputSchema: z.object({ po_ref: z.string().trim().min(1).max(40).describe("The purchase order reference, for example PO-20261204-AB12CD.") }),
      outputSchema: z.object({ po_ref: z.string(), units_added: z.number(), products_updated: z.number() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ po_ref }) => {
      try {
        const out = await forTenant(tenant, async (c) => {
          const po = (await c.query<{ po_id: string; po_ref: string; status: string }>(LOCK_OPEN_PO_SQL, [identity.orgId, po_ref])).rows[0];
          if (!po) throw new InventoryProblem(`No purchase order has the reference "${po_ref}". Check list_purchase_orders.`);
          if (po.status !== "open") throw new InventoryProblem(`${po.po_ref} is already ${po.status}, so its stock was not added again.`);
          const lines = (await c.query<{ product_id: string; quantity: number }>(PO_LINES_SQL, [identity.orgId, po.po_id])).rows;
          for (const l of lines) await c.query(ADD_STOCK_SQL, [identity.orgId, l.product_id, l.quantity]);
          await c.query(MARK_PO_RECEIVED_SQL, [identity.orgId, po.po_id]);
          return { po_ref: po.po_ref, units_added: lines.reduce((s, l) => s + l.quantity, 0), products_updated: lines.length };
        });
        return { content: [{ type: "text" as const, text: `Received ${out.po_ref}: ${out.units_added} unit(s) added across ${out.products_updated} product(s).` }], structuredContent: out };
      } catch (error) {
        if (error instanceof InventoryProblem) return toolError(`${error.message} Nothing was changed.`);
        return safely("receive the purchase order", async () => { throw error; });
      }
    },
  );
}
