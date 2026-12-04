-- Step 5, migration 4: third normal form (3NF) and the real tables.
--
-- Rule: no column may depend on another NON-key column. In staging.orders_2nf,
-- customer_name and customer_city depend on customer_email, which is not the
-- key of that table (order_ref is). So a customer's details are repeated on
-- every one of their orders. Fix: give customers their own table. Categories
-- get their own table too, so a category name is written once.
--
-- Every row is owned by a company (org_id: the tenant from step 4). The company
-- is part of every key, and every foreign key includes it, so a row can never
-- point at another company's row.
CREATE TABLE categories (
  org_id      text NOT NULL,
  category_id bigint GENERATED ALWAYS AS IDENTITY,
  name        text NOT NULL CHECK (length(trim(name)) > 0),
  PRIMARY KEY (org_id, category_id),
  UNIQUE (org_id, name)
);

CREATE TABLE products (
  org_id      text NOT NULL,
  product_id  bigint GENERATED ALWAYS AS IDENTITY,
  category_id bigint NOT NULL,
  name        text NOT NULL CHECK (length(trim(name)) > 0),
  price       numeric(10, 2) NOT NULL CHECK (price >= 0),  -- today's catalog price
  PRIMARY KEY (org_id, product_id),
  UNIQUE (org_id, name),
  FOREIGN KEY (org_id, category_id) REFERENCES categories (org_id, category_id)
);

CREATE TABLE customers (
  org_id      text NOT NULL,
  customer_id bigint GENERATED ALWAYS AS IDENTITY,
  name        text NOT NULL CHECK (length(trim(name)) > 0),
  email       text NOT NULL CHECK (email LIKE '%@%'),
  city        text NOT NULL,
  PRIMARY KEY (org_id, customer_id),
  UNIQUE (org_id, email)
);

CREATE TABLE orders (
  org_id      text NOT NULL,
  order_id    bigint GENERATED ALWAYS AS IDENTITY,
  order_ref   text NOT NULL,
  customer_id bigint NOT NULL,
  order_date  date NOT NULL,
  PRIMARY KEY (org_id, order_id),
  UNIQUE (org_id, order_ref),
  FOREIGN KEY (org_id, customer_id) REFERENCES customers (org_id, customer_id)
);

-- unit_price is a COPY ON PURPOSE. It could be looked up from products.price
-- (so it breaks 3NF), but it must record the price the customer actually paid,
-- or raising a catalog price would rewrite last year's revenue.
CREATE TABLE order_items (
  org_id     text NOT NULL,
  order_id   bigint NOT NULL,
  line_no    integer NOT NULL CHECK (line_no > 0),
  product_id bigint NOT NULL,
  quantity   integer NOT NULL CHECK (quantity > 0),
  unit_price numeric(10, 2) NOT NULL CHECK (unit_price >= 0),
  PRIMARY KEY (org_id, order_id, line_no),
  UNIQUE (org_id, order_id, product_id),
  FOREIGN KEY (org_id, order_id)   REFERENCES orders   (org_id, order_id),
  FOREIGN KEY (org_id, product_id) REFERENCES products (org_id, product_id)
);

CREATE INDEX orders_customer_idx ON orders (org_id, customer_id);
CREATE INDEX order_items_product_idx ON order_items (org_id, product_id);

-- Load the cleaned data into a demo company. Real companies get a copy of it
-- from `npm run db:seed` (see scripts/seed-company.ts).
INSERT INTO categories (org_id, name)
SELECT DISTINCT 'org_demo', category FROM staging.products_2nf ORDER BY 2;

INSERT INTO products (org_id, category_id, name, price)
SELECT 'org_demo', c.category_id, p.product_name, p.list_price
FROM staging.products_2nf p
JOIN categories c ON c.org_id = 'org_demo' AND c.name = p.category
ORDER BY p.product_name;

-- A customer's city is the one on their most recent order (Karachi Foods moved).
INSERT INTO customers (org_id, name, email, city)
SELECT DISTINCT ON (customer_email) 'org_demo', customer_name, customer_email, customer_city
FROM staging.orders_2nf
ORDER BY customer_email, order_date DESC, order_ref DESC;

INSERT INTO orders (org_id, order_ref, customer_id, order_date)
SELECT 'org_demo', o.order_ref, c.customer_id, o.order_date
FROM staging.orders_2nf o
JOIN customers c ON c.org_id = 'org_demo' AND c.email = o.customer_email
ORDER BY o.order_date, o.order_ref;

INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
SELECT 'org_demo', o.order_id,
       row_number() OVER (PARTITION BY o.order_id ORDER BY l.product_name),
       p.product_id, l.quantity, l.unit_price
FROM staging.order_lines_2nf l
JOIN orders   o ON o.org_id = 'org_demo' AND o.order_ref = l.order_ref
JOIN products p ON p.org_id = 'org_demo' AND p.name = l.product_name;

-- A product and a customer that have never had an order. In the flat sheet this
-- was impossible to record (the insert anomaly); here it is just a row.
INSERT INTO products (org_id, category_id, name, price)
SELECT 'org_demo', category_id, 'Green Tea 100 bags', 480
FROM categories WHERE org_id = 'org_demo' AND name = 'Beverages';

INSERT INTO customers (org_id, name, email, city)
VALUES ('org_demo', 'Noor Bakers', 'orders@noorbakers.example', 'Karachi');
