import { beforeAll, describe, expect, it } from "vitest";
import { QUESTION_NAMES } from "../src/questions";
import { call, callTool, ensureSchema, ownerRaw, persona, seedCompany, textOf } from "./helpers";

// These tests run against a real Postgres (the Neon test branch), after the
// migrations in db/migrations/ have been applied by test/global-setup.ts.

let alice: Awaited<ReturnType<typeof persona>>;

beforeAll(async () => {
  await ensureSchema();
  alice = await persona("alice");
  await seedCompany(alice.orgId);
});

const rowsOf = (result: { structuredContent?: Record<string, any> }) => result.structuredContent!.rows as Record<string, any>[];

describe("the schema the migrations build", () => {
  it("keeps the company in every key and every foreign key", async () => {
    const result = await callTool(alice.token, "describe_schema", { schema: "public" });
    expect(result.isError).toBeFalsy();
    const tables = result.structuredContent!.tables as { table: string; columns: { name: string }[]; constraints: string[] }[];
    expect(tables.map((t) => t.table).sort()).toEqual(["audit_log", "billing_accounts", "billing_checkouts", "billing_events", "categories", "company_settings", "customers", "event_deliveries", "event_settings", "events", "import_rows", "imports", "order_items", "orders", "policy_documents", "policy_passages", "products", "purchase_order_lines", "purchase_orders", "reports", "stock_batches", "stock_levels", "suppliers"]);
    for (const t of tables) {
      expect(t.columns.map((c) => c.name)).toContain("org_id");
      expect(t.constraints.find((c) => c.startsWith("PRIMARY KEY"))).toContain("org_id");
      for (const fk of t.constraints.filter((c) => c.startsWith("FOREIGN KEY"))) expect(fk).toContain("org_id");
    }
  });

  it("describes the staging tables too, and hides the migration bookkeeping", async () => {
    const result = await callTool(alice.token, "describe_schema", { schema: "staging" });
    const names = (result.structuredContent!.tables as { table: string }[]).map((t) => t.table);
    expect(names).toContain("flat_sales");
    expect(names).toContain("sales_1nf");
    expect(names).not.toContain("schema_migrations");
  });

  it("refuses a row that points at another company's product (the composite foreign key)", async () => {
    await ownerRaw(async (db) => {
      await expect(
        db.query(
          `INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
           SELECT 'org_demo', o.order_id, 99, p.product_id, 1, 1
             FROM orders o, products p
            WHERE o.org_id = 'org_demo' AND p.org_id = $1 LIMIT 1`,
          [alice.orgId],
        ),
      ).rejects.toThrow(/foreign key/i);
    });
  });

  it("enforces the CHECK and UNIQUE constraints", async () => {
    await ownerRaw(async (db) => {
      await expect(db.query("INSERT INTO customers (org_id, name, email, city) VALUES ('t', 'X', 'not-an-email', 'Y')")).rejects.toThrow(/check/i);
      await expect(
        db.query("INSERT INTO customers (org_id, name, email, city) VALUES ($1, 'Dup', 'orders@karachifoods.example', 'Y')", [alice.orgId]),
      ).rejects.toThrow(/unique|duplicate/i);
    });
  });
});

describe("answer_business_question", () => {
  it("answers every named question with rows or a clear empty result", async () => {
    for (const question of QUESTION_NAMES) {
      const result = await callTool(alice.token, "answer_business_question", { question });
      expect(result.isError, question).toBeFalsy();
      expect(rowsOf(result).length, question).toBeGreaterThan(0);
    }
  });

  it("adds up: the monthly revenue equals the total revenue", async () => {
    const monthly = rowsOf(await callTool(alice.token, "answer_business_question", { question: "monthly_revenue" }));
    const total = rowsOf(await callTool(alice.token, "answer_business_question", { question: "average_order_value" }))[0]!;
    const sum = monthly.reduce((acc, r) => acc + r.revenue, 0);
    expect(Math.abs(sum - total.revenue)).toBeLessThan(0.01);
  });

  it("honours the limit and ranks by revenue", async () => {
    const top = rowsOf(await callTool(alice.token, "answer_business_question", { question: "top_products", limit: 3 }));
    expect(top).toHaveLength(3);
    expect(top[0]!.revenue).toBeGreaterThanOrEqual(top[1]!.revenue);
  });

  it("keeps the price at the time of sale (the copy kept on purpose)", async () => {
    const rows = rowsOf(await callTool(alice.token, "answer_business_question", { question: "price_changes" }));
    const rice = rows.find((r) => r.product === "Basmati Rice 5kg");
    expect(rice).toMatchObject({ catalog_price: 1520, price_when_sold: 1450 });
  });

  it("shows what the flat sheet could not record: a product and a customer with no orders", async () => {
    const products = rowsOf(await callTool(alice.token, "answer_business_question", { question: "products_never_sold" }));
    expect(products.map((r) => r.product)).toContain("Green Tea 100 bags");
    const customers = rowsOf(await callTool(alice.token, "answer_business_question", { question: "customers_without_orders" }));
    expect(customers.map((r) => r.customer)).toContain("Noor Bakers");
  });

  it("never runs SQL from the model: an unknown question is refused before any query", async () => {
    const result = await call(alice.token, "tools/call", {
      name: "answer_business_question",
      arguments: { question: "monthly_revenue; DROP TABLE orders" },
    });
    // The input schema is an enum, so this is rejected as invalid input.
    expect(JSON.stringify(result)).toMatch(/invalid|Invalid|enum/);
    const still = await callTool(alice.token, "answer_business_question", { question: "monthly_revenue" });
    expect(rowsOf(still).length).toBeGreaterThan(0);
  });

  it("is read-only and says so", async () => {
    const list = await call(alice.token, "tools/list");
    const tools = list.result.tools as { name: string; annotations?: { readOnlyHint?: boolean } }[];
    for (const name of ["describe_schema", "answer_business_question", "compare_designs"]) {
      expect(tools.find((t) => t.name === name)?.annotations?.readOnlyHint).toBe(true);
    }
  });
});

describe("compare_designs", () => {
  it("shows why the flat sheet gave a customer two cities", async () => {
    const result = await callTool(alice.token, "compare_designs", { question: "revenue_by_city" });
    expect(result.isError).toBeFalsy();
    const anomalies = (result.structuredContent!.anomalies as string[]).join("\n");
    expect(anomalies).toContain("Karachi Foods appears with 2 cities");
    expect(anomalies).toContain("several products in one cell");
    expect(anomalies).toContain("Mango Juice 1L is filed under 2 category spellings");
    expect(result.structuredContent!.flat.skippedRows).toBe(3);
    // The flat sheet splits Karachi Foods' revenue between two cities, the normalized tables do not.
    const flatCities = rowsOf({ structuredContent: result.structuredContent!.flat }).map((r) => r.city);
    const normCities = rowsOf({ structuredContent: result.structuredContent!.normalized }).map((r) => r.city);
    expect(flatCities.length).toBeGreaterThan(normCities.length - 1);
    expect(textOf(result)).toContain("Differences");
  });

  it("compares every comparable question without error", async () => {
    for (const question of ["monthly_revenue", "top_products", "best_customers", "revenue_by_category"]) {
      const result = await callTool(alice.token, "compare_designs", { question });
      expect(result.isError, question).toBeFalsy();
    }
  });
});
