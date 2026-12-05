import { describe, expect, it } from "vitest";
import * as q from "../src/inventory-queries";

// Every inventory query must carry the company filter itself. Row-level security is the second guard, not the only one.
describe("inventory queries", () => {
  for (const [name, sql] of Object.entries(q)) {
    it(`${name} filters by org_id = $1`, () => {
      expect(typeof sql).toBe("string");
      // A SELECT or UPDATE filters `org_id = $1`; an INSERT puts the company in as its first value: `(org_id, ...) VALUES ($1, ...`.
      expect(sql as string).toMatch(/org_id\s*=\s*\$1|\(org_id[^)]*\)\s*VALUES\s*\(\$1/);
    });
  }
});
