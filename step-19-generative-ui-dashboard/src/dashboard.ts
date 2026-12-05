/**
 * Pure helpers for the dashboard tools (step 19): which dates a named period means, how a change is worked out,
 * and the shape of a KPI. No database and no clock in here: the caller passes "today", so a test can fix it.
 */
export const PERIODS = ["this_month", "last_month", "last_30_days", "this_year", "last_year", "all_time"] as const;
export type Period = (typeof PERIODS)[number];

export type Range = { from: string | null; to: string | null };
export type PeriodBounds = { label: string; current: Range; previous: Range | null };

/** A YYYY-MM-DD string from numbers. Date.UTC copes with a month or day outside its range (month 0 = the December before). */
const ymd = (year: number, month0: number, day: number): string => new Date(Date.UTC(year, month0, day)).toISOString().slice(0, 10);

/**
 * The dates a named period covers, and the period just before it of the same kind (to compare against).
 * `today` is a YYYY-MM-DD string. A period still running ends today, so "this month" is compared with the whole of last month.
 */
export function periodBounds(period: Period, today: string): PeriodBounds {
  const [y, m] = today.split("-").map(Number) as [number, number];
  const m0 = m - 1;
  switch (period) {
    case "this_month":
      return { label: "This month", current: { from: ymd(y, m0, 1), to: today }, previous: { from: ymd(y, m0 - 1, 1), to: ymd(y, m0, 0) } };
    case "last_month":
      return { label: "Last month", current: { from: ymd(y, m0 - 1, 1), to: ymd(y, m0, 0) }, previous: { from: ymd(y, m0 - 2, 1), to: ymd(y, m0 - 1, 0) } };
    case "last_30_days": {
      const start = new Date(`${today}T00:00:00Z`);
      start.setUTCDate(start.getUTCDate() - 29);
      const from = start.toISOString().slice(0, 10);
      const prevEnd = new Date(start);
      prevEnd.setUTCDate(prevEnd.getUTCDate() - 1);
      const prevStart = new Date(prevEnd);
      prevStart.setUTCDate(prevStart.getUTCDate() - 29);
      return { label: "Last 30 days", current: { from, to: today }, previous: { from: prevStart.toISOString().slice(0, 10), to: prevEnd.toISOString().slice(0, 10) } };
    }
    case "this_year":
      return { label: "This year", current: { from: ymd(y, 0, 1), to: today }, previous: { from: ymd(y - 1, 0, 1), to: ymd(y - 1, m0, Number(today.slice(8, 10))) } };
    case "last_year":
      return { label: "Last year", current: { from: ymd(y - 1, 0, 1), to: ymd(y - 1, 11, 31) }, previous: { from: ymd(y - 2, 0, 1), to: ymd(y - 2, 11, 31) } };
    case "all_time":
      return { label: "All time", current: { from: null, to: null }, previous: null };
  }
}

/** A custom range the caller typed (both ends), compared with the same number of days just before it. */
export function customBounds(from: string, to: string): PeriodBounds {
  const start = new Date(`${from}T00:00:00Z`);
  const end = new Date(`${to}T00:00:00Z`);
  const days = Math.round((end.getTime() - start.getTime()) / 86_400_000) + 1;
  const prevEnd = new Date(start);
  prevEnd.setUTCDate(prevEnd.getUTCDate() - 1);
  const prevStart = new Date(prevEnd);
  prevStart.setUTCDate(prevStart.getUTCDate() - (days - 1));
  return { label: `${from} to ${to}`, current: { from, to }, previous: { from: prevStart.toISOString().slice(0, 10), to: prevEnd.toISOString().slice(0, 10) } };
}

/** The first day of the month `back` months before the month of `date`. The trend chart starts there. */
export function monthStartBack(date: string, back: number): string {
  const [y, m] = date.split("-").map(Number) as [number, number];
  return ymd(y, m - 1 - back, 1);
}

/** Percent change from `previous` to `current`, one decimal, or null when there is nothing to compare with. */
export function changePct(current: number, previous: number | null): number | null {
  if (previous === null || previous === 0) return null;
  return Math.round(((current - previous) / previous) * 1000) / 10;
}

export type Totals = { orders: number; units: number; revenue: number };
export type Kpi = { id: "revenue" | "orders" | "units" | "avg_order"; label: string; format: "money" | "count"; value: number; previous: number | null; change_pct: number | null };

/** The four headline numbers, each with its change against the previous period (null when there is no previous period or it was zero). */
export function buildKpis(now: Totals, before: Totals | null): Kpi[] {
  const avg = (t: Totals) => (t.orders > 0 ? Math.round((t.revenue / t.orders) * 100) / 100 : 0);
  const one = (id: Kpi["id"], label: string, format: Kpi["format"], value: number, previous: number | null): Kpi => ({ id, label, format, value, previous, change_pct: changePct(value, previous) });
  return [
    one("revenue", "Revenue", "money", now.revenue, before ? before.revenue : null),
    one("orders", "Orders", "count", now.orders, before ? before.orders : null),
    one("units", "Units sold", "count", now.units, before ? before.units : null),
    one("avg_order", "Average order", "money", avg(now), before ? avg(before) : null),
  ];
}
