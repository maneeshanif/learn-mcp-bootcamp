/**
 * Writes Better Auth's SQL schema for the plugins in src/auth.ts to
 * migrations/0001_better_auth.sql. This is what `npx auth generate` does; we
 * call Better Auth's own migration compiler directly because the CLI cannot
 * load a config that needs a Worker binding.
 *
 * It reads a LOCAL empty D1 (from wrangler's getPlatformProxy), so the output
 * is the full schema. Run:  npm run auth:generate
 * Then apply it with:       npx wrangler d1 migrations apply AUTH_DB --remote
 */
import { writeFileSync } from "node:fs";
import { getMigrations } from "better-auth/db/migration";
import { getPlatformProxy } from "wrangler";
import { createAuth } from "../src/auth";

const { env } = await getPlatformProxy<Env>();
const auth = createAuth({
  AUTH_DB: env.AUTH_DB,
  BETTER_AUTH_SECRET: "generate-only-not-a-real-secret-0123456789",
  BETTER_AUTH_URL: "http://localhost:8787",
});

const { compileMigrations } = await getMigrations(auth.options);
const sql = await compileMigrations();
writeFileSync("migrations/0001_better_auth.sql", sql.endsWith("\n") ? sql : sql + "\n");
console.log(`Wrote migrations/0001_better_auth.sql (${sql.split("\n").length} lines)`);
// Exit directly: Better Auth finishes a background init that would otherwise touch the disposed proxy.
process.exit(0);
