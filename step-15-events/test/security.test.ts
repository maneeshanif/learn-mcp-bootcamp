import { env } from "cloudflare:workers";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { forTenant } from "../src/db";
import { callTool, ensureSchema, ownerAs, ownerRaw, persona, seedCompany, textOf } from "./helpers";
import { BUSINESS_TABLES, leakyRunAs, realRunAs, runMatrix, type Fixtures } from "./matrix";
import { businessQueries, queryProblems } from "./query-check";

// Row-level security, the connector role and the planted-bug checks, against the real Neon test branch.

let alice: Awaited<ReturnType<typeof persona>>;
let bob: Awaited<ReturnType<typeof persona>>;
let fixtures: Fixtures;

/** Opens a plain connection as the CONNECTOR (through Hyperdrive) with NO company set. */
async function connectorRaw<T>(work: (db: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: env.HYPERDRIVE.connectionString });
  client.on("error", () => {});
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end().catch(() => {});
  }
}

beforeAll(async () => {
  await ensureSchema();
  alice = await persona("alice");
  bob = await persona("bob");
  await seedCompany(alice.orgId);
  await seedCompany(bob.orgId);
  // Each company also has something only it owns, so a leak can be told apart from the shared sample data.
  await ownerAs(alice.orgId, (db) =>
    db.query("INSERT INTO customers (org_id, name, email, city) SELECT $1, 'Alice Only Traders', 'a@alice.example', 'Karachi' WHERE NOT EXISTS (SELECT 1 FROM customers WHERE org_id = $1 AND email = 'a@alice.example')", [alice.orgId]),
  );
  await ownerAs(bob.orgId, (db) =>
    db.query("INSERT INTO customers (org_id, name, email, city) SELECT $1, 'Bob Only Traders', 'b@bob.example', 'Lahore' WHERE NOT EXISTS (SELECT 1 FROM customers WHERE org_id = $1 AND email = 'b@bob.example')", [bob.orgId]),
  );
  // Each company has a policy document and a passage of its own (step 8), so a leak of policy rows can be seen.
  for (const who of [alice, bob]) {
    await ownerAs(who.orgId, async (db) => {
      await db.query("INSERT INTO policy_documents (org_id, document_id, title) VALUES ($1, 'sec-policy', 'Security test policy') ON CONFLICT DO NOTHING", [who.orgId]);
      await db.query(
        "INSERT INTO policy_passages (org_id, document_id, line, content, embedding) VALUES ($1, 'sec-policy', 3, 'A rule only this company has.', array_fill(0::real, ARRAY[1024])::vector) ON CONFLICT DO NOTHING",
        [who.orgId],
      );
    });
  }
  fixtures = await ownerAs(alice.orgId, async (db) => {
    const r = await db.query(
      `SELECT (SELECT category_id FROM categories WHERE org_id = $1 LIMIT 1)::text AS "categoryId",
              (SELECT product_id  FROM products   WHERE org_id = $1 LIMIT 1)::text AS "productId",
              (SELECT customer_id FROM customers  WHERE org_id = $1 LIMIT 1)::text AS "customerId",
              (SELECT order_id    FROM orders     WHERE org_id = $1 LIMIT 1)::text AS "orderId",
              'sec-policy' AS "documentId"`,
      [alice.orgId],
    );
    return r.rows[0] as Fixtures;
  });
});

describe("the connector role is least privilege (book lesson 19.10)", () => {
  it("has no BYPASSRLS, is not a superuser and cannot create roles or databases", async () => {
    const role = await ownerRaw(async (db) => (await db.query("SELECT * FROM pg_roles WHERE rolname = 'stockroom_app'")).rows[0]);
    expect(role).toBeDefined();
    expect(role.rolbypassrls).toBe(false);
    expect(role.rolsuper).toBe(false);
    expect(role.rolcreaterole).toBe(false);
    expect(role.rolcreatedb).toBe(false);
    // It really is the role the Worker connects as.
    const who = await connectorRaw(async (db) => (await db.query("SELECT current_user AS u")).rows[0]!.u);
    expect(who).toBe("stockroom_app");
  });

  it("cannot change the schema", async () => {
    await connectorRaw(async (db) => {
      await expect(db.query("CREATE TABLE sneaky (id int)")).rejects.toThrow(/permission denied/i);
      await expect(db.query("ALTER TABLE orders ADD COLUMN sneaky int")).rejects.toThrow(/must be owner/i);
      await expect(db.query("DROP TABLE order_items")).rejects.toThrow(/must be owner/i);
      await expect(db.query("ALTER TABLE orders DISABLE ROW LEVEL SECURITY")).rejects.toThrow(/must be owner/i);
      await expect(db.query("DROP POLICY tenant_isolation ON orders")).rejects.toThrow(/must be owner/i);
    });
  });

  it("cannot read the migration bookkeeping, and neither role may TRUNCATE a business table", async () => {
    await connectorRaw(async (db) => {
      await expect(db.query("SELECT * FROM schema_migrations")).rejects.toThrow(/permission denied/i);
      await expect(db.query("TRUNCATE orders CASCADE")).rejects.toThrow(/permission denied/i);
    });
    // Row-level security does not apply to TRUNCATE, so the only protection is not having the right.
    const grants = await ownerRaw(async (db) =>
      (
        await db.query(
          `SELECT t AS "table",
                  has_table_privilege('stockroom_app', 'public.' || t, 'TRUNCATE') AS connector,
                  has_table_privilege(current_user,    'public.' || t, 'TRUNCATE') AS owner
             FROM unnest($1::text[]) AS t`,
          [[...BUSINESS_TABLES]],
        )
      ).rows,
    );
    for (const g of grants) {
      expect(g.connector, `connector may TRUNCATE ${g.table}`).toBe(false);
      expect(g.owner, `owner may TRUNCATE ${g.table}`).toBe(false);
    }
  });

  it("can reach no SECURITY DEFINER function, no materialized view and no view that skips the policies", async () => {
    const found = await ownerRaw(async (db) => ({
      definers: (
        await db.query(
          `SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE p.prosecdef AND n.nspname IN ('public', 'staging')`,
        )
      ).rows,
      matviews: (await db.query(`SELECT matviewname FROM pg_matviews WHERE schemaname IN ('public', 'staging')`)).rows,
      // A view runs with its OWNER's rights unless it is security_invoker, so it would read past the policies.
      views: (
        await db.query(
          `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE c.relkind = 'v' AND n.nspname IN ('public', 'staging')
              AND NOT coalesce('security_invoker=true' = ANY (c.reloptions), false)`,
        )
      ).rows,
    }));
    expect(found.definers).toEqual([]);
    expect(found.matviews).toEqual([]);
    expect(found.views).toEqual([]);
  });
});

describe("row-level security is forced on every business table", () => {
  it("is enabled, forced, and has a policy with USING and WITH CHECK on the company", async () => {
    const tables = await ownerRaw(async (db) =>
      (
        await db.query(
          `SELECT c.relname AS "table", c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced,
                  (SELECT count(*)::int FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = c.relname) AS policies
             FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname <> 'schema_migrations' ORDER BY 1`,
        )
      ).rows,
    );
    // Every table in the public schema (except the migration bookkeeping, which the connector cannot touch) is a business table: a new one without row-level security fails here.
    expect(tables.map((t) => t.table)).toEqual([...BUSINESS_TABLES, "company_settings", "event_deliveries", "event_settings", "events", "import_rows", "imports", "reports"].sort());
    for (const t of tables) {
      expect(t.enabled, `${t.table} ENABLE`).toBe(true);
      expect(t.forced, `${t.table} FORCE`).toBe(true);
      expect(t.policies, `${t.table} policies`).toBeGreaterThan(0);
    }
    const policies = await ownerRaw(async (db) => (await db.query("SELECT tablename, roles, qual, with_check FROM pg_policies WHERE schemaname = 'public'")).rows);
    for (const p of policies) {
      expect(p.qual, `${p.tablename} USING`).toContain("app.tenant_id");
      // The WITH CHECK is written out and checks the company: `true` would let a company write rows for another.
      expect(p.with_check, `${p.tablename} WITH CHECK`).toContain("app.tenant_id");
      expect(String(p.roles), `${p.tablename} applies to all roles`).toBe("{public}");
    }
  });

  it("fails closed: with no company set, a query sees no rows, and a company that owns nothing sees none", async () => {
    await connectorRaw(async (db) => {
      for (const table of BUSINESS_TABLES) {
        expect((await db.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0]!.n, `${table} with no company`).toBe(0);
      }
    });
    for (const table of BUSINESS_TABLES) {
      const n = await forTenant({ connectionString: env.HYPERDRIVE.connectionString, orgId: "org_nobody" }, async (db) => (await db.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0]!.n);
      expect(n, `${table} for a company with no data`).toBe(0);
    }
  });

  it("does not leave the company set after the transaction (it is per transaction, not per connection)", async () => {
    await connectorRaw(async (db) => {
      await db.query("BEGIN");
      await db.query("SELECT set_config('app.tenant_id', $1, true)", [alice.orgId]);
      expect((await db.query("SELECT count(*)::int AS n FROM orders")).rows[0]!.n).toBeGreaterThan(0);
      await db.query("COMMIT");
      // Same connection, next statement: the company is gone, so the table looks empty again.
      expect((await db.query("SELECT count(*)::int AS n FROM orders")).rows[0]!.n).toBe(0);
    });
  });
});

describe("the data matrix (lesson 19.12)", () => {
  it("finds nothing of another company's, in either direction, on every table", async () => {
    expect(await runMatrix(realRunAs, alice.orgId, bob.orgId, fixtures)).toEqual([]);
    expect(await runMatrix(realRunAs, bob.orgId, alice.orgId, fixtures)).toEqual([]);
  }, 400_000);

  it("finds nothing of another company's through any tool", async () => {
    // Bob must never see anything that is only Alice's, through any route a model can take.
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await callTool(bob.token, "list_orders", { limit: 50, ...(cursor ? { cursor } : {}) });
      seen.push(textOf(page));
      cursor = page.structuredContent!.next_cursor ?? undefined;
    } while (cursor);
    seen.push(JSON.stringify((await callTool(bob.token, "get_sales_summary", { group_by: "customer", limit: 50 })).structuredContent));
    for (const question of ["customers_without_orders", "best_customers", "top_products"]) {
      seen.push(JSON.stringify((await callTool(bob.token, "answer_business_question", { question, limit: 20 })).structuredContent));
    }
    seen.push(JSON.stringify((await callTool(bob.token, "compare_designs", { question: "best_customers" })).structuredContent));
    const everything = seen.join("\n");
    expect(everything).not.toContain("Alice Only Traders");
    expect(everything).toContain("Karachi Foods");
    // And the other way round: Alice sees her own marker and not Bob's.
    const alices = JSON.stringify((await callTool(alice.token, "answer_business_question", { question: "customers_without_orders" })).structuredContent);
    expect(alices).toContain("Alice Only Traders");
    expect(alices).not.toContain("Bob Only Traders");
  });

  describe("planted bugs: the matrix must catch each one", () => {
    it("catches a policy whose WITH CHECK is true (a company can write rows for another)", async () => {
      try {
        await ownerRaw((db) => db.query("ALTER POLICY tenant_isolation ON orders WITH CHECK (true)"));
        const leaks = await runMatrix(realRunAs, alice.orgId, bob.orgId, fixtures);
        expect(leaks).toContain("orders: wrote a row for another company");
      } finally {
        // Always put the real policy back, even if the assertion above failed.
        await ownerRaw((db) => db.query("ALTER POLICY tenant_isolation ON orders WITH CHECK (org_id = current_setting('app.tenant_id', true))"));
      }
      expect(await runMatrix(realRunAs, alice.orgId, bob.orgId, fixtures)).toEqual([]);
    }, 600_000);

    it("catches a query that runs outside forTenant on a connection that remembers the last company", async () => {
      const bug = leakyRunAs();
      try {
        const leaks = await runMatrix(bug.runAs, alice.orgId, bob.orgId, fixtures);
        expect(leaks.length).toBeGreaterThan(0);
        expect(leaks.some((l) => l.startsWith("orders: read"))).toBe(true);
      } finally {
        await bug.close();
      }
    }, 300_000);

    it("does NOT catch a tool query with no org_id in its WHERE clause, because row-level security still hides the rows", async () => {
      // A buggy query: it forgot `WHERE org_id = $1`.
      const buggy = "SELECT order_ref FROM orders ORDER BY order_ref";
      const asBob = await forTenant({ connectionString: env.HYPERDRIVE.connectionString, orgId: bob.orgId }, (db) => db.query<{ order_ref: string }>(buggy));
      const ownRefs = await ownerAs(bob.orgId, (db) => db.query<{ order_ref: string }>("SELECT order_ref FROM orders WHERE org_id = $1 ORDER BY order_ref", [bob.orgId]));
      // The database kept the rows apart for us, so the answer is right and the matrix has nothing to report.
      expect(asBob.rows).toEqual(ownRefs.rows);
      expect(await runMatrix(realRunAs, alice.orgId, bob.orgId, fixtures)).toEqual([]);
    }, 300_000);
  });
});

describe("the check of the queries themselves (what the matrix cannot see)", () => {
  it("passes for every query the tools run: each filters by company on its own", async () => {
    expect(await queryProblems(businessQueries(bob.orgId), bob.orgId)).toEqual([]);
  }, 300_000);

  it("catches the planted query with no org_id in its WHERE clause (and a query that filters by company only because row-level security does)", async () => {
    const planted = [
      { name: "planted:no_company_filter", sql: "SELECT order_ref FROM orders ORDER BY order_ref", params: [] },
      // The text says org_id = $1, so a search of the SQL is fooled; only running it without row-level security shows it filters nothing.
      { name: "planted:filter_that_filters_nothing", sql: "SELECT order_ref FROM orders WHERE org_id = $1 OR $1::text IS NOT NULL", params: [bob.orgId] },
    ];
    const problems = await queryProblems(planted, bob.orgId);
    expect(problems.some((p) => p.startsWith("planted:no_company_filter"))).toBe(true);
    expect(problems.some((p) => p.startsWith("planted:filter_that_filters_nothing"))).toBe(true);
  });
});

afterAll(async () => {
  // The planted-bug tests restore what they changed; double-check the policy is the real one.
  const check = await ownerRaw(async (db) => (await db.query("SELECT with_check FROM pg_policies WHERE tablename = 'orders'")).rows[0]!.with_check);
  expect(check).toContain("app.tenant_id");
});
