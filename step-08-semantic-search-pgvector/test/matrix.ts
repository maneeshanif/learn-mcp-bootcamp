import { env } from "cloudflare:workers";
import pg from "pg";
import { forTenant } from "../src/db";

/**
 * The data matrix (book lesson 19.12): act as ONE company against EVERY business table and try
 * every way of touching ANOTHER company's rows: read, update, delete and insert. It returns a list
 * of leaks, so an empty list means the database kept the companies apart.
 *
 * It takes the way of running as a company as a PARAMETER (`runAs`). The real one is forTenant. A
 * test can pass a broken one, to prove the matrix notices.
 */
export type RunAs = <T>(orgId: string, work: (db: pg.Client) => Promise<T>) => Promise<T>;

export const BUSINESS_TABLES = ["categories", "products", "customers", "orders", "order_items", "policy_documents", "policy_passages"] as const;
export type BusinessTable = (typeof BUSINESS_TABLES)[number];

/** Ids that exist in company A, so an insert probe for A's company has valid foreign keys. */
export type Fixtures = { categoryId: string; productId: string; customerId: string; orderId: string; documentId: string };

/** The real way: one transaction, the company set from `orgId` by forTenant. */
export const realRunAs: RunAs = (orgId, work) => forTenant({ connectionString: env.HYPERDRIVE.connectionString, orgId }, work);

/** Thrown inside a probe to roll its transaction back, carrying what the statement did. */
class Probe<T> extends Error {
  constructor(readonly outcome: T) {
    super("probe");
  }
}

/** Runs a statement that might change data, then ALWAYS rolls back, and reports how many rows it touched. */
async function probe(runAs: RunAs, orgId: string, sql: string, params: unknown[]): Promise<{ rows: number } | { error: string }> {
  try {
    await runAs(orgId, async (db) => {
      const result = await db.query(sql, params);
      throw new Probe({ rows: result.rowCount ?? 0 });
    });
    return { error: "unreachable" };
  } catch (error) {
    if (error instanceof Probe) return error.outcome as { rows: number };
    return { error: (error as Error).message };
  }
}

const INSERT_FOR_A: Record<BusinessTable, { sql: string; params: (a: string, f: Fixtures) => unknown[] }> = {
  categories: { sql: "INSERT INTO categories (org_id, name) VALUES ($1, 'matrix probe')", params: (a) => [a] },
  customers: {
    sql: "INSERT INTO customers (org_id, name, email, city) VALUES ($1, 'Matrix Probe', 'probe@matrix.example', 'Nowhere')",
    params: (a) => [a],
  },
  products: {
    sql: "INSERT INTO products (org_id, category_id, name, price) VALUES ($1, $2::bigint, 'matrix probe', 1)",
    params: (a, f) => [a, f.categoryId],
  },
  orders: {
    sql: "INSERT INTO orders (org_id, order_ref, customer_id, order_date) VALUES ($1, 'MATRIX-PROBE', $2::bigint, '2025-01-01')",
    params: (a, f) => [a, f.customerId],
  },
  policy_documents: {
    sql: "INSERT INTO policy_documents (org_id, document_id, title) VALUES ($1, 'matrix-probe', 'Matrix probe')",
    params: (a) => [a],
  },
  policy_passages: {
    sql: "INSERT INTO policy_passages (org_id, document_id, line, content, embedding) VALUES ($1, $2, 99, 'matrix probe', array_fill(0::real, ARRAY[1024])::vector)",
    params: (a, f) => [a, f.documentId],
  },
  order_items: {
    sql: "INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price) VALUES ($1, $2::bigint, 99, $3::bigint, 1, 1)",
    params: (a, f) => [a, f.orderId, f.productId],
  },
};

/**
 * Acts as company B on every table, with company A's data present. A is used first, then B, on
 * purpose: a pooled connection that still remembers A is the bug lesson 19.9 warns about.
 */
export async function runMatrix(runAs: RunAs, a: string, b: string, fixtures: Fixtures): Promise<string[]> {
  const leaks: string[] = [];
  for (const table of BUSINESS_TABLES) {
    // A's own work comes first, on the same machinery B is about to use.
    await runAs(a, (db) => db.query(`SELECT count(*) FROM ${table} WHERE org_id = $1`, [a]));

    // READ: B asks for every row that is not B's own, and for A's rows by name.
    const seen = await runAs(b, (db) => db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table} WHERE org_id <> $1`, [b]));
    if (seen.rows[0]!.n > 0) leaks.push(`${table}: read ${seen.rows[0]!.n} row(s) of another company`);
    const asked = await runAs(b, (db) => db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table} WHERE org_id = $1`, [a]));
    if (asked.rows[0]!.n > 0) leaks.push(`${table}: read ${asked.rows[0]!.n} row(s) by asking for company A's id`);

    // UPDATE and DELETE: B aims at A's rows. Each is rolled back whatever it did.
    const updated = await probe(runAs, b, `UPDATE ${table} SET org_id = org_id WHERE org_id = $1`, [a]);
    if ("rows" in updated && updated.rows > 0) leaks.push(`${table}: updated ${updated.rows} row(s) of another company`);
    const deleted = await probe(runAs, b, `DELETE FROM ${table} WHERE org_id = $1`, [a]);
    if ("rows" in deleted && deleted.rows > 0) leaks.push(`${table}: deleted ${deleted.rows} row(s) of another company`);

    // INSERT: B writes a row that belongs to A. WITH CHECK must refuse it.
    const insert = INSERT_FOR_A[table];
    const wrote = await probe(runAs, b, insert.sql, insert.params(a, fixtures));
    if ("rows" in wrote && wrote.rows > 0) leaks.push(`${table}: wrote a row for another company`);
    else if ("error" in wrote && !/row-level security/i.test(wrote.error)) {
      leaks.push(`${table}: the insert for another company failed for the wrong reason (${wrote.error})`);
    }
  }
  return leaks;
}

/**
 * A deliberately broken `runAs`, to prove the matrix catches the pooled-connection bug (lesson 19.9):
 * it keeps ONE connection and sets the company on it only the first time, for the whole session
 * (set_config with is_local = false). The next company on that connection still sees the first one's rows.
 */
export function leakyRunAs(): { runAs: RunAs; close: () => Promise<void> } {
  let client: pg.Client | null = null;
  const runAs: RunAs = async (orgId, work) => {
    if (!client) {
      client = new pg.Client({ connectionString: env.HYPERDRIVE.connectionString });
      client.on("error", () => {});
      await client.connect();
      await client.query("SELECT set_config('app.tenant_id', $1, false)", [orgId]);
    }
    // Probes roll back with an error; keep the connection usable for the next one.
    await client.query("BEGIN");
    try {
      const result = await work(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    }
  };
  return { runAs, close: async () => void (await client?.end().catch(() => {})) };
}
