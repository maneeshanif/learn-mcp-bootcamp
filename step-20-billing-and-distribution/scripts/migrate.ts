import { applyMigrations } from "./migrate-lib";

/**
 * Usage:
 *   npm run db:migrate            # the dev branch (OWNER_DEV_URL in .dev.vars)
 *   npm run db:migrate -- deploy  # the live branch (OWNER_DEPLOY_URL in .dev.vars)
 *   npm run db:migrate -- test    # the test branch (OWNER_TEST_URL in .dev.vars)
 *
 * It connects as the OWNER role, because only the owner may change the schema. The
 * connection strings come from .dev.vars (git-ignored), loaded by `tsx --env-file=.dev.vars`,
 * and are never printed.
 */
const target = process.argv[2] ?? "dev";
const variable = { dev: "OWNER_DEV_URL", deploy: "OWNER_DEPLOY_URL", test: "OWNER_TEST_URL", staging: "OWNER_STAGING_URL", production: "OWNER_PRODUCTION_URL" }[target];
if (!variable) {
  console.error(`Unknown target "${target}". Use dev, deploy or test.`);
  process.exit(1);
}
const connectionString = process.env[variable];
if (!connectionString) {
  console.error(`${variable} is not set. Add it to .dev.vars (see .dev.vars.example).`);
  process.exit(1);
}
const applied = await applyMigrations(connectionString, console.log, process.env.CONNECTOR_PASSWORD);
console.log(applied.length ? `Applied ${applied.length} migration(s) to the ${target} branch.` : `The ${target} branch is up to date.`);
