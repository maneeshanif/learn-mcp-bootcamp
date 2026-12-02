import { readFileSync } from "node:fs";
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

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

// The tests use a REAL Postgres: a Neon branch (`step-05-test`) that this test
// run owns. test/global-setup.ts wipes it and re-applies the migrations before
// the tests start. A mock cannot catch a wrong SQL statement.
const testDatabaseUrl = process.env.TEST_DATABASE_URL ?? devVars().TEST_DATABASE_URL;
if (!testDatabaseUrl) {
  throw new Error(
    "TEST_DATABASE_URL is not set. Create a Neon branch for the tests (for example `neonctl branches create --name step-05-test`) " +
      "and put its connection string in .dev.vars as TEST_DATABASE_URL, or set it in the environment.",
  );
}
process.env.TEST_DATABASE_URL = testDatabaseUrl;

// Runs the tests inside the Workers runtime (workerd), the same runtime the
// deployed Worker uses, with the Worker from wrangler.jsonc as `main`.
export default defineConfig({
  // Every tool call opens a TLS connection to Neon (step 6 adds Hyperdrive), so give tests room.
  test: { globalSetup: ["./test/global-setup.ts"], testTimeout: 60_000 },
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        // The workerd bundled with the test pool is older than the one in
        // Wrangler and rejects today's compatibility_date. Tests only, so the
        // deployed Worker keeps the date in wrangler.jsonc.
        compatibilityDate: "2026-08-22",
        // Test-only values. The real secrets live in `wrangler secret` / .dev.vars.
        bindings: {
          BETTER_AUTH_SECRET: "test-only-secret-not-used-anywhere-else-0123456789",
          BETTER_AUTH_URL: "https://example.com",
          // The Worker under test talks to the test branch, never to dev or live data.
          DATABASE_URL: testDatabaseUrl,
        },
      },
    }),
  ],
});
