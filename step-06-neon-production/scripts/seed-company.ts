import pg from "pg";
import { seedCompany } from "./seed-lib";

/**
 * Copies the demo company's sales data (org_demo) into one real company, so the
 * person who signs in sees it.
 *
 * Usage:  npm run db:seed -- <orgId> [dev|deploy]
 * The orgId is the company's id in the sign-in database (D1), for example
 *   npx wrangler d1 execute AUTH_DB --remote --command "SELECT id, name FROM organization"
 * It connects as the OWNER role and sets the company inside the transaction, like the Worker does.
 */
const orgId = process.argv[2];
const target = process.argv[3] ?? "dev";
const variable = { dev: "OWNER_DEV_URL", deploy: "OWNER_DEPLOY_URL", test: "OWNER_TEST_URL" }[target];
if (!orgId || !variable) {
  console.error("Usage: npm run db:seed -- <orgId> [dev|deploy]");
  process.exit(1);
}
const connectionString = process.env[variable];
if (!connectionString) {
  console.error(`${variable} is not set. Add it to .dev.vars.`);
  process.exit(1);
}

const client = new pg.Client({ connectionString });
client.on("error", (error) => console.error("postgres connection error", error));
await client.connect();
try {
  await client.query("BEGIN");
  const counts = await seedCompany(client, orgId);
  await client.query("COMMIT");
  console.log(`Seeded ${orgId} on the ${target} branch:`, counts);
} catch (error) {
  await client.query("ROLLBACK");
  console.error((error as Error).message);
  process.exitCode = 1;
} finally {
  await client.end();
}
