/**
 * The business questions the model may ask, as fixed SQL.
 *
 * The model picks a NAME from this list; it never writes SQL. Every query is
 * parameterized: $1 is always the signed-in user's company (org_id), and $2 is
 * a row limit for the questions that rank things. Every table the query reads
 * is filtered by `org_id = $1`, so one company can never see another's rows.
 */
export const QUESTION_NAMES = [
  "monthly_revenue",
  "top_products",
  "best_customers",
  "revenue_by_category",
  "revenue_by_city",
  "orders_per_month",
  "average_order_value",
  "products_never_sold",
  "customers_without_orders",
  "price_changes",
] as const;
export type QuestionName = (typeof QUESTION_NAMES)[number];

type Question = {
  /** What the question answers, written for the model. */
  about: string;
  /** True when $2 is a row limit. */
  ranked: boolean;
  /** The normalized (3NF) query. */
  sql: string;
};

export const QUESTIONS: Record<QuestionName, Question> = {
  monthly_revenue: {
    about: "Revenue for each month, oldest first.",
    ranked: false,
    sql: `SELECT to_char(date_trunc('month', o.order_date), 'YYYY-MM') AS month,
                round(sum(i.quantity * i.unit_price), 2)::float8 AS revenue
           FROM orders o
           JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
          WHERE o.org_id = $1
          GROUP BY 1 ORDER BY 1`,
  },
  top_products: {
    about: "The products with the most revenue, with units sold.",
    ranked: true,
    sql: `SELECT p.name AS product,
                sum(i.quantity)::int AS units,
                round(sum(i.quantity * i.unit_price), 2)::float8 AS revenue
           FROM order_items i
           JOIN products p ON p.org_id = i.org_id AND p.product_id = i.product_id
          WHERE i.org_id = $1
          GROUP BY p.name ORDER BY revenue DESC, p.name LIMIT $2`,
  },
  best_customers: {
    about: "The customers who spent the most, with their number of orders.",
    ranked: true,
    sql: `SELECT c.name AS customer, c.city,
                count(DISTINCT o.order_id)::int AS orders,
                round(sum(i.quantity * i.unit_price), 2)::float8 AS revenue
           FROM customers c
           JOIN orders o ON o.org_id = c.org_id AND o.customer_id = c.customer_id
           JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
          WHERE c.org_id = $1
          GROUP BY c.customer_id, c.name, c.city ORDER BY revenue DESC, c.name LIMIT $2`,
  },
  revenue_by_category: {
    about: "Revenue for each product category.",
    ranked: false,
    sql: `SELECT cat.name AS category,
                round(sum(i.quantity * i.unit_price), 2)::float8 AS revenue
           FROM order_items i
           JOIN products p ON p.org_id = i.org_id AND p.product_id = i.product_id
           JOIN categories cat ON cat.org_id = p.org_id AND cat.category_id = p.category_id
          WHERE i.org_id = $1
          GROUP BY cat.name ORDER BY revenue DESC`,
  },
  revenue_by_city: {
    about: "Revenue for each customer city.",
    ranked: false,
    sql: `SELECT c.city,
                round(sum(i.quantity * i.unit_price), 2)::float8 AS revenue
           FROM customers c
           JOIN orders o ON o.org_id = c.org_id AND o.customer_id = c.customer_id
           JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
          WHERE c.org_id = $1
          GROUP BY c.city ORDER BY revenue DESC`,
  },
  orders_per_month: {
    about: "How many orders were placed each month.",
    ranked: false,
    sql: `SELECT to_char(date_trunc('month', order_date), 'YYYY-MM') AS month,
                count(*)::int AS orders
           FROM orders WHERE org_id = $1 GROUP BY 1 ORDER BY 1`,
  },
  average_order_value: {
    about: "The average value of one order, plus the number of orders and total revenue.",
    ranked: false,
    sql: `SELECT count(*)::int AS orders,
                round(sum(total), 2)::float8 AS revenue,
                round(avg(total), 2)::float8 AS average_order_value
           FROM (SELECT o.order_id, sum(i.quantity * i.unit_price) AS total
                   FROM orders o
                   JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
                  WHERE o.org_id = $1 GROUP BY o.order_id) t`,
  },
  products_never_sold: {
    about: "Catalog products that have never appeared on an order.",
    ranked: false,
    sql: `SELECT p.name AS product, cat.name AS category, p.price::float8 AS price
           FROM products p
           JOIN categories cat ON cat.org_id = p.org_id AND cat.category_id = p.category_id
          WHERE p.org_id = $1
            AND NOT EXISTS (SELECT 1 FROM order_items i WHERE i.org_id = p.org_id AND i.product_id = p.product_id)
          ORDER BY p.name`,
  },
  customers_without_orders: {
    about: "Customers on file who have never placed an order.",
    ranked: false,
    sql: `SELECT c.name AS customer, c.email, c.city
           FROM customers c
          WHERE c.org_id = $1
            AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.org_id = c.org_id AND o.customer_id = c.customer_id)
          ORDER BY c.name`,
  },
  price_changes: {
    about:
      "Products sold at a price different from today's catalog price (the price at the time of sale is kept on each order line on purpose).",
    ranked: false,
    sql: `SELECT p.name AS product, p.price::float8 AS catalog_price,
                i.unit_price::float8 AS price_when_sold,
                count(*)::int AS order_lines
           FROM order_items i
           JOIN products p ON p.org_id = i.org_id AND p.product_id = i.product_id
          WHERE i.org_id = $1 AND i.unit_price <> p.price
          GROUP BY p.name, p.price, i.unit_price ORDER BY p.name, i.unit_price`,
  },
};

/**
 * The same questions asked of the flat spreadsheet (staging.flat_sales). Only
 * the ones that make a good comparison. Cells hold text, so the SQL has to
 * cast, and it can only read rows whose price and quantity are a single
 * number: the rows with several products in one cell are skipped, and the
 * result says how many.
 */
const FLAT_ROWS = `(SELECT *, unit_price::numeric * quantity::numeric AS line_total
                      FROM staging.flat_sales
                     WHERE unit_price ~ '^[0-9]+(\\.[0-9]+)?$' AND quantity ~ '^[0-9]+$') f`;

export const COMPARABLE_QUESTIONS = [
  "monthly_revenue",
  "top_products",
  "best_customers",
  "revenue_by_category",
  "revenue_by_city",
] as const satisfies readonly QuestionName[];
export type ComparableQuestion = (typeof COMPARABLE_QUESTIONS)[number];

export const FLAT_SQL: Record<ComparableQuestion, string> = {
  monthly_revenue: `SELECT to_char(date_trunc('month', f.order_date), 'YYYY-MM') AS month,
                           round(sum(f.line_total), 2)::float8 AS revenue
                      FROM ${FLAT_ROWS} GROUP BY 1 ORDER BY 1`,
  top_products: `SELECT f.product_name AS product,
                        sum(f.quantity::int)::int AS units,
                        round(sum(f.line_total), 2)::float8 AS revenue
                   FROM ${FLAT_ROWS} GROUP BY f.product_name ORDER BY revenue DESC, f.product_name LIMIT $1`,
  best_customers: `SELECT f.customer_name AS customer, f.customer_city AS city,
                          count(DISTINCT f.order_ref)::int AS orders,
                          round(sum(f.line_total), 2)::float8 AS revenue
                     FROM ${FLAT_ROWS} GROUP BY f.customer_name, f.customer_city
                    ORDER BY revenue DESC, f.customer_name LIMIT $1`,
  revenue_by_category: `SELECT f.category, round(sum(f.line_total), 2)::float8 AS revenue
                          FROM ${FLAT_ROWS} GROUP BY f.category ORDER BY revenue DESC`,
  revenue_by_city: `SELECT f.customer_city AS city, round(sum(f.line_total), 2)::float8 AS revenue
                      FROM ${FLAT_ROWS} GROUP BY f.customer_city ORDER BY revenue DESC`,
};

/** Fixed queries that find the flat sheet's anomalies. They need no input. */
export const ANOMALY_SQL = {
  /** Cells that hold more than one value, so the row cannot be summed. */
  multiValueRows: `SELECT count(*)::int AS rows,
                          coalesce(array_agg(order_ref ORDER BY order_ref), '{}') AS order_refs
                     FROM staging.flat_sales WHERE product_name LIKE '%;%'`,
  /** A customer who appears with more than one city (an update anomaly). */
  customersWithManyCities: `SELECT customer_name AS customer,
                                   array_agg(DISTINCT customer_city ORDER BY customer_city) AS cities
                              FROM staging.flat_sales
                             GROUP BY customer_name HAVING count(DISTINCT customer_city) > 1`,
  /** A product that appears under more than one category spelling. */
  productsWithManyCategories: `SELECT product_name AS product,
                                      array_agg(DISTINCT category ORDER BY category) AS categories
                                 FROM staging.flat_sales WHERE product_name NOT LIKE '%;%'
                                GROUP BY product_name HAVING count(DISTINCT category) > 1`,
  /** A product that was sold at more than one price. */
  productsWithManyPrices: `SELECT product_name AS product,
                                  array_agg(DISTINCT unit_price ORDER BY unit_price) AS prices
                             FROM staging.flat_sales WHERE product_name NOT LIKE '%;%'
                            GROUP BY product_name HAVING count(DISTINCT unit_price) > 1`,
  /** Facts that live in exactly one row: delete the row and the fact is gone. */
  factsInOneRow: `SELECT
                    (SELECT array_agg(customer_name) FROM (SELECT customer_name FROM staging.flat_sales
                       GROUP BY customer_name HAVING count(*) = 1) c) AS customers,
                    (SELECT array_agg(product_name) FROM (SELECT product_name FROM staging.flat_sales
                       WHERE product_name NOT LIKE '%;%' GROUP BY product_name HAVING count(*) = 1) p) AS products`,
};
