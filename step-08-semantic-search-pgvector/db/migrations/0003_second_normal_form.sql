-- Step 5, migration 3: second normal form (2NF).
--
-- Rule: in a table whose key has several columns, every other column must
-- depend on the WHOLE key. staging.sales_1nf has the key (order_ref, product_name), but
--   * order_date and the customer_* columns depend only on order_ref, and
--   * category and the list price depend only on product_name.
-- Fix: split into three tables, each fact stored by the part of the key it
-- depends on.

-- Facts about a product. We also clean the data here: "Beverage" is the same
-- category as "Beverages", and the catalog price is the most recent price sold.
CREATE TABLE staging.products_2nf (
  product_name text PRIMARY KEY,
  category     text NOT NULL,
  list_price   numeric(10, 2) NOT NULL CHECK (list_price >= 0)
);
INSERT INTO staging.products_2nf
SELECT DISTINCT ON (product_name)
       product_name,
       CASE category WHEN 'Beverage' THEN 'Beverages' ELSE category END,
       unit_price
FROM staging.sales_1nf
ORDER BY product_name, order_date DESC, order_ref DESC;

-- Facts about an order (one row per order_ref).
CREATE TABLE staging.orders_2nf (
  order_ref      text PRIMARY KEY,
  order_date     date NOT NULL,
  customer_name  text NOT NULL,
  customer_email text NOT NULL,
  customer_city  text NOT NULL
);
INSERT INTO staging.orders_2nf
SELECT DISTINCT ON (order_ref) order_ref, order_date, customer_name, customer_email, customer_city
FROM staging.sales_1nf
ORDER BY order_ref;

-- Facts about one product on one order: the whole key (order_ref, product_name).
-- unit_price stays here ON PURPOSE (see migration 4).
CREATE TABLE staging.order_lines_2nf (
  order_ref    text NOT NULL REFERENCES staging.orders_2nf (order_ref),
  product_name text NOT NULL REFERENCES staging.products_2nf (product_name),
  quantity     integer NOT NULL CHECK (quantity > 0),
  unit_price   numeric(10, 2) NOT NULL CHECK (unit_price >= 0),
  PRIMARY KEY (order_ref, product_name)
);
INSERT INTO staging.order_lines_2nf
SELECT order_ref, product_name, quantity, unit_price FROM staging.sales_1nf;
