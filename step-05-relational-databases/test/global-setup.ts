import { applyMigrations, resetDatabase } from "../scripts/migrate-lib";

/** Runs once in Node before the tests: empty the test branch and build the schema from the migration files. */
export default async function setup() {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error("TEST_DATABASE_URL is not set.");
  await resetDatabase(url);
  await applyMigrations(url, () => {});
}
