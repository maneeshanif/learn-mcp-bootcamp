-- Step 21, migration 17: Stockroom Inventory core tables (suppliers, stock levels, purchase orders).
--
-- The product catalog is the existing `products` table. Every table carries org_id and has forced row-level security,
-- exactly like the sales tables, so the same tenant helpers and cross-tenant tests apply.
CREATE TABLE suppliers (
  org_id       text        NOT NULL,
  supplier_id  bigint      GENERATED ALWAYS AS IDENTITY,
  name         text        NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  email        text        CHECK (char_length(email) <= 200),
  lead_days    int         NOT NULL DEFAULT 7 CHECK (lead_days BETWEEN 0 AND 365),
  terms        text        CHECK (char_length(terms) <= 1000),
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, supplier_id)
);

CREATE TABLE stock_levels (
  org_id         text        NOT NULL,
  product_id     bigint      NOT NULL,
  supplier_id    bigint      NOT NULL,
  on_hand        int         NOT NULL DEFAULT 0 CHECK (on_hand >= 0),
  reorder_point  int         NOT NULL DEFAULT 0 CHECK (reorder_point >= 0),
  reorder_qty    int         NOT NULL DEFAULT 0 CHECK (reorder_qty >= 0),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, product_id),
  FOREIGN KEY (org_id, product_id)  REFERENCES products  (org_id, product_id),
  FOREIGN KEY (org_id, supplier_id) REFERENCES suppliers (org_id, supplier_id)
);

CREATE TABLE purchase_orders (
  org_id       text        NOT NULL,
  po_id        bigint      GENERATED ALWAYS AS IDENTITY,
  po_ref       text        NOT NULL CHECK (char_length(po_ref) <= 40),
  supplier_id  bigint      NOT NULL,
  status       text        NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'received', 'cancelled')),
  created_by   text        NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  received_at  timestamptz,
  PRIMARY KEY (org_id, po_id),
  UNIQUE (org_id, po_ref),
  FOREIGN KEY (org_id, supplier_id) REFERENCES suppliers (org_id, supplier_id)
);

CREATE TABLE purchase_order_lines (
  org_id      text   NOT NULL,
  po_id       bigint NOT NULL,
  line_no     int    NOT NULL,
  product_id  bigint NOT NULL,
  quantity    int    NOT NULL CHECK (quantity BETWEEN 1 AND 100000),
  unit_cost   numeric(12,2) NOT NULL CHECK (unit_cost >= 0),
  PRIMARY KEY (org_id, po_id, line_no),
  FOREIGN KEY (org_id, po_id)      REFERENCES purchase_orders (org_id, po_id),
  FOREIGN KEY (org_id, product_id) REFERENCES products (org_id, product_id)
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['suppliers', 'stock_levels', 'purchase_orders', 'purchase_order_lines'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %I USING (org_id = current_setting('app.tenant_id', true)) WITH CHECK (org_id = current_setting('app.tenant_id', true))$p$, t);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE ON suppliers, stock_levels, purchase_orders TO stockroom_app;
GRANT SELECT, INSERT ON purchase_order_lines TO stockroom_app;
