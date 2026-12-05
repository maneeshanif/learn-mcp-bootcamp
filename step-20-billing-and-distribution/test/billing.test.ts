import { beforeAll, describe, expect, it } from "vitest";
import { env, exports } from "cloudflare:workers";
import { handleImportBatch, type QueueMessage } from "../src/import-consumer";
import { batchesOf, parseOrdersCsv, type ImportMessage } from "../src/imports";
import { allowsBackground, monthKey, PLANS, reportUnits } from "../src/plans";
import { signStripePayload, TOLERANCE_SECONDS, verifyStripeSignature } from "../src/stripe";
import { envelopeFor, tenantForEnvelope, tenantObjectName } from "../src/tenant";
import { addMember, callTool, ensureSchema, ownerAs, persona, seedCompany, setPlan, textOf, tokenFor } from "./helpers";

// Plans and Stripe billing (step 20, TEST MODE). The first groups are pure; the rest run against the real Neon test branch. Nothing here calls Stripe:
// the tests play Stripe themselves, signing webhooks with the test secret.

const SECRET = () => env.STRIPE_WEBHOOK_SECRET;

describe("the webhook signature", () => {
  const body = '{"id":"evt_1"}';
  it("accepts a body signed with the secret, and nothing else", async () => {
    const now = 1_800_000_000;
    const header = await signStripePayload(body, "whsec_a", now);
    expect(await verifyStripeSignature(body, header, "whsec_a", now)).toBe(true);
    expect(await verifyStripeSignature(body, header, "whsec_other", now)).toBe(false);
    expect(await verifyStripeSignature(body + " ", header, "whsec_a", now)).toBe(false);
    expect(await verifyStripeSignature(body, null, "whsec_a", now)).toBe(false);
    expect(await verifyStripeSignature(body, "t=abc,v1=00", "whsec_a", now)).toBe(false);
  });
  it("refuses an old signature (a replay), and a missing v1", async () => {
    const now = 1_800_000_000;
    const header = await signStripePayload(body, "whsec_a", now - TOLERANCE_SECONDS - 1);
    expect(await verifyStripeSignature(body, header, "whsec_a", now)).toBe(false);
    expect(await verifyStripeSignature(body, `t=${now}`, "whsec_a", now)).toBe(false);
  });
});

describe("plans", () => {
  it("prices a report by the days it covers, and only paid, active accounts may run background work", () => {
    expect(reportUnits("2026-01-01", "2026-01-01")).toBe(11);
    expect(reportUnits("2026-01-01", "2026-12-31")).toBe(375);
    expect(allowsBackground("pro", "active")).toBe(true);
    expect(allowsBackground("pro", "past_due")).toBe(false);
    expect(allowsBackground("business", "canceled")).toBe(false);
    expect(allowsBackground("free", "active")).toBe(false);
    expect(monthKey(new Date("2026-12-04T10:00:00Z"))).toBe("2026-12");
    expect(PLANS.free.monthlyUnits).toBeLessThan(PLANS.pro.monthlyUnits);
  });
});

// ---- the Stripe webhook route ---------------------------------------------------------------------------------------------------

let created = 1_800_000_000;
const eventBody = (id: string, type: string, object: Record<string, unknown>, at: number = ++created) => JSON.stringify({ id, type, created: at, data: { object } });
async function hook(body: string, header?: string | null): Promise<Response> {
  const signature = header === undefined ? await signStripePayload(body, SECRET()) : header;
  return exports.default.fetch(new Request("https://example.com/stripe/webhook", { method: "POST", headers: { ...(signature ? { "stripe-signature": signature } : {}), "content-type": "application/json" }, body }));
}
const outcomeOf = async (r: Response) => ((await r.json()) as { outcome: string }).outcome;
const account = (orgId: string) => ownerAs(orgId, async (db) => (await db.query<{ plan: string; status: string }>("SELECT plan, status FROM billing_accounts WHERE org_id = $1", [orgId])).rows[0] ?? null);
const recordCheckout = (orgId: string, userId: string, session: string, plan: "pro" | "business") =>
  ownerAs(orgId, (db) => db.query("INSERT INTO billing_checkouts (org_id, session_id, plan, started_by) VALUES ($1, $2, $3, $4)", [orgId, session, plan, userId]));

let a: Awaited<ReturnType<typeof persona>>;
let b: Awaited<ReturnType<typeof persona>>;
let memberToken: string;

beforeAll(async () => {
  await ensureSchema();
  a = await persona("bill-alice", { plan: "free" });
  b = await persona("bill-bob", { plan: "free" });
  const mia = await persona("bill-mia", { plan: "free" });
  await addMember(a.orgId, mia.userId, "member");
  memberToken = await tokenFor(mia.userId, a.orgId);
  await seedCompany(a.orgId);
}, 120_000);

describe("who may upgrade", () => {
  it("refuses a member who is not an admin, before any Checkout is created", async () => {
    const result = await callTool(memberToken, "upgrade_plan", { plan: "pro" });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("403");
    expect(await ownerAs(a.orgId, (db) => db.query("SELECT 1 FROM billing_checkouts WHERE org_id = $1 AND started_by <> $2", [a.orgId, a.userId]))).toMatchObject({ rowCount: 0 });
  });
});

describe("the webhook route", () => {
  it("refuses a missing, wrong or altered signature and changes nothing", async () => {
    const body = eventBody("evt_bad_1", "checkout.session.completed", { id: "cs_none" });
    expect((await hook(body, null)).status).toBe(400);
    expect((await hook(body, "t=1,v1=deadbeef")).status).toBe(400);
    const good = await signStripePayload(body, SECRET());
    expect((await hook(body.replace("cs_none", "cs_other"), good)).status).toBe(400);
  });

  it("finds the company from the recorded session: metadata naming another company changes nothing for it", async () => {
    await recordCheckout(a.orgId, a.userId, "cs_test_company_a", "pro");
    const body = eventBody("evt_a_1", "checkout.session.completed", { id: "cs_test_company_a", customer: "cus_A", subscription: "sub_A", metadata: { org_id: b.orgId, orgId: b.orgId, company: b.orgId } });
    expect(await outcomeOf(await hook(body))).toBe("applied");
    expect(await account(a.orgId)).toMatchObject({ plan: "pro", status: "active" });
    expect(await account(b.orgId)).toBeNull();
  });

  it("ignores a session this server never created", async () => {
    expect(await outcomeOf(await hook(eventBody("evt_unknown_1", "checkout.session.completed", { id: "cs_test_never_recorded", subscription: "sub_X" })))).toBe("ignored");
  });

  it("applies the same event once when it is delivered twice", async () => {
    const body = eventBody("evt_a_dup", "customer.subscription.updated", { id: "sub_A", status: "active", items: { data: [{ price: { id: env.STRIPE_PRICE_BUSINESS } }] } });
    expect(await outcomeOf(await hook(body))).toBe("applied");
    expect(await outcomeOf(await hook(body))).toBe("duplicate");
    expect(await ownerAs(a.orgId, (db) => db.query("SELECT 1 FROM billing_events WHERE org_id = $1 AND event_id = 'evt_a_dup'", [a.orgId]))).toMatchObject({ rowCount: 1 });
    expect(await account(a.orgId)).toMatchObject({ plan: "business" });
  });

  it("does not let an older event undo a newer one", async () => {
    // The business upgrade above is the newest change. A pro update that Stripe created BEFORE it arrives late.
    const older = eventBody("evt_a_old", "customer.subscription.updated", { id: "sub_A", status: "active", items: { data: [{ price: { id: env.STRIPE_PRICE_PRO } }] } }, 1_700_000_000);
    expect(await outcomeOf(await hook(older))).toBe("stale");
    expect(await account(a.orgId)).toMatchObject({ plan: "business", status: "active" });
  });

  it("a cancellation puts the company back on the free plan", async () => {
    expect(await outcomeOf(await hook(eventBody("evt_a_cancel", "customer.subscription.deleted", { id: "sub_A", status: "canceled" })))).toBe("applied");
    expect(await account(a.orgId)).toMatchObject({ plan: "free", status: "canceled" });
  });
});

describe("the usage limit", () => {
  const meterFor = (p: { orgId: string; userId: string }) => env.COMPANY_METER.getByName(tenantObjectName(p, "company"));

  it("lets exactly the limit through when twenty calls arrive at once", async () => {
    const c = await persona("bill-conc", { plan: "free" });
    const meter = meterFor(c);
    const results = await Promise.all(Array.from({ length: 20 }, () => meter.spend(c.orgId, monthKey(), 1, 7)));
    expect(results.filter((r) => r.allowed)).toHaveLength(7);
    expect(await meter.usage(c.orgId, monthKey())).toBe(7);
  });

  it("refuses a call over the limit with a recoverable message, while get_my_plan keeps working", async () => {
    const d = await persona("bill-limit", { plan: "free" });
    await seedCompany(d.orgId);
    // Use up the free plan's month (99 of 100 units), then one more ordinary call fits and the next does not.
    expect((await meterFor(d).spend(d.orgId, monthKey(), PLANS.free.monthlyUnits - 1, PLANS.free.monthlyUnits)).allowed).toBe(true);
    expect((await callTool(d.token, "get_company_settings", {})).isError).toBeFalsy();
    const blocked = await callTool(d.token, "get_company_settings", {});
    expect(blocked.isError).toBe(true);
    expect(textOf(blocked)).toContain("402");
    expect(textOf(blocked)).toContain("/billing/upgrade");
    expect(textOf(blocked)).toContain("Nothing was done");
    const plan = await callTool(d.token, "get_my_plan", {});
    expect(plan.isError).toBeFalsy();
    expect(plan.structuredContent).toMatchObject({ plan: "free", used: 100, limit: 100, remaining: 0, can_upgrade: true });
  });

  it("does not spend a unit on get_my_plan", async () => {
    const e = await persona("bill-free-use", { plan: "free" });
    const first = (await callTool(e.token, "get_my_plan", {})).structuredContent!.used;
    const second = (await callTool(e.token, "get_my_plan", {})).structuredContent!.used;
    expect(second).toBe(first);
  });
});

describe("heavy actions", () => {
  it("a free company cannot start a report: it needs Pro, and nothing is spent", async () => {
    const f = await persona("bill-heavy-free", { plan: "free" });
    const before = (await callTool(f.token, "get_my_plan", {})).structuredContent!.used;
    const result = await callTool(f.token, "start_sales_report", { from: "2026-01-01", to: "2026-01-31" });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("Pro or Business");
    expect((await callTool(f.token, "get_my_plan", {})).structuredContent!.used).toBe(before);
  });

  it("a year-long report on Pro asks for confirmation that says how many units it uses, and spends nothing until confirmed", async () => {
    const p = await persona("bill-heavy-pro", { plan: "pro" });
    const first = await callTool(p.token, "start_sales_report", { from: "2026-01-01", to: "2026-12-31" });
    expect(first.structuredContent).toMatchObject({ confirmation_required: true });
    expect(textOf(first)).toContain("375");
    expect((await callTool(p.token, "get_my_plan", {})).structuredContent!.used).toBe(0);
  });
});

describe("authority at run time: the plan", () => {
  it("stops a queued import when the company cancelled before the batch ran", async () => {
    const boss = await persona("bill-import", { plan: "pro" });
    await seedCompany(boss.orgId);
    const names = await ownerAs(boss.orgId, async (db) => ({
      customer: (await db.query<{ name: string }>("SELECT name FROM customers WHERE org_id = $1 ORDER BY name LIMIT 1", [boss.orgId])).rows[0]!.name,
      product: (await db.query<{ name: string }>("SELECT name FROM products WHERE org_id = $1 ORDER BY name LIMIT 1", [boss.orgId])).rows[0]!.name,
    }));
    const csv = `order_date,customer,product,quantity\n,${names.customer},${names.product},2\n`;
    const started = await callTool(boss.token, "bulk_import_orders", { csv });
    expect(started.isError).toBeFalsy();
    const importId = (started.structuredContent as { import_id: string }).import_id;
    // The company cancels while the batch waits in the queue.
    await setPlan(boss.orgId, "pro", { status: "canceled" });
    const tenant = await tenantForEnvelope(env.AUTH_DB, { orgId: boss.orgId, userId: boss.userId, requestId: "test-request" });
    const parsed = parseOrdersCsv(csv);
    if (!parsed.ok) throw new Error(parsed.error);
    const message = (body: ImportMessage): QueueMessage & { acked: boolean } => {
      const m = { body, attempts: 1, acked: false, ack() { m.acked = true; }, retry() {} };
      return m;
    };
    const batches = batchesOf(parsed.rows).map((rows) => message({ kind: "import_batch", envelope: envelopeFor(tenant), importId, rows }));
    await handleImportBatch(env, batches);
    const row = await ownerAs(boss.orgId, async (db) => (await db.query<{ status: string; refused_reason: string; rows_done: number }>("SELECT status, refused_reason, rows_done FROM imports WHERE org_id = $1 AND import_id = $2", [boss.orgId, importId])).rows[0]);
    expect(row).toMatchObject({ status: "refused", rows_done: 0 });
    expect(row!.refused_reason).toContain("plan");
  });
});
