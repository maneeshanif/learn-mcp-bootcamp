import { applyMigrations } from "./migrate-lib";

/**
 * Usage:
 *   npm run db:migrate            # the dev branch (DATABASE_URL in .dev.vars)
 *   npm run db:migrate -- deploy  # the live branch (DEPLOY_DATABASE_URL in .dev.vars)
 *   npm run db:migrate -- test    # the test branch (TEST_DATABASE_URL in .dev.vars)
 *
 * The connection strings come from .dev.vars (git-ignored), loaded by
 * `tsx --env-file=.dev.vars`. They are never printed.
 */
const target = process.argv[2] ?? "dev";
const variable = { dev: "DATABASE_URL", deploy: "DEPLOY_DATABASE_URL", test: "TEST_DATABASE_URL" }[target];
if (!variable) {
  console.error(`Unknown target "${target}". Use dev, deploy or test.`);
  process.exit(1);
}
const connectionString = process.env[variable];
if (!connectionString) {
  console.error(`${variable} is not set. Add it to .dev.vars (see .dev.vars.example).`);
  process.exit(1);
}
const applied = await applyMigrations(connectionString);
console.log(applied.length ? `Applied ${applied.length} migration(s) to the ${target} branch.` : `The ${target} branch is up to date.`);
