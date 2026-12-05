import { readFileSync, writeFileSync } from "node:fs";
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import { databaseUrl, localHyperdriveEnv } from "./scripts/tenant-databases";

/** Reads KEY=value lines from .dev.vars (git-ignored), if the file exists. */
function devVars(): Record<string, string> {
  try {
    return Object.fromEntries(
      readFileSync(".dev.vars", "utf8")
        .split(/\r?\n/)
        .filter((line) => line.trim() && !line.trim().startsWith("#") && line.includes("="))
        .map((line) => [line.slice(0, line.indexOf("=")).trim(), line.slice(line.indexOf("=") + 1).trim()]),
    );
  } catch {
    return {};
  }
}

// The tests use a REAL Postgres: a Neon branch (step-21-test) that this test run owns.
// test/global-setup.ts wipes it and re-applies the migrations (as the OWNER role) before the tests
// start. A mock cannot catch a wrong SQL statement or a missing row-level security policy.
//
// Two connections, like production:
//   * the Worker under test reaches the branch through the HYPERDRIVE binding as the CONNECTOR role
//     (stockroom_app, no BYPASSRLS), so the tests exercise the same permissions as the deployed Worker;
//   * the tests themselves use the OWNER (OWNER_DATABASE_URL) to set up data and to play the attacker
//     or the planted bug.
const ownerUrl = process.env.OWNER_TEST_URL ?? devVars().OWNER_TEST_URL;
const connectorPassword = process.env.CONNECTOR_PASSWORD ?? devVars().CONNECTOR_PASSWORD;
if (!ownerUrl || !connectorPassword) {
  throw new Error(
    'OWNER_TEST_URL and CONNECTOR_PASSWORD are not set. Create a Neon branch for the tests (for example `neonctl branches create --name step-21-test`) ' +
      'and put its OWNER connection string and a connector password in .dev.vars (see .dev.vars.example), or set them in the environment.',
  );
}
process.env.OWNER_TEST_URL = ownerUrl;
process.env.CONNECTOR_PASSWORD = connectorPassword;
// Wrangler's own switch for local Hyperdrive: connect the binding straight to this database.
// Every Hyperdrive binding (shared, and Acme's dedicated database on the same branch) connects straight to its database.
Object.assign(process.env, localHyperdriveEnv(ownerUrl, connectorPassword));

// Workers AI bindings always reach the network (remoteBindings: false does not stop them), and tests must run offline
// with no Cloudflare login. So the tests use a copy of wrangler.jsonc WITHOUT the AI binding (git-ignored,
// rewritten on every run); the Worker then embeds with the offline test embedder (EMBEDDER=test below).
writeFileSync("wrangler.test.jsonc", readFileSync("wrangler.jsonc", "utf8").replace(/^\s*"ai":.*$/m, ""));

// Runs the tests inside the Workers runtime (workerd), the same runtime the
// deployed Worker uses, with the Worker from wrangler.jsonc as `main`.
export default defineConfig({
  // Every tool call opens a connection to Neon, so give tests room. Test files share one database, so they run one after another.
  test: { globalSetup: ["./test/global-setup.ts"], testTimeout: 60_000, hookTimeout: 120_000, fileParallelism: false,
    // The ownership test makes a Durable Object throw on purpose ("belongs to another user"); only that expected message is ignored.
    onUnhandledError: (error) => (/belongs to another user/.test(String((error as Error).message)) ? false : undefined),
  },
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.test.jsonc" },
      // The Workers AI binding would need a Cloudflare login and the network. Tests and CI use the offline test embedder
      // instead (EMBEDDER=test below), so no remote binding is ever started.
      remoteBindings: false,
      miniflare: {
        // The workerd bundled with the test pool is older than the one in
        // Wrangler and rejects today's compatibility_date. Tests only, so the
        // deployed Worker keeps the date in wrangler.jsonc.
        compatibilityDate: "2026-08-22",
        // Test-only values. The real secrets live in `wrangler secret` / .dev.vars.
        bindings: {
          BETTER_AUTH_SECRET: "test-only-secret-not-used-anywhere-else-0123456789",
          REQUEST_STATE_KEY: "test-only-request-state-key-not-used-anywhere-else-0123456789",
          ENFORCE_TOOL_SCOPES: "false",
          // Step 20: fake Stripe TEST values. The tests sign webhooks themselves with this secret and never call Stripe.
          STRIPE_SECRET_KEY: "sk_test_unit_test_only",
          STRIPE_WEBHOOK_SECRET: "whsec_unit_test_only_0123456789",
          STRIPE_PRICE_PRO: "price_test_pro",
          STRIPE_PRICE_BUSINESS: "price_test_business",
          UPGRADE_LINKS: "true",
          BETTER_AUTH_URL: "https://example.com",
          // Step 8: the deterministic test embedder (src/embed.ts) and the threshold that suits it. The real model's threshold is in wrangler.jsonc.
          EMBEDDER: "test",
          SEARCH_THRESHOLD: "0.2",
          // For the tests only (never a Worker secret): the owner connection to the test branch, to arrange and attack.
          OWNER_DATABASE_URL: ownerUrl,
          // The same, for Acme's dedicated database on the test branch.
          OWNER_ACME_DATABASE_URL: databaseUrl(ownerUrl, "enterprise_acme"),
        },
      },
    }),
  ],
});
