/**
 * Fixed SQL for Stockroom Inventory (step 21). Every query still says `WHERE ... org_id = $1`: row-level security is the
 * second guard, not a reason to drop the first (test/query-check.test.ts reads this file too).
 */

/** Stock levels with their supplier. $2 = only items at or below the reorder point (boolean), $3 = name filter or NULL, $4 = limit. */
export const LIST_STOCK_SQL = `
  SELECT p.product_id::text AS product_id, p.name, s.name AS supplier, l.on_hand, l.reorder_point, l.reorder_qty,
         (l.on_hand <= l.reorder_point) AS low
    FROM stock_levels l
    JOIN products  p ON p.org_id = l.org_id AND p.product_id  = l.product_id
    JOIN suppliers s ON s.org_id = l.org_id AND s.supplier_id = l.supplier_id
   WHERE l.org_id = $1
     AND ($2::boolean IS NOT TRUE OR l.on_hand <= l.reorder_point)
     AND ($3::text IS NULL OR p.name ILIKE '%' || $3 || '%' ESCAPE '\\')
   ORDER BY (l.on_hand <= l.reorder_point) DESC, (l.on_hand::float8 / GREATEST(l.reorder_point, 1)), p.name
   LIMIT $4`;

export const LIST_SUPPLIERS_SQL = `
  SELECT supplier_id::text AS supplier_id, name, coalesce(email, '') AS email, lead_days, coalesce(terms, '') AS terms
    FROM suppliers
   WHERE org_id = $1
   ORDER BY name
   LIMIT $2`;

/** One supplier by exact name. */
export const FIND_SUPPLIER_SQL = `
  SELECT supplier_id::text AS supplier_id, name FROM suppliers WHERE org_id = $1 AND lower(name) = lower($2) LIMIT 2`;

/** The supplier's products, so a purchase order can only name products this supplier provides. */
export const SUPPLIER_PRODUCTS_SQL = `
  SELECT p.product_id::text AS product_id, p.name, p.price::float8 AS price
    FROM stock_levels l
    JOIN products p ON p.org_id = l.org_id AND p.product_id = l.product_id
   WHERE l.org_id = $1 AND l.supplier_id = $2::bigint AND lower(p.name) = ANY($3::text[])`;

export const INSERT_PO_SQL = `
  INSERT INTO purchase_orders (org_id, po_ref, supplier_id, created_by)
  VALUES ($1, $2, $3::bigint, $4)
  RETURNING po_id::text AS po_id, po_ref, status, to_char(created_at, 'YYYY-MM-DD') AS created`;

/** unit_cost is copied from the catalog price at this moment, like unit_price on a sales order. */
export const INSERT_PO_LINES_SQL = `
  INSERT INTO purchase_order_lines (org_id, po_id, line_no, product_id, quantity, unit_cost)
  SELECT $1, $2::bigint, t.line_no, t.product_id, t.quantity, p.price
    FROM unnest($3::int[], $4::bigint[], $5::int[]) AS t(line_no, product_id, quantity)
    JOIN products p ON p.org_id = $1 AND p.product_id = t.product_id`;

/** Purchase orders with their totals, newest first. $2 = status filter or NULL, $3 = limit. */
export const LIST_POS_SQL = `
  SELECT o.po_id::text AS po_id, o.po_ref, s.name AS supplier, o.status, to_char(o.created_at, 'YYYY-MM-DD') AS created,
         count(l.line_no)::int AS lines, coalesce(round(sum(l.quantity * l.unit_cost), 2), 0)::float8 AS total
    FROM purchase_orders o
    JOIN suppliers s ON s.org_id = o.org_id AND s.supplier_id = o.supplier_id
    LEFT JOIN purchase_order_lines l ON l.org_id = o.org_id AND l.po_id = o.po_id
   WHERE o.org_id = $1 AND ($2::text IS NULL OR o.status = $2)
   GROUP BY o.org_id, o.po_id, o.po_ref, s.name, o.status, o.created_at
   ORDER BY o.created_at DESC, o.po_id DESC
   LIMIT $3`;

/** Lock one open purchase order so two people cannot receive it twice. */
export const LOCK_OPEN_PO_SQL = `
  SELECT po_id::text AS po_id, po_ref, status FROM purchase_orders WHERE org_id = $1 AND po_ref = $2 FOR UPDATE`;

export const PO_LINES_SQL = `
  SELECT product_id::text AS product_id, quantity FROM purchase_order_lines WHERE org_id = $1 AND po_id = $2::bigint`;

export const ADD_STOCK_SQL = `
  UPDATE stock_levels SET on_hand = on_hand + $3, updated_at = now() WHERE org_id = $1 AND product_id = $2::bigint`;

export const MARK_PO_RECEIVED_SQL = `
  UPDATE purchase_orders SET status = 'received', received_at = now() WHERE org_id = $1 AND po_id = $2::bigint`;

/** Headline numbers for the inventory dashboard. */
export const INVENTORY_KPIS_SQL = `
  SELECT count(*)::int AS products,
         count(*) FILTER (WHERE on_hand <= reorder_point)::int AS low_items,
         coalesce(sum(on_hand), 0)::int AS units_on_hand,
         (SELECT count(*)::int FROM purchase_orders WHERE org_id = $1 AND status = 'open') AS open_pos
    FROM stock_levels WHERE org_id = $1`;
