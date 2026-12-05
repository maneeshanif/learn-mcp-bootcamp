import { beforeAll, describe, expect, it } from "vitest";
import { env } from "cloudflare:workers";
import { forTenant } from "../src/db";
import { databaseFor } from "../src/router";
import { handleDeadLetters, handleImportBatch, type QueueMessage } from "../src/import-consumer";
import { BATCH_SIZE, MAX_ROWS, batchesOf, parseOrdersCsv, splitCsvLine, type ImportMessage } from "../src/imports";
import { envelopeFor, tenantForEnvelope } from "../src/tenant";
import { addMember, callTool, ensureSchema, makeEnterprise, persona, seedCompany, textOf, tokenFor } from "./helpers";

// Bulk import through a queue (step 12). The consumer is driven directly with plain message objects, so the tests are
// deterministic and need no queue; the queue only delivers the same bodies.

const HEADER = "order_date,customer,product,quantity";
let admin: Awaited<ReturnType<typeof persona>>;
let other: Awaited<ReturnType<typeof persona>>;
let acme: Awaited<ReturnType<typeof persona>>;
let memberToken: string;
let memberId: string;

type Outcome = { acked: boolean; retried: boolean };
function fake(body: unknown, attempts = 1): QueueMessage & Outcome {
  const m = { body, attempts, acked: false, retried: false, ack() { m.acked = true; }, retry() { m.retried = true; } };
  return m;
}

/** Reads the first company customer and product names so the CSV uses real ones. */
async function namesIn(orgId: string): Promise<{ customer: string; product: string }> {
  const database = databaseFor({ orgId, dbBinding: "HYPERDRIVE" }, env);
  return forTenant(database, async (db) => ({
    customer: (await db.query<{ name: string }>("SELECT name FROM customers WHERE org_id = $1 ORDER BY name LIMIT 1", [orgId])).rows[0]!.name,
    product: (await db.query<{ name: string }>("SELECT name FROM products WHERE org_id = $1 ORDER BY name LIMIT 1", [orgId])).rows[0]!.name,
  }));
}

async function startImport(token: string, csv: string) {
  const result = await callTool(token, "bulk_import_orders", { csv });
  return { result, importId: (result.structuredContent as { import_id?: string } | undefined)?.import_id };
}

/** The body of the message the tool put on the queue, rebuilt the way the tool builds it (same envelope, same importId). */
async function messageFor(personaOf: { userId: string; orgId: string }, importId: string, csv: string): Promise<ImportMessage[]> {
  const tenant = await tenantForEnvelope(env.AUTH_DB, { orgId: personaOf.orgId, userId: personaOf.userId, requestId: "test-request" });
  const parsed = parseOrdersCsv(csv);
  if (!parsed.ok) throw new Error(parsed.error);
  return batchesOf(parsed.rows).map((rows) => ({ kind: "import_batch" as const, envelope: envelopeFor(tenant), importId, rows }));
}

beforeAll(async () => {
  await ensureSchema();
  admin = await persona("import-ada");
  other = await persona("import-bob");
  acme = await persona("import-cyrus");
  const mia = await persona("import-mia");
  memberId = mia.userId;
  await seedCompany(admin.orgId);
  await seedCompany(other.orgId);
  await makeEnterprise(acme.orgId);
  await addMember(admin.orgId, mia.userId, "member");
  memberToken = await tokenFor(mia.userId, admin.orgId);
}, 120_000);

describe("reading the CSV", () => {
  it("splits quoted fields that contain commas and doubled quotes", () => {
    expect(splitCsvLine('2026-01-02,"Khan, Traders","Ghee ""Gold"" 1kg",3')).toEqual(["2026-01-02", "Khan, Traders", 'Ghee "Gold" 1kg', "3"]);
    expect(splitCsvLine('a,"unclosed')).toBeNull();
  });

  it("checks the header, the size and the number of rows", () => {
    expect(parseOrdersCsv("wrong,header\n1,2").ok).toBe(false);
    expect(parseOrdersCsv(HEADER).ok).toBe(false);
    expect(parseOrdersCsv(`${HEADER}\n,Lahore Mart,Ghee 1kg,2`).ok).toBe(true);
    const tooMany = [HEADER, ...Array.from({ length: MAX_ROWS + 1 }, () => ",A,B,1")].join("\n");
    expect(parseOrdersCsv(tooMany).ok).toBe(false);
  });

  it("splits rows into batches of 50", () => {
    expect(batchesOf(Array.from({ length: 120 }, (_, i) => i)).map((b) => b.length)).toEqual([BATCH_SIZE, BATCH_SIZE, 20]);
  });
});

describe("starting an import", () => {
  it("answers at once with an import id, and only an admin may start one", async () => {
    const { customer, product } = await namesIn(admin.orgId);
    const started = await startImport(admin.token, `${HEADER}\n,${customer},${product},2`);
    expect(started.result.isError).toBeFalsy();
    expect(started.importId).toMatch(/^[a-z0-9]{16}$/);
    const refused = await callTool(memberToken, "bulk_import_orders", { csv: `${HEADER}\n,${customer},${product},2` });
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toContain("403");
  });

  it("refuses a bad header before anything is created", async () => {
    const result = await callTool(admin.token, "bulk_import_orders", { csv: "nope\n1" });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("Nothing was imported");
  });
});

describe("the consumer", () => {
  it("saves good rows, records bad rows with a reason, and finishes the import", async () => {
    const { customer, product } = await namesIn(admin.orgId);
    const csv = [HEADER, `,${customer},${product},3`, `,Nobody Traders,${product},1`, `,${customer},${product},0`, `2999-01-01,${customer},${product},1`].join("\n");
    const { importId } = await startImport(admin.token, csv);
    const messages = (await messageFor(admin, importId!, csv)).map((m) => fake(m));
    await handleImportBatch(env, messages);
    expect(messages.every((m) => m.acked && !m.retried)).toBe(true);
    const status = await callTool(admin.token, "get_import_status", { import_id: importId });
    const data = status.structuredContent as { imports: { status: string; rows_done: number; rows_failed: number; failed_rows: { row: number; reason: string }[] }[] };
    expect(data.imports[0]).toMatchObject({ status: "finished", rows_done: 1, rows_failed: 3 });
    expect(data.imports[0]!.failed_rows.map((f) => f.row)).toEqual([2, 3, 4]);
    expect(textOf(status)).toContain('no customer matches "Nobody Traders"');
  });

  it("is idempotent: the same message delivered twice creates no duplicate order", async () => {
    const { customer, product } = await namesIn(admin.orgId);
    const csv = `${HEADER}\n,${customer},${product},2\n,${customer},${product},4`;
    const { importId } = await startImport(admin.token, csv);
    const bodies = await messageFor(admin, importId!, csv);
    await handleImportBatch(env, [fake(bodies[0]), fake(bodies[0])]);
    await handleImportBatch(env, [fake(bodies[0])]);
    const database = databaseFor({ orgId: admin.orgId, dbBinding: "HYPERDRIVE" }, env);
    const count = await forTenant(database, async (db) => (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM orders WHERE org_id = $1 AND order_ref LIKE $2", [admin.orgId, `IMP-${importId}-%`])).rows[0]!.n);
    expect(count).toBe(2);
    const status = await callTool(admin.token, "get_import_status", { import_id: importId });
    expect((status.structuredContent as { imports: { rows_done: number }[] }).imports[0]!.rows_done).toBe(2);
  });

  it("drops a message with no tenant envelope without touching any data", async () => {
    const bad = fake({ kind: "import_batch", importId: "abcdefgh12345678", rows: [{ row: 1, order_date: "", customer: "x", product: "y", quantity: "1" }] });
    await handleImportBatch(env, [bad]);
    expect(bad.acked).toBe(true);
  });

  it("marks the dead-lettered rows failed so the import still finishes", async () => {
    const { customer, product } = await namesIn(admin.orgId);
    const csv = `${HEADER}\n,${customer},${product},1`;
    const { importId } = await startImport(admin.token, csv);
    const dead = fake((await messageFor(admin, importId!, csv))[0]);
    await handleDeadLetters(env, [dead]);
    expect(dead.acked).toBe(true);
    const status = await callTool(admin.token, "get_import_status", { import_id: importId });
    expect((status.structuredContent as { imports: { status: string; rows_failed: number }[] }).imports[0]).toMatchObject({ status: "finished", rows_failed: 1 });
  });
});

describe("authority at run time", () => {
  it("stops the import when the user who started it was demoted before the batch ran", async () => {
    const boss = await persona("import-demoted");
    await seedCompany(boss.orgId);
    const { customer, product } = await namesIn(boss.orgId);
    const csv = `${HEADER}\n,${customer},${product},1`;
    const { importId } = await startImport(boss.token, csv);
    const messages = await messageFor(boss, importId!, csv);
    await env.AUTH_DB.prepare("UPDATE member SET role = 'member' WHERE userId = ?1 AND organizationId = ?2").bind(boss.userId, boss.orgId).run();
    const m = fake(messages[0]);
    await handleImportBatch(env, [m]);
    expect(m.acked).toBe(true);
    const database = databaseFor({ orgId: boss.orgId, dbBinding: "HYPERDRIVE" }, env);
    const row = await forTenant(database, async (db) => (await db.query<{ status: string; refused_reason: string; n: number }>("SELECT status, refused_reason, (SELECT count(*)::int FROM orders WHERE org_id = $1 AND order_ref LIKE $2) AS n FROM imports WHERE org_id = $1 AND import_id = $3", [boss.orgId, `IMP-${importId}-%`, importId])).rows[0]!);
    expect(row.status).toBe("refused");
    expect(row.refused_reason).toContain("no longer a company admin");
    expect(row.n).toBe(0);
  });

  it("stops the import when the user was removed from the company", async () => {
    const boss = await persona("import-removed");
    await seedCompany(boss.orgId);
    const { customer, product } = await namesIn(boss.orgId);
    const csv = `${HEADER}\n,${customer},${product},1`;
    const { importId } = await startImport(boss.token, csv);
    const messages = await messageFor(boss, importId!, csv);
    await env.AUTH_DB.prepare("DELETE FROM member WHERE userId = ?1 AND organizationId = ?2").bind(boss.userId, boss.orgId).run();
    await handleImportBatch(env, [fake(messages[0])]);
    const database = databaseFor({ orgId: boss.orgId, dbBinding: "HYPERDRIVE" }, env);
    const status = await forTenant(database, async (db) => (await db.query<{ status: string }>("SELECT status FROM imports WHERE org_id = $1 AND import_id = $2", [boss.orgId, importId])).rows[0]!.status);
    expect(status).toBe("refused");
  });
});

describe("tenant isolation", () => {
  it("never shows one company's import to another, and a member cannot see an admin's import", async () => {
    const { customer, product } = await namesIn(admin.orgId);
    const { importId } = await startImport(admin.token, `${HEADER}\n,${customer},${product},1`);
    const asOther = await callTool(other.token, "get_import_status", { import_id: importId });
    expect(asOther.isError).toBe(true);
    const asMember = await callTool(memberToken, "get_import_status", { import_id: importId });
    expect(asMember.isError).toBe(true);
    expect(memberId).toBeTruthy();
  });

  it("does not let a message from company A write into company B", async () => {
    // A batch that carries company B's envelope but company A's import id changes nothing: the import is not B's.
    const { customer, product } = await namesIn(admin.orgId);
    const csv = `${HEADER}\n,${customer},${product},1`;
    const { importId } = await startImport(admin.token, csv);
    const forged = (await messageFor(other, importId!, csv)).map((m) => fake(m));
    await handleImportBatch(env, forged);
    const status = await callTool(admin.token, "get_import_status", { import_id: importId });
    expect((status.structuredContent as { imports: { rows_done: number; status: string }[] }).imports[0]).toMatchObject({ rows_done: 0, status: "running" });
  });

  it("works the same for a company with its own database", async () => {
    const database = databaseFor({ orgId: acme.orgId, dbBinding: "HYPERDRIVE_ACME" }, env);
    const names = await forTenant(database, async (db) => ({
      customer: (await db.query<{ name: string }>("SELECT name FROM customers WHERE org_id = $1 ORDER BY name LIMIT 1", [acme.orgId])).rows[0]!.name,
      product: (await db.query<{ name: string }>("SELECT name FROM products WHERE org_id = $1 ORDER BY name LIMIT 1", [acme.orgId])).rows[0]!.name,
    }));
    const csv = `${HEADER}\n,${names.customer},${names.product},2`;
    const { importId } = await startImport(acme.token, csv);
    await handleImportBatch(env, (await messageFor(acme, importId!, csv)).map((m) => fake(m)));
    const status = await callTool(acme.token, "get_import_status", { import_id: importId });
    expect((status.structuredContent as { imports: { status: string; rows_done: number }[] }).imports[0]).toMatchObject({ status: "finished", rows_done: 1 });
  });
});
