import { applyMigrations } from "./migrate-lib";
import { databaseUrl, TENANT_DATABASES } from "./tenant-databases";

/**
 * Applies the numbered migrations in db/migrations/ to EVERY tenant database of one Neon branch: the shared
 * database and each dedicated company's database. A schema change must reach all of them, or a company on
 * a dedicated database breaks on the next deploy.
 *
 * Usage:
 *   npm run db:migrate:all            # the dev branch (OWNER_DEV_URL in .dev.vars)
 *   npm run db:migrate:all -- deploy  # the live branch (OWNER_DEPLOY_URL)
 *   npm run db:migrate:all -- test    # the test branch (OWNER_TEST_URL)
 *   npm run db:migrate:all -- staging | production   # step 18: OWNER_STAGING_URL / OWNER_PRODUCTION_URL
 *
 * It connects as the OWNER role (only the owner may change the schema) and never prints a connection string.
 */
const target = process.argv[2] ?? "dev";
const variable = { dev: "OWNER_DEV_URL", deploy: "OWNER_DEPLOY_URL", test: "OWNER_TEST_URL", staging: "OWNER_STAGING_URL", production: "OWNER_PRODUCTION_URL" }[target];
if (!variable) {
  console.error(`Unknown target "${target}". Use dev, test, staging or production (deploy is the old name of production).`);
  process.exit(1);
}
const ownerUrl = process.env[variable];
if (!ownerUrl) {
  console.error(`${variable} is not set. Add it to .dev.vars (see .dev.vars.example).`);
  process.exit(1);
}
let failed = 0;
for (const db of TENANT_DATABASES) {
  console.log(`--- ${db.name} database (${target}) ---`);
  try {
    const applied = await applyMigrations(databaseUrl(ownerUrl, db.database), console.log, process.env.CONNECTOR_PASSWORD);
    console.log(applied.length ? `Applied ${applied.length} migration(s).` : "Up to date.");
  } catch (error) {
    failed++;
    console.error(`FAILED on the ${db.name} database: ${(error as Error).message}`);
  }
}
if (failed) {
  console.error(`${failed} database(s) failed. Fix the problem and run the command again: finished migrations are skipped.`);
  process.exit(1);
}
