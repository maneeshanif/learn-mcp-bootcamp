import { cloudflareTest } from "@cloudflare/vitest-pool-workers";
import { defineConfig } from "vitest/config";

// Runs the tests inside the Workers runtime (workerd), the same runtime the
// deployed Worker uses, with the Worker from wrangler.jsonc as `main`.
export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      // The workerd bundled with the test pool is older than the one in
      // Wrangler and rejects today's compatibility_date. Tests only, so the
      // deployed Worker keeps the date in wrangler.jsonc.
      miniflare: { compatibilityDate: "2026-08-22" },
    }),
  ],
});
