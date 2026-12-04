import type { Client } from "pg";

/** Runs `work` in a transaction for one company, the same way the Worker does (set_config with is_local = true). */
async function asCompany<T>(client: Client, orgId: string, work: () => Promise<T>): Promise<T> {
  await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
  return work();
}

/**
 * Copies the demo company's sales data (org_demo) into one real company.
 *
 * Row-level security is forced on every table, so a statement sees ONE company at a time. That
 * is why this reads the demo company first (company set to org_demo), keeps the rows in memory,
 * and then writes them with the company set to the target. The old version of this script copied
 * with a single INSERT ... SELECT across two companies, which row-level security rightly forbids.
 *
 * Call it inside a transaction. Rows are matched by natural keys (name, email, order_ref) because
 * generated ids differ between companies.
 */
export async function seedCompany(client: Client, orgId: string): Promise<{ customers: number; products: number; orders: number; order_items: number }> {
  const demo = await asCompany(client, "org_demo", async () => ({
    categories: (await client.query<{ name: string }>("SELECT name FROM categories WHERE org_id = 'org_demo' ORDER BY name")).rows,
    products: (
      await client.query<{ name: string; price: string; category: string; description: string | null }>(
        `SELECT p.name, p.price, c.name AS category, p.description FROM products p
           JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
          WHERE p.org_id = 'org_demo' ORDER BY p.name`,
      )
    ).rows,
    customers: (await client.query<{ name: string; email: string; city: string }>("SELECT name, email, city FROM customers WHERE org_id = 'org_demo' ORDER BY email")).rows,
    orders: (
      await client.query<{ order_ref: string; order_date: string; email: string }>(
        `SELECT o.order_ref, to_char(o.order_date, 'YYYY-MM-DD') AS order_date, c.email FROM orders o
           JOIN customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
          WHERE o.org_id = 'org_demo' ORDER BY o.order_date, o.order_ref`,
      )
    ).rows,
    items: (
      await client.query<{ order_ref: string; line_no: number; product: string; quantity: number; unit_price: string }>(
        `SELECT o.order_ref, i.line_no, p.name AS product, i.quantity, i.unit_price FROM order_items i
           JOIN orders o ON o.org_id = i.org_id AND o.order_id = i.order_id
           JOIN products p ON p.org_id = i.org_id AND p.product_id = i.product_id
          WHERE i.org_id = 'org_demo' ORDER BY o.order_ref, i.line_no`,
      )
    ).rows,
  }));

  return asCompany(client, orgId, async () => {
    const existing = await client.query("SELECT 1 FROM customers WHERE org_id = $1 LIMIT 1", [orgId]);
    if (existing.rowCount) throw new Error(`Company ${orgId} already has data. Nothing was changed.`);

    // One statement per table (unnest turns arrays into rows): a round trip to Neon is slow, so
    // inserting row by row would take over a minute.
    await client.query("INSERT INTO categories (org_id, name) SELECT $1, n FROM unnest($2::text[]) AS n", [orgId, demo.categories.map((c) => c.name)]);
    await client.query(
      `INSERT INTO products (org_id, category_id, name, price, description)
       SELECT $1, c.category_id, t.name, t.price, t.description
         FROM unnest($2::text[], $3::numeric[], $4::text[], $5::text[]) AS t(name, price, category, description)
         JOIN categories c ON c.org_id = $1 AND c.name = t.category`,
      [orgId, demo.products.map((p) => p.name), demo.products.map((p) => p.price), demo.products.map((p) => p.category), demo.products.map((p) => p.description)],
    );
    await client.query(
      "INSERT INTO customers (org_id, name, email, city) SELECT $1, name, email, city FROM unnest($2::text[], $3::text[], $4::text[]) AS t(name, email, city)",
      [orgId, demo.customers.map((c) => c.name), demo.customers.map((c) => c.email), demo.customers.map((c) => c.city)],
    );
    await client.query(
      `INSERT INTO orders (org_id, order_ref, customer_id, order_date)
       SELECT $1, t.order_ref, c.customer_id, t.order_date
         FROM unnest($2::text[], $3::date[], $4::text[]) AS t(order_ref, order_date, email)
         JOIN customers c ON c.org_id = $1 AND c.email = t.email
        ORDER BY t.order_date, t.order_ref`,
      [orgId, demo.orders.map((o) => o.order_ref), demo.orders.map((o) => o.order_date), demo.orders.map((o) => o.email)],
    );
    await client.query(
      `INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
       SELECT $1, o.order_id, t.line_no, p.product_id, t.quantity, t.unit_price
         FROM unnest($2::text[], $3::int[], $4::text[], $5::int[], $6::numeric[]) AS t(order_ref, line_no, product, quantity, unit_price)
         JOIN orders   o ON o.org_id = $1 AND o.order_ref = t.order_ref
         JOIN products p ON p.org_id = $1 AND p.name = t.product`,
      [
        orgId,
        demo.items.map((i) => i.order_ref),
        demo.items.map((i) => i.line_no),
        demo.items.map((i) => i.product),
        demo.items.map((i) => i.quantity),
        demo.items.map((i) => i.unit_price),
      ],
    );

    const counts = await client.query(
      `SELECT (SELECT count(*) FROM customers   WHERE org_id = $1)::int AS customers,
              (SELECT count(*) FROM products    WHERE org_id = $1)::int AS products,
              (SELECT count(*) FROM orders      WHERE org_id = $1)::int AS orders,
              (SELECT count(*) FROM order_items WHERE org_id = $1)::int AS order_items`,
      [orgId],
    );
    return counts.rows[0];
  });
}
