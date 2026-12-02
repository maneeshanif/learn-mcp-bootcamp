import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Runs the tests inside the Workers runtime (workerd), the same runtime the
// deployed Worker uses, with the Worker from wrangler.jsonc as `main`.
export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        // The workerd bundled with the test pool is older than the one in
        // Wrangler and rejects today's compatibility_date. Tests only, so the
        // deployed Worker keeps the date in wrangler.jsonc.
        compatibilityDate: "2026-08-22",
        // Test-only values. The real secret lives in `wrangler secret` / .dev.vars.
        bindings: {
          BETTER_AUTH_SECRET: "test-only-secret-not-used-anywhere-else-0123456789",
          BETTER_AUTH_URL: "https://example.com",
        },
      },
    }),
  ],
});
