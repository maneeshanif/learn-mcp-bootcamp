/**
 * The SQL behind list_orders, get_sales_summary and create_order, as fixed text.
 *
 * Every business query still says `WHERE org_id = $1`. Row-level security is the SECOND guard,
 * not a reason to drop the first: the policy hides other companies' rows, and this filter keeps
 * the query correct and fast (it uses the indexes that start with org_id). test/query-check.test.ts
 * fails if a query here, or in questions.ts, has no company filter.
 */

/** Optional filters shared by the list and summary queries: $2 date_from, $3 date_to. */
const DATE_FILTER = `AND ($2::date IS NULL OR o.order_date >= $2::date)
       AND ($3::date IS NULL OR o.order_date <= $3::date)`;

/**
 * One page of orders, newest first. Keyset pagination: instead of OFFSET (which gets slower and
 * skips or repeats rows when data changes), the next page starts "after" the last row of this one,
 * ordered by (order_date, order_id). $6 and $7 are that last row; both are NULL for the first page.
 * $8 is the page size plus one: the extra row tells us whether there is a next page.
 */
export const LIST_ORDERS_SQL = `
  SELECT o.order_id::text AS order_id, o.order_ref,
         to_char(o.order_date, 'YYYY-MM-DD') AS order_date,
         c.name AS customer,
         count(i.line_no)::int AS items,
         coalesce(round(sum(i.quantity * i.unit_price), 2), 0)::float8 AS total
    FROM orders o
    JOIN customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
    LEFT JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
   WHERE o.org_id = $1
     ${DATE_FILTER}
     AND ($4::text IS NULL OR c.name ILIKE '%' || $4 || '%' ESCAPE '\\')
     AND ($5::text IS NULL OR EXISTS (
            SELECT 1 FROM order_items pi
              JOIN products p ON p.org_id = pi.org_id AND p.product_id = pi.product_id
             WHERE pi.org_id = o.org_id AND pi.order_id = o.order_id
               AND p.name ILIKE '%' || $5 || '%' ESCAPE '\\'))
     AND ($6::date IS NULL OR (o.order_date, o.order_id) < ($6::date, $7::bigint))
   GROUP BY o.org_id, o.order_id, o.order_ref, o.order_date, c.name
   ORDER BY o.order_date DESC, o.order_id DESC
   LIMIT $8`;

export const SUMMARY_GROUPS = ["month", "product", "customer"] as const;
export type SummaryGroup = (typeof SUMMARY_GROUPS)[number];

/**
 * Totals grouped by month, product or customer. The group is an enum chosen by the model, and the SQL
 * fragments below are fixed text we wrote, so nothing the model typed is ever put into a query.
 * $4 is how many groups to return.
 */
const SUMMARY_PARTS: Record<SummaryGroup, { label: string; joins: string; order: string }> = {
  month: {
    label: `to_char(date_trunc('month', o.order_date), 'YYYY-MM')`,
    joins: "",
    // Newest months first, so a limit keeps the recent ones. The tool reverses them for reading.
    order: "label DESC",
  },
  product: {
    label: "p.name",
    joins: "JOIN products p ON p.org_id = i.org_id AND p.product_id = i.product_id",
    order: "revenue DESC, label",
  },
  customer: {
    label: "c.name",
    joins: "JOIN customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id",
    order: "revenue DESC, label",
  },
};

export function summarySql(group: SummaryGroup): string {
  const part = SUMMARY_PARTS[group];
  return `
  SELECT ${part.label} AS label,
         count(DISTINCT o.order_id)::int AS orders,
         sum(i.quantity)::int AS units,
         round(sum(i.quantity * i.unit_price), 2)::float8 AS revenue
    FROM orders o
    JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
    ${part.joins}
   WHERE o.org_id = $1
     ${DATE_FILTER}
   GROUP BY label
   ORDER BY ${part.order}
   LIMIT $4`;
}

/** The grand total for the same date range, so a limited summary can say how much it left out. */
export const SUMMARY_TOTAL_SQL = `
  SELECT count(DISTINCT o.order_id)::int AS orders,
         coalesce(sum(i.quantity), 0)::int AS units,
         coalesce(round(sum(i.quantity * i.unit_price), 2), 0)::float8 AS revenue
    FROM orders o
    JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
   WHERE o.org_id = $1
     ${DATE_FILTER}`;

// ---- create_order ----------------------------------------------------------------------------

/** A customer is found by exact email or exact name, within the caller's company only. */
export const FIND_CUSTOMER_SQL = `
  SELECT customer_id::text AS customer_id, name, email
    FROM customers
   WHERE org_id = $1 AND (lower(email) = lower($2) OR lower(name) = lower($2))
   ORDER BY customer_id LIMIT 3`;

export const FIND_PRODUCTS_SQL = `
  SELECT product_id::text AS product_id, name, price::float8 AS price
    FROM products
   WHERE org_id = $1 AND lower(name) = ANY($2::text[])`;

/** A few product names, to put in the error when a name does not match. */
export const SOME_PRODUCTS_SQL = `SELECT name FROM products WHERE org_id = $1 ORDER BY name LIMIT 15`;

export const INSERT_ORDER_SQL = `
  INSERT INTO orders (org_id, order_ref, customer_id, order_date, created_by)
  VALUES ($1, $2, $3::bigint, $4::date, $5)
  RETURNING order_id::text AS order_id, order_ref, to_char(order_date, 'YYYY-MM-DD') AS order_date`;

/**
 * unit_price is copied from the catalog price AT THIS MOMENT (step 5): the order keeps the price
 * the customer actually paid even if the catalog price changes later.
 */
export const INSERT_ITEMS_SQL = `
  INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
  SELECT $1, $2::bigint, t.line_no, p.product_id, t.quantity, p.price
    FROM unnest($3::int[], $4::bigint[], $5::int[]) AS t(line_no, product_id, quantity)
    JOIN products p ON p.org_id = $1 AND p.product_id = t.product_id
  RETURNING line_no, product_id::text AS product_id, quantity, unit_price::float8 AS unit_price`;

// ---- the order form widget (step 9) ------------------------------------------------------------

/** The customers an order can be recorded for, to fill the form's pick list. $2 is how many. */
export const FORM_CUSTOMERS_SQL = `
  SELECT name, coalesce(email, '') AS email
    FROM customers
   WHERE org_id = $1
   ORDER BY name
   LIMIT $2`;

/** The catalog, to fill the form's product list. */
export const FORM_PRODUCTS_SQL = `
  SELECT name, price::float8 AS price
    FROM products
   WHERE org_id = $1
   ORDER BY name
   LIMIT $2`;

// ---- search by meaning (step 8) ----------------------------------------------------------------

/**
 * The passages nearest to a question. $2 is the question's embedding, written "[0.1,0.2,...]" and cast to
 * vector. `<=>` is cosine distance (0 = same direction, 2 = opposite), so `1 - distance` is the similarity we
 * show. ORDER BY distance with a LIMIT is what lets an index take over later. $3 is how many passages to fetch.
 */
export const SEARCH_PASSAGES_SQL = `
  SELECT p.document_id, d.title, p.line, p.content,
         (1 - (p.embedding <=> $2::vector))::float8 AS similarity
    FROM policy_passages p
    JOIN policy_documents d ON d.org_id = p.org_id AND d.document_id = p.document_id
   WHERE p.org_id = $1
   ORDER BY p.embedding <=> $2::vector
   LIMIT $3`;

/**
 * Products found by meaning AND by words (hybrid search). $2 is the question's embedding, $3 how many to fetch and $4 the
 * question's own words. A product whose NAME contains every word of the question (full-text search, so "1kg ghee" finds
 * "Ghee 1kg") comes first: embeddings blur codes and sizes, words do not. The rest follow by distance. Products without an
 * embedding yet are skipped by meaning but are still found by words.
 */
export const FIND_PRODUCTS_BY_MEANING_SQL = `
  SELECT product_id::text AS product_id, name, price::float8 AS price, coalesce(description, '') AS description,
         coalesce(1 - (description_embedding <=> $2::vector), 0)::float8 AS similarity,
         to_tsvector('simple', name) @@ plainto_tsquery('simple', $4) AS word_match
    FROM products
   WHERE org_id = $1
     AND (description_embedding IS NOT NULL OR to_tsvector('simple', name) @@ plainto_tsquery('simple', $4))
   ORDER BY word_match DESC, description_embedding <=> $2::vector NULLS LAST
   LIMIT $3`;

export const COUNT_DOCUMENTS_SQL = `SELECT count(*)::int AS n FROM policy_documents WHERE org_id = $1 AND document_id <> $2`;
