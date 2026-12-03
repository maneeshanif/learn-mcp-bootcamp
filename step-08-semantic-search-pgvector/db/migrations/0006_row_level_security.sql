-- Step 6, migration 6: row-level security on every business table (book lessons 19.8 and 19.9).
--
-- The database itself now keeps each company's rows apart, even if a query forgets its
-- WHERE org_id = ... clause.
--
--   ENABLE   turns policies on for the table.
--   FORCE    applies them to the table's OWNER too (an owner skips them otherwise).
--   USING    which rows a query may SEE, UPDATE or DELETE.
--   WITH CHECK  which rows it may WRITE. Without it, Postgres falls back to USING; we write it
--               out so the rule is visible and a test can look for it.
--
-- current_setting('app.tenant_id', true): the `true` means "return NULL if nobody set it" instead of
-- raising an error. org_id = NULL is never true, so a query with no company sees NO rows. That is
-- failing closed. The company is set per transaction by forTenant() (src/db.ts), from the verified token.
--
-- The policy has no TO clause, so it applies to ALL roles, not only the connector. (A policy only for the
-- connector would leave the owner's own scripts seeing nothing under FORCE, which is why they set the company too.)
ALTER TABLE categories  ENABLE ROW LEVEL SECURITY;
ALTER TABLE categories  FORCE  ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON categories
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE products    ENABLE ROW LEVEL SECURITY;
ALTER TABLE products    FORCE  ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON products
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE customers   ENABLE ROW LEVEL SECURITY;
ALTER TABLE customers   FORCE  ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON customers
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE orders      ENABLE ROW LEVEL SECURITY;
ALTER TABLE orders      FORCE  ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON orders
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_items FORCE  ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON order_items
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- Lesson 19.10: the gaps row-level security does not cover. This schema has no SECURITY DEFINER
-- function, no view and no materialized view, and the connector was granted nothing else
-- (see migration 0005). The test suite checks each of these, so adding one later fails a test.
-- Lists and reads also go through an index that starts with org_id, so the company filter is cheap:
CREATE INDEX orders_by_date_idx ON orders (org_id, order_date DESC, order_id DESC);
