import { applyMigrations, resetDatabase } from "../scripts/migrate-lib";
import { databaseUrl, TENANT_DATABASES } from "../scripts/tenant-databases";

/**
 * Runs once in Node before the tests: empty the test branch's databases (the shared one and each dedicated
 * company's) and build the schema in each from the migration files, as the OWNER role, then give the connector
 * role its password (what `npm run db:migrate:all -- test` does).
 */
export default async function setup() {
  const url = process.env.OWNER_TEST_URL;
  if (!url) throw new Error("OWNER_TEST_URL is not set.");
  for (const db of TENANT_DATABASES) {
    const target = databaseUrl(url, db.database);
    await resetDatabase(target);
    await applyMigrations(target, () => {}, process.env.CONNECTOR_PASSWORD);
  }
}
