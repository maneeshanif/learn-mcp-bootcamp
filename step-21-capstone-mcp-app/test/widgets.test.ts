import { beforeAll, describe, expect, it } from "vitest";
import { acmeAs, addMember, call, callTool, ensureSchema, makeEnterprise, ownerAs, persona, rpc, seedCompany, textOf, tokenFor } from "./helpers";

// The screens (step 9): the ui:// resources, which tool shows which screen, and the tools the screens call back.
// Company "standard" is on the SHARED database; company "acme" has its OWN database (step 7).

let standard: Awaited<ReturnType<typeof persona>>;
let other: Awaited<ReturnType<typeof persona>>; // another shared-tier company
let acme: Awaited<ReturnType<typeof persona>>;
let monaToken: string; // a plain member of the shared-tier company

type Tool = { name: string; _meta?: { ui?: { resourceUri?: string; visibility?: string[] } } };
type Options = { customers: { name: string; email: string }[]; products: { name: string; price: number }[] };

beforeAll(async () => {
  await ensureSchema();
  standard = await persona("widget-sara");
  other = await persona("widget-omar");
  acme = await persona("widget-tariq");
  const mona = await persona("widget-mona");
  await seedCompany(standard.orgId);
  await seedCompany(other.orgId);
  await makeEnterprise(acme.orgId);
  await addMember(standard.orgId, mona.userId, "member");
  monaToken = await tokenFor(mona.userId, standard.orgId);
  // One customer that exists in exactly one company each, so a leak of the pick list can be seen.
  await ownerAs(other.orgId, (db) =>
    db.query("INSERT INTO customers (org_id, name, email, city) SELECT $1, 'Omar Only Traders', 'o@omar.example', 'Lahore' WHERE NOT EXISTS (SELECT 1 FROM customers WHERE org_id = $1 AND email = 'o@omar.example')", [other.orgId]),
  );
  await acmeAs(acme.orgId, async (db) => {
    await db.query("INSERT INTO customers (org_id, name, email, city) SELECT $1, 'Acme Only Traders', 'a@acme.example', 'Karachi' WHERE NOT EXISTS (SELECT 1 FROM customers WHERE org_id = $1 AND email = 'a@acme.example')", [acme.orgId]);
    await db.query("INSERT INTO products (org_id, category_id, name, price) SELECT $1, (SELECT category_id FROM categories WHERE org_id = $1 LIMIT 1), 'Acme Only Widget', 7 WHERE NOT EXISTS (SELECT 1 FROM products WHERE org_id = $1 AND name = 'Acme Only Widget')", [acme.orgId]);
  });
}, 120_000);

const toolsOf = async (token: string) => (await call(token, "tools/list")).result.tools as Tool[];
const optionsOf = async (token: string) => (await callTool(token, "list_order_form_options", {})).structuredContent as Options;

describe("the screens as ui:// resources", () => {
  it("lists the screens with the MCP Apps mime type", async () => {
    const resources = (await call(standard.token, "resources/list")).result.resources as { uri: string; mimeType?: string }[];
    const screens = resources.filter((r) => r.uri.startsWith("ui://"));
    expect(screens.map((r) => r.uri).sort()).toEqual(["ui://stockroom/inventory-dashboard-v1.html", "ui://stockroom/kpi-cards-v1.html", "ui://stockroom/order-form-v2.html", "ui://stockroom/orders-table-v2.html", "ui://stockroom/plan-usage-v1.html", "ui://stockroom/po-card-v1.html", "ui://stockroom/reorder-form-v1.html", "ui://stockroom/sales-chart-v2.html", "ui://stockroom/sales-dashboard-v1.html", "ui://stockroom/stock-table-v1.html", "ui://stockroom/task-status-v1.html"]);
    for (const screen of screens) expect(screen.mimeType).toBe("text/html;profile=mcp-app");
  });

  it("serves self-contained pages: the React app is inlined, nothing is loaded from outside, and they stay small", async () => {
    for (const uri of ["ui://stockroom/orders-table-v2.html", "ui://stockroom/sales-chart-v2.html", "ui://stockroom/order-form-v2.html", "ui://stockroom/kpi-cards-v1.html", "ui://stockroom/sales-dashboard-v1.html", "ui://stockroom/task-status-v1.html", "ui://stockroom/plan-usage-v1.html", "ui://stockroom/stock-table-v1.html", "ui://stockroom/reorder-form-v1.html", "ui://stockroom/po-card-v1.html", "ui://stockroom/inventory-dashboard-v1.html"]) {
      const read = (await call(standard.token, "resources/read", { uri })).result.contents[0] as { mimeType: string; text: string };
      expect(read.mimeType).toBe("text/html;profile=mcp-app");
      expect(read.text).toContain('<div id="root">');
      // No script or stylesheet may come from another address (the sandbox would block it and the page would be blank).
      expect(read.text).not.toMatch(/<script[^>]+\ssrc=/i);
      expect(read.text).not.toMatch(/<link[^>]+rel=["']stylesheet/i);
      expect(read.text).not.toMatch(/window\.openai/);
      expect(read.text.length).toBeLessThan(1_000_000);
    }
  });

  it("puts no company data in a page: the bytes are the same for every company", async () => {
    const uri = "ui://stockroom/orders-table-v2.html";
    const a = (await call(standard.token, "resources/read", { uri })).result.contents[0].text as string;
    const b = (await call(acme.token, "resources/read", { uri })).result.contents[0].text as string;
    expect(a).toBe(b);
    expect(a).not.toContain(standard.orgId);
  });

  it("refuses a screen to someone who is not signed in", async () => {
    const response = await rpc({ jsonrpc: "2.0", id: 1, method: "resources/read", params: { uri: "ui://stockroom/orders-table-v2.html" } });
    expect(response.status).toBe(401);
  });
});

describe("which tool shows which screen", () => {
  it("links list_orders, get_sales_summary and show_order_form to their screens", async () => {
    const byName = new Map((await toolsOf(standard.token)).map((t) => [t.name, t]));
    expect(byName.get("list_orders")!._meta!.ui!.resourceUri).toBe("ui://stockroom/orders-table-v2.html");
    expect(byName.get("get_sales_summary")!._meta!.ui!.resourceUri).toBe("ui://stockroom/sales-chart-v2.html");
    expect(byName.get("show_order_form")!._meta!.ui!.resourceUri).toBe("ui://stockroom/order-form-v2.html");
  });

  it("links the step 21 inventory tools to their four screens, and leaves the plain list tools without one", async () => {
    const byName = new Map((await toolsOf(standard.token)).map((t) => [t.name, t]));
    expect(byName.get("list_stock")!._meta!.ui!.resourceUri).toBe("ui://stockroom/stock-table-v1.html");
    expect(byName.get("show_inventory_dashboard")!._meta!.ui!.resourceUri).toBe("ui://stockroom/inventory-dashboard-v1.html");
    expect(byName.get("show_reorder_form")!._meta!.ui!.resourceUri).toBe("ui://stockroom/reorder-form-v1.html");
    for (const name of ["get_purchase_order", "create_purchase_order", "receive_purchase_order"]) {
      expect(byName.get(name)!._meta!.ui!.resourceUri).toBe("ui://stockroom/po-card-v1.html");
    }
    expect(byName.get("get_inventory_kpis")!._meta?.ui).toBeUndefined();
    expect(byName.get("list_suppliers")!._meta?.ui).toBeUndefined();
  });

  it("hides the form's helper tool from the model (app-only) and keeps create_order visible so the form can call it", async () => {
    const byName = new Map((await toolsOf(standard.token)).map((t) => [t.name, t]));
    expect(byName.get("list_order_form_options")!._meta!.ui!.visibility).toEqual(["app"]);
    expect(byName.get("create_order")!._meta?.ui?.visibility).toBeUndefined();
  });

  it("keeps every tool's text result, so a client without screens still gets the answer", async () => {
    const orders = await callTool(standard.token, "list_orders", { limit: 3 });
    expect(textOf(orders)).toMatch(/3 order\(s\)/);
    expect(orders.structuredContent!.orders).toHaveLength(3);
    const sales = await callTool(standard.token, "get_sales_summary", { group_by: "month" });
    expect(textOf(sales)).toMatch(/^Sales by month/);
    const form = await callTool(standard.token, "show_order_form", { customer: "Someone", items: [{ product: "Sugar 1kg", quantity: 2 }] });
    expect(form.isError).toBeFalsy();
    expect(textOf(form)).toMatch(/Nothing has been saved/);
    expect(form.structuredContent!.prefill).toEqual({ customer: "Someone", items: [{ product: "Sugar 1kg", quantity: 2 }] });
  });

  it("show_order_form saves nothing", async () => {
    const before = (await callTool(standard.token, "list_orders", { limit: 50 })).structuredContent!.orders.length;
    await callTool(standard.token, "show_order_form", {});
    const after = (await callTool(standard.token, "list_orders", { limit: 50 })).structuredContent!.orders.length;
    expect(after).toBe(before);
  });

  it("refuses a bad pre-fill before anything runs", async () => {
    const result = await call(standard.token, "tools/call", { name: "show_order_form", arguments: { items: [{ product: "x", quantity: 0 }] } });
    expect(JSON.stringify(result)).toMatch(/quantity|too_small|Too small|invalid/i);
  });
});

describe("list_order_form_options (the tool the form calls)", () => {
  it("returns this company's customers and products with catalog prices", async () => {
    const options = await optionsOf(standard.token);
    expect(options.customers.length).toBeGreaterThan(3);
    expect(options.products.length).toBeGreaterThan(3);
    for (const p of options.products) expect(p.price).toBeGreaterThan(0);
    const names = options.customers.map((c) => c.name);
    expect(names).toEqual([...names].sort((x, y) => x.localeCompare(y)));
  });

  it("never shows another company's customers: shared tier next to shared tier", async () => {
    const mine = (await optionsOf(standard.token)).customers.map((c) => c.name);
    const theirs = (await optionsOf(other.token)).customers.map((c) => c.name);
    expect(theirs).toContain("Omar Only Traders");
    expect(mine).not.toContain("Omar Only Traders");
  });

  it("never shows another company's customers or products: shared tier and the dedicated (Acme) database", async () => {
    const acmeOptions = await optionsOf(acme.token);
    expect(acmeOptions.customers.map((c) => c.name)).toContain("Acme Only Traders");
    expect(acmeOptions.products.map((p) => p.name)).toContain("Acme Only Widget");
    expect(acmeOptions.customers.map((c) => c.name)).not.toContain("Omar Only Traders");
    const shared = await optionsOf(standard.token);
    expect(shared.customers.map((c) => c.name)).not.toContain("Acme Only Traders");
    expect(shared.products.map((p) => p.name)).not.toContain("Acme Only Widget");
  });

  it("works for a plain member too (it is read-only)", async () => {
    const options = await optionsOf(monaToken);
    expect(options.customers.length).toBeGreaterThan(0);
  });

  it("refuses a caller with no token", async () => {
    const response = await rpc({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_order_form_options", arguments: {} } });
    expect(response.status).toBe(401);
  });
});

describe("the order form's submit (create_order called from the screen)", () => {
  it("records the order the way the form sends it, and the same reference cannot be saved twice", async () => {
    const options = await optionsOf(standard.token);
    const customer = options.customers[0]!.name;
    const product = options.products[0]!;
    const args = { customer, items: [{ product: product.name, quantity: 2 }], order_ref: "FORM-TEST0001" };
    const first = await callTool(standard.token, "create_order", args);
    expect(first.isError).toBeFalsy();
    expect(first.structuredContent!.order.total).toBeCloseTo(product.price * 2, 2);
    const second = await callTool(standard.token, "create_order", args);
    expect(second.isError).toBe(true);
    expect(textOf(second)).toMatch(/already exists/);
    const found = (await callTool(standard.token, "list_orders", { customer })).structuredContent!.orders as { order_ref: string }[];
    expect(found.filter((o) => o.order_ref === "FORM-TEST0001")).toHaveLength(1);
  });

  it("cannot be pointed at another company's customer: the answer is the same as for a customer that does not exist", async () => {
    const result = await callTool(standard.token, "create_order", { customer: "Omar Only Traders", items: [{ product: "Sugar 1kg", quantity: 1 }], order_ref: "FORM-TEST0002" });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatch(/No customer matches/);
    const orders = (await callTool(other.token, "list_orders", {})).structuredContent!.orders as { order_ref: string }[];
    expect(orders.some((o) => o.order_ref === "FORM-TEST0002")).toBe(false);
  });

  it("a table's Load more call returns the next page of the SAME company only", async () => {
    const first = await callTool(standard.token, "list_orders", { limit: 5 });
    const second = await callTool(standard.token, "list_orders", { limit: 5, cursor: first.structuredContent!.next_cursor });
    const ids = new Set((first.structuredContent!.orders as { order_id: string }[]).map((o) => o.order_id));
    for (const o of second.structuredContent!.orders as { order_id: string }[]) expect(ids.has(o.order_id)).toBe(false);
    // Every order on the second page belongs to a customer of THIS company (the list is filtered by company, page after page).
    const customers = new Set((await optionsOf(standard.token)).customers.map((c) => c.name));
    for (const o of second.structuredContent!.orders as { customer: string }[]) expect(customers.has(o.customer)).toBe(true);
  });
});
