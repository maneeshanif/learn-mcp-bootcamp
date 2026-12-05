import { beforeAll, describe, expect, it } from "vitest";
import { buildKpis, changePct, customBounds, monthStartBack, periodBounds } from "../src/dashboard";
import { call, callTool, ensureSchema, ownerAs, persona, seedCompany } from "./helpers";

// The dashboard tools (step 19). The first group is pure date and percent arithmetic (no database); the second
// runs the tools against the real Neon test branch, like every other tool test.

describe("periodBounds", () => {
  it("this month runs from the 1st to today and compares with the whole of last month", () => {
    const b = periodBounds("this_month", "2026-12-04");
    expect(b.current).toEqual({ from: "2026-12-01", to: "2026-12-04" });
    expect(b.previous).toEqual({ from: "2026-11-01", to: "2026-11-30" });
  });
  it("last month crosses a year boundary", () => {
    const b = periodBounds("last_month", "2026-01-15");
    expect(b.current).toEqual({ from: "2025-12-01", to: "2025-12-31" });
    expect(b.previous).toEqual({ from: "2025-11-01", to: "2025-11-30" });
  });
  it("last 30 days is 30 days inclusive, and the previous 30 days sit right before it", () => {
    const b = periodBounds("last_30_days", "2026-12-30");
    expect(b.current).toEqual({ from: "2026-12-01", to: "2026-12-30" });
    expect(b.previous).toEqual({ from: "2026-11-01", to: "2026-11-30" });
  });
  it("this year compares with the same stretch of last year", () => {
    const b = periodBounds("this_year", "2026-03-10");
    expect(b.current).toEqual({ from: "2026-01-01", to: "2026-03-10" });
    expect(b.previous).toEqual({ from: "2025-01-01", to: "2025-03-10" });
  });
  it("all time has no previous period", () => {
    expect(periodBounds("all_time", "2026-12-04")).toMatchObject({ current: { from: null, to: null }, previous: null });
  });
  it("a custom range is compared with the same number of days before it", () => {
    expect(customBounds("2026-05-11", "2026-05-20").previous).toEqual({ from: "2026-05-01", to: "2026-05-10" });
  });
  it("the trend starts five months back", () => {
    expect(monthStartBack("2026-02-20", 5)).toBe("2025-09-01");
  });
});

describe("changePct and buildKpis", () => {
  it("rounds to one decimal and never divides by zero", () => {
    expect(changePct(150, 100)).toBe(50);
    expect(changePct(2, 3)).toBe(-33.3);
    expect(changePct(5, 0)).toBeNull();
    expect(changePct(5, null)).toBeNull();
  });
  it("builds four KPIs, with the average order worked out from the totals", () => {
    const kpis = buildKpis({ orders: 4, units: 10, revenue: 400 }, { orders: 2, units: 5, revenue: 100 });
    expect(kpis.map((k) => k.id)).toEqual(["revenue", "orders", "units", "avg_order"]);
    expect(kpis[0]).toMatchObject({ value: 400, previous: 100, change_pct: 300 });
    expect(kpis[3]).toMatchObject({ value: 100, previous: 50, change_pct: 100 });
  });
  it("has no change figures without a previous period, and an average of 0 without orders", () => {
    const kpis = buildKpis({ orders: 0, units: 0, revenue: 0 }, null);
    expect(kpis.every((k) => k.change_pct === null)).toBe(true);
    expect(kpis[3]!.value).toBe(0);
  });
});

describe("dashboard tools (real Neon test branch)", () => {
  let alice: Awaited<ReturnType<typeof persona>>;
  let bob: Awaited<ReturnType<typeof persona>>;
  beforeAll(async () => {
    await ensureSchema();
    alice = await persona("alice");
    bob = await persona("bob");
    await seedCompany(alice.orgId);
    await seedCompany(bob.orgId);
  });

  it("get_sales_kpis returns four KPIs and points at the KPI cards screen", async () => {
    const result = await callTool(alice.token, "get_sales_kpis", { period: "all_time" });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent!.kpis).toHaveLength(4);
    const list = await call(alice.token, "tools/list");
    const tool = list.result.tools.find((t: { name: string }) => t.name === "get_sales_kpis");
    expect(tool._meta.ui.resourceUri).toBe("ui://stockroom/kpi-cards-v1.html");
    expect(tool.annotations.readOnlyHint).toBe(true);
  });

  it("show_sales_dashboard returns KPIs, a trend of at most six months, five ranked rows and five orders", async () => {
    const result = await callTool(alice.token, "show_sales_dashboard", { period: "all_time", focus: "products" });
    expect(result.isError).toBeFalsy();
    const d = result.structuredContent!;
    expect(d.kpis).toHaveLength(4);
    expect(d.trend.length).toBeLessThanOrEqual(6);
    expect(d.ranking.length).toBeLessThanOrEqual(5);
    expect(d.recent_orders.length).toBeLessThanOrEqual(5);
    expect(d.focus).toBe("products");
  });

  it("refuses half a custom range with a message that says how to fix it", async () => {
    const result = await callTool(alice.token, "get_sales_kpis", { date_from: "2026-01-01" });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("BOTH date_from and date_to");
  });

  it("counts only the caller's company: a sale in Bob's company never shows in Alice's numbers", async () => {
    const before = (await callTool(alice.token, "get_sales_kpis", { period: "all_time" })).structuredContent!.kpis[0].value;
    await ownerAs(bob.orgId, async (db) => {
      const customer = await db.query<{ customer_id: string }>("SELECT customer_id FROM customers WHERE org_id = $1 LIMIT 1", [bob.orgId]);
      const product = await db.query<{ product_id: string }>("SELECT product_id FROM products WHERE org_id = $1 LIMIT 1", [bob.orgId]);
      const order = await db.query<{ order_id: string }>(
        "INSERT INTO orders (org_id, order_ref, customer_id, order_date) VALUES ($1, $2, $3, current_date) ON CONFLICT (org_id, order_ref) DO NOTHING RETURNING order_id",
        [bob.orgId, `DASH-BOB-${Date.now()}`, customer.rows[0]!.customer_id],
      );
      if (order.rows[0]) await db.query("INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price) VALUES ($1, $2, 1, $3, 1000, 1000)", [bob.orgId, order.rows[0].order_id, product.rows[0]!.product_id]);
    });
    const after = (await callTool(alice.token, "get_sales_kpis", { period: "all_time" })).structuredContent!.kpis[0].value;
    expect(after).toBe(before);
  });
});
