-- Step 5, migration 1: the messy spreadsheet.
--
-- Stockroom's customers send their sales history as ONE flat sheet: a row per
-- order line, with the customer's details and the product's details repeated on
-- every row. Spreadsheets hold text, so every column that came from a cell is
-- text here, and a few cells hold several values ("a; b"). We load it as it is
-- into the `staging` schema and fix it in the next migrations.
CREATE SCHEMA staging;

CREATE TABLE staging.flat_sales (
  row_id         integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_ref      text NOT NULL,
  order_date     date NOT NULL,
  customer_name  text NOT NULL,
  customer_email text NOT NULL,
  customer_city  text NOT NULL,
  product_name   text NOT NULL,
  category       text NOT NULL,
  unit_price     text NOT NULL,  -- text: some cells hold several prices
  quantity       text NOT NULL   -- text: some cells hold several quantities
);

-- A year of orders, built from fixed arithmetic so every database gets the same
-- rows (no random numbers). 140 orders, 1 to 3 lines each.
WITH customers(i, name, email, city) AS (VALUES
  (1,  'Karachi Foods',          'orders@karachifoods.example',    'Karachi'),
  (2,  'Lahore Mart',            'orders@lahoremart.example',      'Lahore'),
  (3,  'Faisal Traders',         'orders@faisaltraders.example',   'Faisalabad'),
  (4,  'Islamabad Grocers',      'orders@isbgrocers.example',      'Islamabad'),
  (5,  'Multan Wholesale',       'orders@multanwholesale.example', 'Multan'),
  (6,  'Peshawar Provisions',    'orders@peshawarprov.example',    'Peshawar'),
  (7,  'Quetta Cash and Carry',  'orders@quettacc.example',        'Quetta'),
  (8,  'Sialkot Supplies',       'orders@sialkotsupplies.example', 'Sialkot'),
  (9,  'Hyderabad Stores',       'orders@hyderabadstores.example', 'Hyderabad'),
  (10, 'Gujranwala Mini Mart',   'orders@gujranwalamm.example',    'Gujranwala'),
  (11, 'Rawalpindi Depot',       'orders@rwpdepot.example',        'Rawalpindi'),
  (12, 'Bahawalpur Bazaar',      'orders@bahawalpurbazaar.example','Bahawalpur'),
  (13, 'Sukkur Traders',         'orders@sukkurtraders.example',   'Sukkur'),
  (14, 'Abbottabad Fresh',       'orders@abbottabadfresh.example', 'Abbottabad')
),
products(i, name, category, price) AS (VALUES
  (1,  'Basmati Rice 5kg',   'Grains',      1450),
  (2,  'Wheat Flour 10kg',   'Grains',      1250),
  (3,  'Sunflower Oil 1L',   'Cooking oil',  620),
  (4,  'Ghee 1kg',           'Cooking oil',  780),
  (5,  'Sugar 1kg',          'Pantry',       170),
  (6,  'Salt 800g',          'Pantry',        60),
  (7,  'Chickpeas 1kg',      'Pantry',       340),
  (8,  'Red Lentils 1kg',    'Pantry',       380),
  (9,  'Tea Leaves 900g',    'Beverages',   1100),
  (10, 'Mango Juice 1L',     'Beverages',    310),
  (11, 'Mineral Water 1.5L', 'Beverages',     90)
),
orders AS (
  SELECT n,
         1 + (n * 3) % 14                     AS customer_i,
         DATE '2026-01-02' + ((n * 37) % 330) AS order_date,
         1 + n % 3                            AS line_count
  FROM generate_series(1, 140) AS n
),
lines AS (
  SELECT o.*, k FROM orders o, LATERAL generate_series(1, o.line_count) AS k
)
INSERT INTO staging.flat_sales
  (order_ref, order_date, customer_name, customer_email, customer_city,
   product_name, category, unit_price, quantity)
SELECT 'SO-' || (1000 + l.n), l.order_date,
       c.name, c.email, c.city,
       p.name, p.category, p.price::text, (1 + (l.n + l.k) % 5)::text
FROM lines l
JOIN customers c ON c.i = l.customer_i
JOIN products  p ON p.i = 1 + ((l.n * 5 + l.k * 3) % 11)
ORDER BY l.n, l.k;

-- The things that go wrong in a real spreadsheet, on purpose:

-- 1. A customer who moved: Karachi Foods appears with two cities.
UPDATE staging.flat_sales SET customer_city = 'Lahore'
 WHERE customer_name = 'Karachi Foods' AND order_date >= DATE '2026-08-01';

-- 2. The same product filed under two spellings of its category.
UPDATE staging.flat_sales SET category = 'Beverage'
 WHERE product_name = 'Mango Juice 1L' AND order_date >= DATE '2026-06-01';

-- 3. The same product sold at two prices (the catalog price went up in September).
UPDATE staging.flat_sales SET unit_price = '1520'
 WHERE product_name = 'Basmati Rice 5kg' AND order_date >= DATE '2026-09-01';

-- 4. Rows that put several products in one cell.
INSERT INTO staging.flat_sales
  (order_ref, order_date, customer_name, customer_email, customer_city,
   product_name, category, unit_price, quantity) VALUES
  ('SO-9001', '2026-03-10', 'Karachi Foods', 'orders@karachifoods.example', 'Karachi',
   'Basmati Rice 5kg; Sunflower Oil 1L', 'Grains; Cooking oil', '1450; 620', '2; 3'),
  ('SO-9002', '2026-05-21', 'Lahore Mart', 'orders@lahoremart.example', 'Lahore',
   'Sugar 1kg; Salt 800g; Mineral Water 1.5L', 'Pantry; Pantry; Beverages', '170; 60; 90', '4; 6; 12'),
  ('SO-9003', '2026-07-14', 'Multan Wholesale', 'orders@multanwholesale.example', 'Multan',
   'Ghee 1kg; Tea Leaves 900g', 'Cooking oil; Beverages', '780; 1100', '3; 2');

-- 5. A customer and a product that exist in exactly ONE row each. Delete that
--    row and both facts are gone (the delete anomaly).
INSERT INTO staging.flat_sales
  (order_ref, order_date, customer_name, customer_email, customer_city,
   product_name, category, unit_price, quantity) VALUES
  ('SO-9100', '2026-10-05', 'Zubair Stores', 'orders@zubairstores.example', 'Larkana',
   'Saffron 5g', 'Spices', '2400', '1');
