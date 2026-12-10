import { beforeAll, describe, expect, it } from "vitest";
import { UNTRUSTED_NOTE } from "../src/untrusted";
import { seedPharmacy } from "../scripts/seed-pharmacy-lib";
import { addMember, callTool, confirmed, ownerAs, persona, textOf, tokenFor, type Persona } from "./helpers";

// The pharmacy client (CLIENT.md): the sample medical store, batches with expiry dates, list_expiring_stock and receiving a
// delivery with batch numbers, against the real Postgres test branch. Also checks one company never sees another's batches.

type Expiring = { within_days: number; expired_count: number; value_at_risk: number; batches: { product: string; batch_no: string; days_left: number; expired: boolean; quantity: number }[] };
type Received = { po_ref: string; status: string; batches_recorded: number };

const OMEPRAZOLE = "Omeprazole 20mg capsules (strip of 14)";
const INDUS = "Indus Pharma Supply";

const onHand = (orgId: string, product: string) =>
  ownerAs(orgId, async (db) =>
    (await db.query<{ on_hand: number }>("SELECT l.on_hand FROM stock_levels l JOIN products p ON p.org_id = l.org_id AND p.product_id = l.product_id WHERE l.org_id = $1 AND p.name = $2", [orgId, product])).rows[0]!.on_hand,
  );
const poStatus = (orgId: string, ref: string) =>
  ownerAs(orgId, async (db) => (await db.query<{ status: string }>("SELECT status FROM purchase_orders WHERE org_id = $1 AND po_ref = $2", [orgId, ref])).rows[0]!.status);
const isoInDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

describe("Pharmacy: batches and expiry (real Postgres test branch)", () => {
  let store: Persona;
  let otherStore: Persona;
  let helperToken: string;

  beforeAll(async () => {
    store = await persona("pharmacy-owner");
    otherStore = await persona("pharmacy-other");
    const helper = await persona("pharmacy-helper");
    await addMember(store.orgId, helper.userId, "member");
    helperToken = await tokenFor(helper.userId, store.orgId);
    const counts = await ownerAs(store.orgId, (db) => seedPharmacy(db, store.orgId));
    expect(counts).toMatchObject({ suppliers: 4, products: 24, expired_batches: 2 });
    expect(counts.low_items).toBeGreaterThan(5);
  }, 180_000);

  it("refuses to load the sample store twice into the same company", async () => {
    await expect(ownerAs(store.orgId, (db) => seedPharmacy(db, store.orgId))).rejects.toThrow("already has suppliers");
  });

  it("lists expired batches first, then those expiring soonest, with the money at risk; staff may read it", async () => {
    const result = await callTool(helperToken, "list_expiring_stock", { within_days: 30 });
    expect(result.isError).toBeFalsy();
    expect(textOf(result).startsWith(UNTRUSTED_NOTE)).toBe(true);
    const data = result.structuredContent as Expiring;
    expect(data.batches.map((b) => b.batch_no)).toEqual(["LOP-2401", "IBU-2402", "MVS-2402", "AZI-2402", "PCS-2403", "GRW-2402"]);
    expect(data.expired_count).toBe(2);
    expect(data.batches.slice(0, 2).every((b) => b.expired)).toBe(true);
    // 5x40 + 10x45 + 8x230 + 9x210 + 12x85 + 20x120
    expect(data.value_at_risk).toBe(7800);
    expect(textOf(result)).toContain("EXPIRED");
  });

  it("can leave out what has already expired", async () => {
    const data = (await callTool(store.token, "list_expiring_stock", { within_days: 30, include_expired: false })).structuredContent as Expiring;
    expect(data.batches.some((b) => b.expired)).toBe(false);
    expect(data.batches[0]!.batch_no).toBe("MVS-2402");
  });

  it("never shows one company's batches to another (tenant isolation)", async () => {
    const result = await callTool(otherStore.token, "list_expiring_stock", { within_days: 365 });
    expect(result.isError).toBeFalsy();
    expect((result.structuredContent as Expiring).batches).toEqual([]);
    expect(textOf(result)).toContain("No batch has expired");
  });

  it("records the batch and expiry date when a delivery is received", async () => {
    const created = await confirmed(store.token, "create_purchase_order", { supplier: INDUS, items: [{ product: OMEPRAZOLE, quantity: 60 }] }, "order");
    expect(created.isError).toBeFalsy();
    const ref = (created.structuredContent as { po_ref: string }).po_ref;
    const before = await onHand(store.orgId, OMEPRAZOLE);
    const expiry = isoInDays(400);

    const received = await callTool(helperToken, "receive_purchase_order", { po_ref: ref, batches: [{ product: OMEPRAZOLE.toUpperCase(), batch_no: "OMP-2512", expiry_date: expiry }] });
    expect(received.isError).toBeFalsy();
    expect(received.structuredContent as Received).toMatchObject({ status: "received", batches_recorded: 1 });
    expect(await onHand(store.orgId, OMEPRAZOLE)).toBe(before + 60);
    const batch = await ownerAs(store.orgId, async (db) =>
      (await db.query<{ quantity: number; expiry: string; has_po: boolean }>(
        "SELECT quantity, to_char(expiry_date, 'YYYY-MM-DD') AS expiry, po_id IS NOT NULL AS has_po FROM stock_batches WHERE org_id = $1 AND batch_no = 'OMP-2512'", [store.orgId],
      )).rows[0],
    );
    expect(batch).toEqual({ quantity: 60, expiry, has_po: true });
  });

  it("refuses an expired delivery and receives nothing", async () => {
    const created = await confirmed(store.token, "create_purchase_order", { supplier: INDUS, items: [{ product: OMEPRAZOLE, quantity: 10 }] }, "order");
    const ref = (created.structuredContent as { po_ref: string }).po_ref;
    const before = await onHand(store.orgId, OMEPRAZOLE);
    const result = await callTool(store.token, "receive_purchase_order", { po_ref: ref, batches: [{ product: OMEPRAZOLE, batch_no: "OLD-1", expiry_date: isoInDays(-3) }] });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("Do not accept expired stock");
    expect(await poStatus(store.orgId, ref)).toBe("open");
    expect(await onHand(store.orgId, OMEPRAZOLE)).toBe(before);
  });

  it("rolls the whole delivery back when a batch names a product that is not on the order", async () => {
    const created = await confirmed(store.token, "create_purchase_order", { supplier: INDUS, items: [{ product: OMEPRAZOLE, quantity: 10 }] }, "order");
    const ref = (created.structuredContent as { po_ref: string }).po_ref;
    const before = await onHand(store.orgId, OMEPRAZOLE);
    const result = await callTool(store.token, "receive_purchase_order", { po_ref: ref, batches: [{ product: "Paracetamol syrup 120ml", batch_no: "X-1", expiry_date: isoInDays(200) }] });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("does not include");
    expect(await poStatus(store.orgId, ref)).toBe("open");
    expect(await onHand(store.orgId, OMEPRAZOLE)).toBe(before);
  });

  it("refuses a date that does not exist before touching the database", async () => {
    const result = await callTool(store.token, "receive_purchase_order", { po_ref: "PO-NONE", batches: [{ product: OMEPRAZOLE, batch_no: "X-2", expiry_date: "2027-02-30" }] });
    expect(result.isError).toBe(true);
  });
});
