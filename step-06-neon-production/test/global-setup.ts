import { applyMigrations, resetDatabase } from "../scripts/migrate-lib";

/**
 * Runs once in Node before the tests: empty the test branch and build the schema from the migration
 * files, as the OWNER role, then give the connector role its password (what `npm run db:migrate` does).
 */
export default async function setup() {
  const url = process.env.OWNER_TEST_URL;
  if (!url) throw new Error("OWNER_TEST_URL is not set.");
  await resetDatabase(url);
  await applyMigrations(url, () => {}, process.env.CONNECTOR_PASSWORD);
}
