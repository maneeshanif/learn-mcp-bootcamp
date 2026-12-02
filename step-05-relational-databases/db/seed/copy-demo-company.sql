-- Copies every row of the demo company (org_demo) to the company in $1::text.
-- Rows are matched by their natural keys (name, email, order_ref) because the
-- generated ids differ between companies.
INSERT INTO categories (org_id, name)
SELECT $1::text, name FROM categories WHERE org_id = 'org_demo';

INSERT INTO products (org_id, category_id, name, price)
SELECT $1::text, nc.category_id, p.name, p.price
FROM products p
JOIN categories oc ON oc.org_id = p.org_id AND oc.category_id = p.category_id
JOIN categories nc ON nc.org_id = $1::text AND nc.name = oc.name
WHERE p.org_id = 'org_demo';

INSERT INTO customers (org_id, name, email, city)
SELECT $1::text, name, email, city FROM customers WHERE org_id = 'org_demo';

INSERT INTO orders (org_id, order_ref, customer_id, order_date)
SELECT $1::text, o.order_ref, nc.customer_id, o.order_date
FROM orders o
JOIN customers oc ON oc.org_id = o.org_id AND oc.customer_id = o.customer_id
JOIN customers nc ON nc.org_id = $1::text AND nc.email = oc.email
WHERE o.org_id = 'org_demo'
ORDER BY o.order_date, o.order_ref;

INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
SELECT $1::text, no.order_id, i.line_no, np.product_id, i.quantity, i.unit_price
FROM order_items i
JOIN orders   oo ON oo.org_id = i.org_id AND oo.order_id = i.order_id
JOIN products op ON op.org_id = i.org_id AND op.product_id = i.product_id
JOIN orders   no ON no.org_id = $1::text AND no.order_ref = oo.order_ref
JOIN products np ON np.org_id = $1::text AND np.name = op.name
WHERE i.org_id = 'org_demo';
