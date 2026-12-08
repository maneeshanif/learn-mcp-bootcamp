-- Step 21, migration 18: batches and expiry dates, for the pharmacy client (see CLIENT.md).
--
-- A medical store loses money on medicine that expires on the shelf, and must not sell an expired batch. stock_levels.on_hand
-- stays the count the app reorders from; a batch row records WHEN some of that stock expires. Stock counted before batches were
-- tracked simply has no batch row, so this adds expiry without breaking anything that already works.
CREATE TABLE stock_batches (
  org_id       text        NOT NULL,
  batch_id     bigint      GENERATED ALWAYS AS IDENTITY,
  product_id   bigint      NOT NULL,
  batch_no     text        NOT NULL CHECK (char_length(trim(batch_no)) BETWEEN 1 AND 40),
  expiry_date  date        NOT NULL,
  quantity     int         NOT NULL CHECK (quantity >= 0),
  po_id        bigint,                                   -- the delivery it came in on, when known
  received_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, batch_id),
  UNIQUE (org_id, product_id, batch_no),
  FOREIGN KEY (org_id, product_id) REFERENCES products (org_id, product_id),
  FOREIGN KEY (org_id, po_id)      REFERENCES purchase_orders (org_id, po_id)
);

-- "What expires soon" reads by company and date.
CREATE INDEX stock_batches_expiry ON stock_batches (org_id, expiry_date);

ALTER TABLE stock_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock_batches FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON stock_batches
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE ON stock_batches TO stockroom_app;
