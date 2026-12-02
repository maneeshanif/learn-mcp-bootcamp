import { readFile } from "node:fs/promises";
import path from "node:path";
import pg from "pg";
import { splitStatements } from "./sql-statements";

/**
 * Copies the demo company's sales data (org_demo) into one real company, so the
 * person who signs in sees it.
 *
 * Usage:  npm run db:seed -- <orgId> [dev|deploy]
 * The orgId is the company's id in the sign-in database (D1), for example
 *   npx wrangler d1 execute AUTH_DB --remote --command "SELECT id, name FROM organization"
 */
const orgId = process.argv[2];
const target = process.argv[3] ?? "dev";
const variable = { dev: "DATABASE_URL", deploy: "DEPLOY_DATABASE_URL", test: "TEST_DATABASE_URL" }[target];
if (!orgId || !variable) {
  console.error("Usage: npm run db:seed -- <orgId> [dev|deploy]");
  process.exit(1);
}
const connectionString = process.env[variable];
if (!connectionString) {
  console.error(`${variable} is not set. Add it to .dev.vars.`);
  process.exit(1);
}

const sql = await readFile(path.resolve(import.meta.dirname, "../db/seed/copy-demo-company.sql"), "utf8");
const client = new pg.Client({ connectionString });
client.on("error", (error) => console.error("postgres connection error", error));
await client.connect();
try {
  await client.query("BEGIN");
  const existing = await client.query("SELECT 1 FROM customers WHERE org_id = $1 LIMIT 1", [orgId]);
  if (existing.rowCount) {
    throw new Error(`Company ${orgId} already has data. Nothing was changed.`);
  }
  const statements = splitStatements(sql);
  for (const statement of statements) await client.query(statement, [orgId]);
  const counts = await client.query(
    `SELECT (SELECT count(*) FROM customers   WHERE org_id = $1) AS customers,
            (SELECT count(*) FROM products    WHERE org_id = $1) AS products,
            (SELECT count(*) FROM orders      WHERE org_id = $1) AS orders,
            (SELECT count(*) FROM order_items WHERE org_id = $1) AS order_items`,
    [orgId],
  );
  await client.query("COMMIT");
  console.log(`Seeded ${orgId} on the ${target} branch:`, counts.rows[0]);
} catch (error) {
  await client.query("ROLLBACK");
  console.error((error as Error).message);
  process.exitCode = 1;
} finally {
  await client.end();
}
