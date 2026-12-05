import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { checkWebhookUrl } from "../src/webhook-url";
import { hintFor, monthBounds, newEventId, parseEventMessage } from "../src/events";
import { handleEventBatch } from "../src/event-consumer";
import { tenantObjectName } from "../src/tenant";
import { addMember, callTool, ensureSchema, ownerAs, persona, seedCompany, textOf, tokenFor } from "./helpers";

describe("webhook URL check (pure)", () => {
  it("accepts a public https address", () => {
    expect(checkWebhookUrl("https://hooks.example-shop.com/stockroom").ok).toBe(true);
  });
  it.each([
    ["http://hooks.shop.com/x", /https/],
    ["https://127.0.0.1/x", /IP address/],
    ["https://10.0.0.5/x", /IP address/],
    ["https://169.254.169.254/latest", /IP address/],
    ["https://[::1]/x", /IP address/],
    ["https://localhost/x", /public domain|internal/],
    ["https://db.internal/x", /internal/],
    ["https://printer.local/x", /internal/],
    ["https://user:pw@hooks.shop.com/x", /username/],
    ["https://hooks.shop.com:8443/x", /port/],
    ["ftp://hooks.shop.com/x", /https/],
    ["not a url", /valid URL/],
  ])("refuses %s", (url, why) => {
    const r = checkWebhookUrl(url);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(why);
  });
});

describe("event definitions (pure)", () => {
  it("knows a month's first and last day", () => {
    expect(monthBounds("2026-02")).toEqual({ from: "2026-02-01", to: "2026-02-28" });
    expect(monthBounds("2028-02").to).toBe("2028-02-29");
  });
  it("turns a threshold event into a report hint and an order event into a table hint", () => {
    expect(hintFor("sales.threshold_reached", { month: "2026-03", total: 10, threshold: 5, from: "2026-03-01", to: "2026-03-31" })).toMatch(/generate_sales_report .*2026-03-01.*2026-03-31/);
    expect(hintFor("order.created", { order_id: "1", order_ref: "A", order_date: "2026-03-01", customer: "Acme", total: 1, lines: 1 })).toMatch(/list_orders/);
    expect(hintFor("order.created", { nonsense: true })).toBe("");
  });
  it("refuses a message without a tenant envelope", () => {
    expect(() => parseEventMessage({ kind: "event_ready", eventId: newEventId() })).toThrow();
    expect(() => parseEventMessage({ kind: "other" })).toThrow();
  });
});

const order = { customer: "", items: [{ product: "Basmati Rice 5kg", quantity: 2 }] };

describe("events end to end (real test branch)", () => {
  let admin: Awaited<ReturnType<typeof persona>>;
  let other: Awaited<ReturnType<typeof persona>>;
  let member: Awaited<ReturnType<typeof persona>>;
  let memberToken: string;
  let customerA = "";

  beforeAll(async () => {
    await ensureSchema();
    admin = await persona("events-admin");
    other = await persona("events-other");
    member = await persona("events-member");
    await seedCompany(admin.orgId);
    await seedCompany(other.orgId);
    await addMember(admin.orgId, member.userId, "member");
    memberToken = await tokenFor(member.userId, admin.orgId); // a token for THIS company (the persona token is for its own company)
    const first = await ownerAs(admin.orgId, (db) => db.query("SELECT email FROM customers WHERE org_id = $1 LIMIT 1", [admin.orgId]));
    customerA = first.rows[0].email;
    order.customer = customerA;
  });

  it("create_order writes an order.created event in the same transaction", async () => {
    const made = await callTool(admin.token, "create_order", { ...order });
    expect(made.isError).toBeFalsy();
    const listed = await callTool(admin.token, "list_recent_events", { type: "order.created" });
    expect(listed.structuredContent!.events[0].type).toBe("order.created");
    expect(listed.structuredContent!.events[0].next_step).toMatch(/list_orders/);
  });

  it("a rolled-back order leaves no event", async () => {
    const before = await ownerAs(admin.orgId, (db) => db.query("SELECT count(*)::int AS n FROM events WHERE org_id = $1", [admin.orgId]));
    const bad = await callTool(admin.token, "create_order", { customer: customerA, items: [{ product: "No Such Product", quantity: 1 }] });
    expect(bad.isError).toBe(true);
    const after = await ownerAs(admin.orgId, (db) => db.query("SELECT count(*)::int AS n FROM events WHERE org_id = $1", [admin.orgId]));
    expect(after.rows[0].n).toBe(before.rows[0].n);
  });

  it("another company never sees this company's events", async () => {
    const theirs = await callTool(other.token, "list_recent_events", { limit: 50 });
    expect(JSON.stringify(theirs.structuredContent)).not.toContain(customerA);
    const rows = await ownerAs(other.orgId, (db) => db.query("SELECT 1 FROM events WHERE org_id = $1 AND payload->>'customer' = $2", [other.orgId, customerA]));
    expect(rows.rowCount).toBe(0);
  });

  it("sales.threshold_reached fires once per month", async () => {
    const set = await callTool(admin.token, "set_sales_threshold", { amount: 1 });
    expect(set.isError).toBeFalsy();
    await callTool(admin.token, "create_order", { ...order });
    await callTool(admin.token, "create_order", { ...order });
    const rows = await ownerAs(admin.orgId, (db) => db.query("SELECT 1 FROM events WHERE org_id = $1 AND event_type = 'sales.threshold_reached'", [admin.orgId]));
    expect(rows.rowCount).toBe(1);
  });

  it("only an admin can set the threshold or a webhook", async () => {
    expect((await callTool(memberToken, "set_sales_threshold", { amount: 5 })).isError).toBe(true);
    const hook = await callTool(memberToken, "subscribe_to_events", { types: ["order.created"], webhook_url: "https://hooks.shop.com/x" });
    expect(hook.isError).toBe(true);
    expect(textOf(hook)).toMatch(/403/);
    const bad = await callTool(admin.token, "subscribe_to_events", { types: ["order.created"], webhook_url: "https://10.0.0.1/x" });
    expect(bad.isError).toBe(true);
  });

  it("a duplicate delivery is ignored and another company's subscriber is never called", async () => {
    await callTool(admin.token, "subscribe_to_events", { types: ["order.created"], webhook_url: "https://hooks.shop.com/stockroom" });
    await callTool(other.token, "subscribe_to_events", { types: ["order.created"], webhook_url: "https://hooks.other-shop.com/x" });
    await callTool(admin.token, "create_order", { ...order });
    const event = (await ownerAs(admin.orgId, (db) => db.query("SELECT event_id FROM events WHERE org_id = $1 AND event_type = 'order.created' ORDER BY created_at DESC LIMIT 1", [admin.orgId]))).rows[0];
    const calls: string[] = [];
    const fake = (async (url: string) => {
      calls.push(String(url));
      return new Response("ok", { status: 200 });
    }) as unknown as typeof fetch;
    const message = { body: { kind: "event_ready", envelope: { orgId: admin.orgId, userId: admin.userId, requestId: "r1" }, eventId: event.event_id }, ack() {}, retry() {} };
    await handleEventBatch(env, [message], fake);
    await handleEventBatch(env, [message], fake); // the same message again
    expect(calls).toEqual(["https://hooks.shop.com/stockroom"]);
  });

  it("a subscriber who is no longer a member gets nothing", async () => {
    const stub = env.COMPANY_EVENTS.getByName(tenantObjectName({ orgId: admin.orgId, userId: admin.userId }, "company"));
    await stub.subscribe(admin.orgId, member.userId, ["order.created"], "https://hooks.member-shop.com/x");
    await env.AUTH_DB.prepare("DELETE FROM member WHERE organizationId = ?1 AND userId = ?2").bind(admin.orgId, member.userId).run();
    await callTool(admin.token, "create_order", { ...order });
    const event = (await ownerAs(admin.orgId, (db) => db.query("SELECT event_id FROM events WHERE org_id = $1 AND event_type = 'order.created' ORDER BY created_at DESC LIMIT 1", [admin.orgId]))).rows[0];
    const calls: string[] = [];
    const fake = (async (url: string) => {
      calls.push(String(url));
      return new Response("ok", { status: 200 });
    }) as unknown as typeof fetch;
    await handleEventBatch(env, [{ body: { kind: "event_ready", envelope: { orgId: admin.orgId, userId: admin.userId, requestId: "r2" }, eventId: event.event_id }, ack() {}, retry() {} }], fake);
    expect(calls).not.toContain("https://hooks.member-shop.com/x");
    expect(await stub.list(admin.orgId, member.userId, false)).toEqual([]);
  });
});
