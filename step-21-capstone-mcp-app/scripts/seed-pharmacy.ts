import pg from "pg";
import { seedPharmacy } from "./seed-pharmacy-lib";
import { databaseUrl, TENANT_DATABASES } from "./tenant-databases";

/**
 * Loads the sample medical store (distributors, medicines, stock levels and batches with expiry dates) into one company,
 * so the client demo in CLIENT.md has realistic data. All of it is made up (see scripts/seed-pharmacy-lib.ts).
 *
 * Usage:  npm run db:seed:pharmacy -- <orgId> [dev|deploy|staging|production] [binding]
 * Find the orgId with:  npx wrangler d1 execute AUTH_DB --remote --command "SELECT id, name FROM organization"
 * Use a NEW company for the demo (one with no suppliers yet); the script refuses a company that already has suppliers.
 */
const orgId = process.argv[2];
const target = process.argv[3] ?? "dev";
const binding = process.argv[4] ?? "HYPERDRIVE";
const dedicated = TENANT_DATABASES.find((d) => d.binding === binding);
const variable = { dev: "OWNER_DEV_URL", deploy: "OWNER_DEPLOY_URL", test: "OWNER_TEST_URL", staging: "OWNER_STAGING_URL", production: "OWNER_PRODUCTION_URL" }[target];
if (!orgId || !variable || !dedicated) {
  console.error("Usage: npm run db:seed:pharmacy -- <orgId> [dev|deploy|staging|production] [binding]");
  process.exit(1);
}
const ownerUrl = process.env[variable];
if (!ownerUrl) {
  console.error(`${variable} is not set. Add it to .dev.vars.`);
  process.exit(1);
}

const client = new pg.Client({ connectionString: databaseUrl(ownerUrl, dedicated.database) });
client.on("error", (error) => console.error("postgres connection error", error));
await client.connect();
try {
  await client.query("BEGIN");
  const counts = await seedPharmacy(client, orgId);
  await client.query("COMMIT");
  console.log(`Loaded the sample medical store into ${orgId} on the ${target} branch:`, counts);
} catch (error) {
  await client.query("ROLLBACK");
  console.error((error as Error).message);
  process.exitCode = 1;
} finally {
  await client.end();
}
