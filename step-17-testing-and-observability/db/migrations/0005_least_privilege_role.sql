-- Step 6, migration 5: a least-privilege role for the Worker, and who created an order.
--
-- Two roles, two jobs:
--   * the OWNER (neondb_owner) runs migrations and seeds. It owns the tables.
--   * the CONNECTOR (stockroom_app) is what the deployed Worker connects as, through
--     Hyperdrive. It can read and write business rows. It cannot change the schema.
--
-- Why a migration and not the Neon console: a role made in the console or API joins
-- neon_superuser and gets BYPASSRLS, which skips every row-level security policy. A role
-- made with SQL gets only what we write here. The role is created WITHOUT a password
-- (so no secret is committed); `npm run db:migrate` sets the password on each branch.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_app') THEN
    CREATE ROLE stockroom_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
END
$$;

-- Nobody but the owner creates objects in the public schema.
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO stockroom_app;

-- Business tables: read and write rows, nothing else. No TRUNCATE (row-level security does
-- not apply to it), no REFERENCES, no TRIGGER, and no ALTER or DROP because those belong to the owner.
GRANT SELECT, INSERT, UPDATE, DELETE ON categories, products, customers, orders, order_items TO stockroom_app;
-- order_id and the other ids come from identity sequences, which an INSERT needs to use.
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO stockroom_app;

-- The `staging` schema is the shared sample spreadsheet and its normalization steps (no company in it).
-- describe_schema and compare_designs read it, so the connector may read it, and nothing more.
GRANT USAGE ON SCHEMA staging TO stockroom_app;
GRANT SELECT ON ALL TABLES IN SCHEMA staging TO stockroom_app;

-- The owner may not TRUNCATE a business table either: a mistake or a bug in a script must not be able to
-- empty every company's data in one statement. (The owner still owns the tables, so a deliberate
-- DROP or a migration that re-grants it remains possible.)
DO $$
BEGIN
  EXECUTE format('REVOKE TRUNCATE ON categories, products, customers, orders, order_items FROM %I', current_user);
END
$$;

-- Who recorded an order: the signed-in user's id, written by create_order. Older rows have none.
ALTER TABLE orders ADD COLUMN created_by text;
