import { describe, expect, it } from "vitest";
import { emptyPartial, finishReport, mergePartials, summarizePage } from "../src/report-math";
import { parseReportParams } from "../src/reports";

const line = (order_id: string, month: string, customer: string, product: string, quantity: number, unit_price: number) => ({ order_id, month, customer, product, quantity, unit_price });

describe("report math (pure)", () => {
  const page1 = [line("1", "2026-01", "Acme", "Tea", 2, 10), line("1", "2026-01", "Acme", "Rice", 1, 30), line("2", "2026-02", "Bolt", "Tea", 3, 10)];
  const page2 = [line("3", "2026-02", "Acme", "Tea", 1, 10)];

  it("summarizes a page by order, not by line", () => {
    const p = summarizePage(page1);
    expect(p.orders).toBe(2);
    expect(p.units).toBe(6);
    expect(p.revenue).toBe(80);
    expect(p.byCustomer["Acme"]).toEqual({ orders: 1, units: 3, revenue: 50 });
  });

  it("merging pages equals summarizing everything at once", () => {
    const merged = mergePartials(summarizePage(page1), summarizePage(page2));
    const whole = summarizePage([...page1, ...page2]);
    expect(merged).toEqual(whole);
  });

  it("merging with an empty partial changes nothing", () => {
    const p = summarizePage(page1);
    expect(mergePartials(p, emptyPartial())).toEqual(p);
  });

  it("finishes a small report: sorted months, top products by revenue", () => {
    const r = finishReport(mergePartials(summarizePage(page1), summarizePage(page2)), { from: "2026-01-01", to: "2026-12-31" });
    expect(r.by_month.map((m) => m.month)).toEqual(["2026-01", "2026-02"]);
    expect(r.top_products[0]!.name).toBe("Tea");
    expect(r.total.orders).toBe(3);
  });
});

describe("workflow params", () => {
  const envelope = { orgId: "org_1", userId: "user_1", requestId: "req-1" };
  it("accepts a well-formed start", () => {
    expect(parseReportParams({ envelope, reportId: "rpt-" + "a".repeat(24), from: "2026-01-01", to: "2026-12-31" }).reportId).toMatch(/^rpt-/);
  });
  it("refuses a missing envelope or a bad id", () => {
    expect(() => parseReportParams({ reportId: "rpt-" + "a".repeat(24), from: "2026-01-01", to: "2026-12-31" })).toThrow();
    expect(() => parseReportParams({ envelope, reportId: "x", from: "2026-01-01", to: "2026-12-31" })).toThrow();
  });
});
