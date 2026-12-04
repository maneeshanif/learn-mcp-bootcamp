-- Step 7: which database holds each company's business data (the tenant router reads this on every request).
-- A company WITHOUT a row is a shared-tier company: its data is in the shared database, protected by row-level security.
-- A row is added only for a company that has its own (dedicated) database.
CREATE TABLE tenants (
  org_id     TEXT PRIMARY KEY REFERENCES organization (id) ON DELETE CASCADE,
  tier       TEXT NOT NULL CHECK (tier IN ('shared', 'enterprise')),
  -- The name of a Hyperdrive binding in wrangler.jsonc. The code checks it against an allowlist (src/tenant.ts).
  db_binding TEXT NOT NULL CHECK (db_binding LIKE 'HYPERDRIVE%'),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  -- Shared companies use the shared binding; an enterprise company never does.
  CHECK ((tier = 'shared' AND db_binding = 'HYPERDRIVE') OR (tier = 'enterprise' AND db_binding <> 'HYPERDRIVE'))
);
-- Two companies can never be pointed at the same dedicated database.
CREATE UNIQUE INDEX tenants_dedicated_binding_idx ON tenants (db_binding) WHERE tier = 'enterprise';
