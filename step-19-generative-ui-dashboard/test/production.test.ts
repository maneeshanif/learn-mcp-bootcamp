import { beforeAll, describe, expect, it } from "vitest";
import { call, callTool, ensureSchema, ownerAs, persona, seedCompany, textOf } from "./helpers";

// list_orders, get_sales_summary and create_order, against the real Neon test branch.

let alice: Awaited<ReturnType<typeof persona>>;
let bob: Awaited<ReturnType<typeof persona>>;

type Order = { order_id: string; order_ref: string; order_date: string; customer: string; items: number; total: number };

/** Walks every page of list_orders and returns all the orders, to prove the cursor loses and repeats nothing. */
async function allOrders(token: string, args: Record<string, unknown> = {}, limit = 50): Promise<{ orders: Order[]; pages: number }> {
  const orders: Order[] = [];
  let cursor: string | undefined;
  let pages = 0;
  do {
    const result = await callTool(token, "list_orders", { ...args, limit, ...(cursor ? { cursor } : {}) });
    expect(result.isError).toBeFalsy();
    orders.push(...(result.structuredContent!.orders as Order[]));
    cursor = result.structuredContent!.next_cursor ?? undefined;
    pages += 1;
  } while (cursor);
  return { orders, pages };
}

beforeAll(async () => {
  await ensureSchema();
  alice = await persona("alice");
  bob = await persona("bob");
  await seedCompany(alice.orgId);
  await seedCompany(bob.orgId);
  await ownerAs(bob.orgId, (db) =>
    db.query(
      "INSERT INTO customers (org_id, name, email, city) SELECT $1, 'Bob Only Traders', 'b@bob.example', 'Lahore' WHERE NOT EXISTS (SELECT 1 FROM customers WHERE org_id = $1 AND email = 'b@bob.example')",
      [bob.orgId],
    ),
  );
});

describe("list_orders", () => {
  it("returns a small first page, newest first, with a cursor", async () => {
    const result = await callTool(alice.token, "list_orders", {});
    expect(result.isError).toBeFalsy();
    const orders = result.structuredContent!.orders as Order[];
    expect(orders).toHaveLength(20); // the default page size
    expect(result.structuredContent!.next_cursor).toEqual(expect.any(String));
    const dates = orders.map((o) => o.order_date);
    expect(dates).toEqual([...dates].sort().reverse());
    expect(textOf(result)).toContain("next_cursor:");
  });

  it("pages through every order exactly once", async () => {
    const { orders, pages } = await allOrders(alice.token, {}, 25);
    expect(orders).toHaveLength(144); // the seeded company has 144 orders
    expect(new Set(orders.map((o) => o.order_id)).size).toBe(144);
    expect(pages).toBe(6);
    // The last page says so: no cursor.
    const last = await callTool(alice.token, "list_orders", { limit: 50, date_to: "2000-01-01" });
    expect(last.structuredContent!.next_cursor).toBeNull();
    expect(last.structuredContent!.orders).toEqual([]);
    expect(textOf(last)).toContain("No orders match.");
  });

  it("filters by date range, customer and product, and the filters add up", async () => {
    const all = (await allOrders(alice.token)).orders;
    const march = (await allOrders(alice.token, { date_from: "2026-03-01", date_to: "2026-03-31" })).orders;
    expect(march.length).toBeGreaterThan(0);
    expect(march.length).toBeLessThan(all.length);
    for (const o of march) {
      expect(o.order_date >= "2026-03-01" && o.order_date <= "2026-03-31").toBe(true);
    }
    expect(march.length).toBe(all.filter((o) => o.order_date >= "2026-03-01" && o.order_date <= "2026-03-31").length);

    const karachi = (await allOrders(alice.token, { customer: "karachi foods" })).orders;
    expect(karachi.length).toBeGreaterThan(0);
    expect(karachi.every((o) => o.customer.toLowerCase().includes("karachi foods"))).toBe(true);

    const rice = (await allOrders(alice.token, { product: "basmati" })).orders;
    expect(rice.length).toBeGreaterThan(0);
    expect(rice.length).toBeLessThan(all.length);
  });

  it("treats % and _ in a filter as ordinary characters, not wildcards", async () => {
    const result = await callTool(alice.token, "list_orders", { customer: "%" });
    expect(result.structuredContent!.orders).toEqual([]);
  });

  it("refuses a made-up cursor with advice, and refuses bad input", async () => {
    const bad = await callTool(alice.token, "list_orders", { cursor: "not-a-cursor" });
    expect(bad.isError).toBe(true);
    expect(textOf(bad)).toMatch(/without a cursor/);
    const tooBig = await call(alice.token, "tools/call", { name: "list_orders", arguments: { limit: 500 } });
    expect(JSON.stringify(tooBig)).toMatch(/invalid|Invalid|too_big|50/);
    const badDate = await call(alice.token, "tools/call", { name: "list_orders", arguments: { date_from: "yesterday" } });
    expect(JSON.stringify(badDate)).toMatch(/invalid|Invalid/);
  });

  it("is read-only", async () => {
    const tools = (await call(alice.token, "tools/list")).result.tools as { name: string; annotations: Record<string, boolean> }[];
    expect(tools.find((t) => t.name === "list_orders")!.annotations.readOnlyHint).toBe(true);
    expect(tools.find((t) => t.name === "get_sales_summary")!.annotations.readOnlyHint).toBe(true);
  });
});

describe("get_sales_summary", () => {
  it("adds up: the months sum to the total, which matches the revenue answer from step 5", async () => {
    const result = await callTool(alice.token, "get_sales_summary", { group_by: "month", limit: 50 });
    expect(result.isError).toBeFalsy();
    const { groups, total, omitted_groups } = result.structuredContent as {
      groups: { label: string; revenue: number; orders: number }[];
      total: { revenue: number; orders: number };
      omitted_groups: boolean;
    };
    expect(omitted_groups).toBe(false);
    expect(groups.map((g) => g.label)).toEqual([...groups.map((g) => g.label)].sort()); // oldest first
    expect(Math.abs(groups.reduce((sum, g) => sum + g.revenue, 0) - total.revenue)).toBeLessThan(0.01);
    const average = (await callTool(alice.token, "answer_business_question", { question: "average_order_value" })).structuredContent!.rows[0];
    expect(Math.abs(average.revenue - total.revenue)).toBeLessThan(0.01);
    expect(total.orders).toBe(average.orders);
  });

  it("limits the groups to fit the model's context, and says what it left out", async () => {
    const result = await callTool(alice.token, "get_sales_summary", { group_by: "product", limit: 3 });
    const { groups, total, omitted_groups } = result.structuredContent as { groups: { revenue: number }[]; total: { revenue: number }; omitted_groups: boolean };
    expect(groups).toHaveLength(3);
    expect(omitted_groups).toBe(true);
    expect(groups[0]!.revenue).toBeGreaterThanOrEqual(groups[1]!.revenue);
    expect(groups.reduce((s, g) => s + g.revenue, 0)).toBeLessThan(total.revenue);
    expect(textOf(result)).toContain("more exist");
  });

  it("groups by customer and respects a date range", async () => {
    const all = (await callTool(alice.token, "get_sales_summary", { group_by: "customer" })).structuredContent!;
    const some = (await callTool(alice.token, "get_sales_summary", { group_by: "customer", date_from: "2026-03-01", date_to: "2026-03-31" })).structuredContent!;
    expect(some.total.revenue).toBeGreaterThan(0);
    expect(some.total.revenue).toBeLessThan(all.total.revenue);
  });

  it("keeps the most recent months when a limit cuts the list", async () => {
    const all = (await callTool(alice.token, "get_sales_summary", { group_by: "month", limit: 50 })).structuredContent!.groups as { label: string }[];
    const two = (await callTool(alice.token, "get_sales_summary", { group_by: "month", limit: 2 })).structuredContent!.groups as { label: string }[];
    expect(two.map((g) => g.label)).toEqual(all.slice(-2).map((g) => g.label));
  });

  it("refuses a group it does not know before any SQL runs", async () => {
    const result = await call(alice.token, "tools/call", { name: "get_sales_summary", arguments: { group_by: "month; DROP TABLE orders" } });
    expect(JSON.stringify(result)).toMatch(/invalid|Invalid|enum/);
  });
});

describe("create_order", () => {
  it("is marked as a write that is not destructive", async () => {
    const tools = (await call(alice.token, "tools/list")).result.tools as { name: string; annotations: Record<string, boolean> }[];
    const t = tools.find((x) => x.name === "create_order")!;
    expect(t.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: false });
  });

  it("saves the order and its lines together, copying today's catalog price and who recorded it", async () => {
    const before = (await allOrders(alice.token)).orders.length;
    const result = await callTool(alice.token, "create_order", {
      customer: "orders@karachifoods.example",
      items: [
        { product: "basmati rice 5kg", quantity: 3 },
        { product: "Green Tea 100 bags", quantity: 2 },
      ],
      order_ref: "TEST-ORDER-1",
    });
    expect(result.isError, textOf(result)).toBeFalsy();
    const order = result.structuredContent!.order;
    expect(order.order_ref).toBe("TEST-ORDER-1");
    expect(order.lines).toEqual([
      { product: "Basmati Rice 5kg", quantity: 3, unit_price: 1520 }, // the catalog price today, not the old 1450
      { product: "Green Tea 100 bags", quantity: 2, unit_price: 480 },
    ]);
    expect(order.total).toBe(3 * 1520 + 2 * 480);

    // It shows up first in the list (today is the newest date), and the count went up by one.
    const after = await allOrders(alice.token);
    expect(after.orders).toHaveLength(before + 1);
    expect(after.orders[0]).toMatchObject({ order_ref: "TEST-ORDER-1", items: 2, total: order.total });

    // The row records the signed-in user, and the lines were written with the order.
    const row = await ownerAs(alice.orgId, async (db) =>
      (
        await db.query(
          `SELECT o.created_by, (SELECT count(*)::int FROM order_items i WHERE i.org_id = o.org_id AND i.order_id = o.order_id) AS lines
             FROM orders o WHERE o.org_id = $1 AND o.order_ref = 'TEST-ORDER-1'`,
          [alice.orgId],
        )
      ).rows[0],
    );
    expect(row).toEqual({ created_by: alice.userId, lines: 2 });
  });

  it("changes nothing when one line is wrong: the whole order is rolled back", async () => {
    const before = (await allOrders(alice.token)).orders.length;
    const result = await callTool(alice.token, "create_order", {
      customer: "Karachi Foods",
      items: [
        { product: "Basmati Rice 5kg", quantity: 1 },
        { product: "Unobtainium", quantity: 1 },
      ],
      order_ref: "TEST-ORDER-ROLLBACK",
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain('No product matches: "Unobtainium"');
    expect(textOf(result)).toContain("Nothing was saved");
    expect(textOf(result)).toContain("Basmati Rice 5kg"); // it lists real names to retry with
    expect((await allOrders(alice.token)).orders).toHaveLength(before);
  });

  it("rolls back the order itself if a line fails inside the database", async () => {
    // A quantity over the validated range is stopped by the schema; this one passes it but fails the table's CHECK
    // on nothing, so force the failure differently: the same reference cannot be used twice.
    const first = await callTool(alice.token, "create_order", { customer: "Karachi Foods", items: [{ product: "Basmati Rice 5kg", quantity: 1 }], order_ref: "TEST-ORDER-DUP" });
    expect(first.isError).toBeFalsy();
    const before = (await allOrders(alice.token)).orders.length;
    const again = await callTool(alice.token, "create_order", { customer: "Karachi Foods", items: [{ product: "Basmati Rice 5kg", quantity: 1 }], order_ref: "TEST-ORDER-DUP" });
    expect(again.isError).toBe(true);
    expect(textOf(again)).toMatch(/already exists/);
    expect((await allOrders(alice.token)).orders).toHaveLength(before);
  });

  it("gives clear, recoverable errors for bad input", async () => {
    const noCustomer = await callTool(alice.token, "create_order", { customer: "Nobody Ltd", items: [{ product: "Basmati Rice 5kg", quantity: 1 }] });
    expect(noCustomer.isError).toBe(true);
    expect(textOf(noCustomer)).toMatch(/No customer matches "Nobody Ltd".*exact email or exact name/s);

    const twice = await callTool(alice.token, "create_order", {
      customer: "Karachi Foods",
      items: [
        { product: "Basmati Rice 5kg", quantity: 1 },
        { product: "basmati rice 5kg", quantity: 2 },
      ],
    });
    expect(twice.isError).toBe(true);
    expect(textOf(twice)).toMatch(/more than one line/);

    const future = await callTool(alice.token, "create_order", { customer: "Karachi Foods", items: [{ product: "Basmati Rice 5kg", quantity: 1 }], order_date: "2999-01-01" });
    expect(future.isError).toBe(true);
    expect(textOf(future)).toMatch(/in the future/);

    for (const args of [
      { customer: "Karachi Foods", items: [] },
      { customer: "Karachi Foods", items: [{ product: "Basmati Rice 5kg", quantity: 0 }] },
      { customer: "Karachi Foods", items: [{ product: "Basmati Rice 5kg", quantity: 1.5 }] },
      { customer: "Karachi Foods", items: [{ product: "Basmati Rice 5kg", quantity: 1 }], order_ref: "has spaces" },
    ]) {
      const rejected = await call(alice.token, "tools/call", { name: "create_order", arguments: args });
      expect(JSON.stringify(rejected), JSON.stringify(args)).toMatch(/invalid|Invalid|too_small|too_big|pattern|integer/i);
    }
  });

  it("answers 'not found' identically for a customer that does not exist and one that belongs to another company", async () => {
    const other = await callTool(alice.token, "create_order", { customer: "Bob Only Traders", items: [{ product: "Basmati Rice 5kg", quantity: 1 }] });
    const missing = await callTool(alice.token, "create_order", { customer: "Nobody Ltd", items: [{ product: "Basmati Rice 5kg", quantity: 1 }] });
    expect(other.isError).toBe(true);
    // Same message apart from the name the caller typed, so the answer never says "that exists, but not for you".
    expect(textOf(other).replace("Bob Only Traders", "X")).toBe(textOf(missing).replace("Nobody Ltd", "X"));
    // And the same for Bob's email.
    const byEmail = await callTool(alice.token, "create_order", { customer: "b@bob.example", items: [{ product: "Basmati Rice 5kg", quantity: 1 }] });
    expect(textOf(byEmail).replace("b@bob.example", "X")).toBe(textOf(missing).replace("Nobody Ltd", "X"));
  });

  it("writes only to the caller's company: Alice's new order is invisible to Bob", async () => {
    const bobs = (await allOrders(bob.token)).orders.map((o) => o.order_ref);
    expect(bobs).not.toContain("TEST-ORDER-1");
    expect(bobs).not.toContain("TEST-ORDER-DUP");
    // Bob can use the same reference for his own order: references are unique per company.
    const result = await callTool(bob.token, "create_order", { customer: "Bob Only Traders", items: [{ product: "Basmati Rice 5kg", quantity: 1 }], order_ref: "TEST-ORDER-1" });
    expect(result.isError, textOf(result)).toBeFalsy();
  });
});
