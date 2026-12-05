/** The pure part of the sales report: totals that merge page by page. No I/O, so it is easy to test. */

export type Line = { month: string; customer: string; product: string; quantity: number; unit_price: number };
export type Totals = { orders: number; units: number; revenue: number };
export type Partial = {
  /** Orders counted on this page (a page holds whole orders). */
  orders: number;
  units: number;
  revenue: number;
  byMonth: Record<string, Totals>;
  byProduct: Record<string, Totals>;
  byCustomer: Record<string, Totals>;
};

export const emptyPartial = (): Partial => ({ orders: 0, units: 0, revenue: 0, byMonth: {}, byProduct: {}, byCustomer: {} });

const round2 = (n: number) => Math.round(n * 100) / 100;

function add(map: Record<string, Totals>, key: string, quantity: number, amount: number, orderId: string, seen: Set<string>) {
  const t = (map[key] ??= { orders: 0, units: 0, revenue: 0 });
  const orderKey = `${key}|${orderId}`;
  if (!seen.has(orderKey)) {
    seen.add(orderKey);
    t.orders += 1;
  }
  t.units += quantity;
  t.revenue = round2(t.revenue + amount);
}

/** Totals for ONE page of order lines (each line says which order it belongs to). */
export function summarizePage(lines: (Line & { order_id: string })[]): Partial {
  const out = emptyPartial();
  const seen = new Set<string>();
  const orders = new Set<string>();
  for (const l of lines) {
    const amount = l.quantity * l.unit_price;
    orders.add(l.order_id);
    out.units += l.quantity;
    out.revenue = round2(out.revenue + amount);
    add(out.byMonth, l.month, l.quantity, amount, l.order_id, seen);
    add(out.byProduct, l.product, l.quantity, amount, l.order_id, seen);
    add(out.byCustomer, l.customer, l.quantity, amount, l.order_id, seen);
  }
  out.orders = orders.size;
  return out;
}

function mergeMaps(a: Record<string, Totals>, b: Record<string, Totals>): Record<string, Totals> {
  const out: Record<string, Totals> = { ...a };
  for (const [k, t] of Object.entries(b)) {
    const base = (out[k] ??= { orders: 0, units: 0, revenue: 0 });
    base.orders += t.orders;
    base.units += t.units;
    base.revenue = round2(base.revenue + t.revenue);
  }
  return out;
}

/** Pages never split an order, so adding page totals never double-counts an order. */
export function mergePartials(a: Partial, b: Partial): Partial {
  return {
    orders: a.orders + b.orders,
    units: a.units + b.units,
    revenue: round2(a.revenue + b.revenue),
    byMonth: mergeMaps(a.byMonth, b.byMonth),
    byProduct: mergeMaps(a.byProduct, b.byProduct),
    byCustomer: mergeMaps(a.byCustomer, b.byCustomer),
  };
}

export type Report = {
  period: { from: string; to: string };
  total: Totals;
  by_month: { month: string; orders: number; units: number; revenue: number }[];
  top_products: { name: string; orders: number; units: number; revenue: number }[];
  top_customers: { name: string; orders: number; units: number; revenue: number }[];
};

const top = (map: Record<string, Totals>, n: number) =>
  Object.entries(map)
    .map(([name, t]) => ({ name, ...t }))
    .sort((x, y) => y.revenue - x.revenue || x.name.localeCompare(y.name))
    .slice(0, n);

/** The finished report: small enough for the model's context (12 months, 5 products, 5 customers). */
export function finishReport(total: Partial, period: { from: string; to: string }): Report {
  return {
    period,
    total: { orders: total.orders, units: total.units, revenue: total.revenue },
    by_month: Object.entries(total.byMonth)
      .map(([month, t]) => ({ month, ...t }))
      .sort((a, b) => a.month.localeCompare(b.month))
      .slice(-12),
    top_products: top(total.byProduct, 5),
    top_customers: top(total.byCustomer, 5),
  };
}
