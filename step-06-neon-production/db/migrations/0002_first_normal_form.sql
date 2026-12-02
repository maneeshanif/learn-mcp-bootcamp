-- Step 5, migration 2: first normal form (1NF).
--
-- Rule: one value per cell, and no repeating groups. Rows that break it are the
-- ones with "a; b; c" in product_name, category, unit_price and quantity.
-- Fix: split each cell so every product gets its own row, and give the columns
-- real types. The key becomes (order_ref, product_name): one row per product
-- per order.
CREATE TABLE staging.sales_1nf (
  order_ref      text    NOT NULL,
  order_date     date    NOT NULL,
  customer_name  text    NOT NULL,
  customer_email text    NOT NULL,
  customer_city  text    NOT NULL,
  product_name   text    NOT NULL,
  category       text    NOT NULL,
  unit_price     numeric(10, 2) NOT NULL CHECK (unit_price >= 0),
  quantity       integer NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (order_ref, product_name)
);

-- unnest() with four arrays walks them side by side, so the 1st product pairs
-- with the 1st category, price and quantity, and so on.
INSERT INTO staging.sales_1nf
SELECT f.order_ref, f.order_date, f.customer_name, f.customer_email, f.customer_city,
       trim(t.product_name), trim(t.category), trim(t.unit_price)::numeric, trim(t.quantity)::integer
FROM staging.flat_sales f
CROSS JOIN LATERAL unnest(
  string_to_array(f.product_name, ';'),
  string_to_array(f.category, ';'),
  string_to_array(f.unit_price, ';'),
  string_to_array(f.quantity, ';')
) AS t(product_name, category, unit_price, quantity);
