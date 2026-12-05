/**
 * The plans (step 20). Limits are in USAGE UNITS per calendar month (UTC), counted per company:
 *   - an ordinary tool call = 1 unit;
 *   - a heavy action costs more (a long report, an import): see heavyUnits().
 * A unit is sized so a plan's price covers what it costs us (see BILLING.md for the arithmetic): Neon compute and storage, Workers
 * requests and CPU, Durable Object requests, Queue and Workflow steps, and Workers AI for search. Keep this table and BILLING.md in step.
 */
export const PLAN_IDS = ["free", "pro", "business"] as const;
export type PlanId = (typeof PLAN_IDS)[number];
export type PaidPlanId = Exclude<PlanId, "free">;

export type Plan = {
  id: PlanId;
  label: string;
  monthlyUnits: number;
  /** Reports and imports run in the background (Workflows, Queues). They cost us the most, so the free plan has none. */
  background: boolean;
  /** US dollars per month, shown to people. The REAL price is the Stripe price (STRIPE_PRICE_*), which must match. */
  priceUsd: number;
};

export const PLANS: Record<PlanId, Plan> = {
  free: { id: "free", label: "Free", monthlyUnits: 100, background: false, priceUsd: 0 },
  pro: { id: "pro", label: "Pro", monthlyUnits: 5_000, background: true, priceUsd: 29 },
  business: { id: "business", label: "Business", monthlyUnits: 50_000, background: true, priceUsd: 199 },
};

/** A heavy action that would use at least this share of the month's units (5%) is confirmed with the person first. */
export const HEAVY_SHARE = 0.05;

/** Tools that always work, even over the limit, so a company at its limit can still see why and upgrade. */
export const UNMETERED_TOOLS = new Set(["get_my_plan", "upgrade_plan", "list_my_companies"]);

/** Tools that check and spend their units themselves, after the person confirmed (see heavyAction in billing.ts). */
export const HEAVY_TOOLS = new Set(["start_sales_report", "generate_sales_report"]);

/** Units a heavy action costs: 10 to start plus 1 for every day it covers. A year is 10 + 365 = 375. On Pro (5,000 units) that is 7.5% of the month, so it is confirmed first. */
export function reportUnits(from: string, to: string): number {
  const days = Math.max(0, (Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;
  return 10 + Math.ceil(days);
}

/** The calendar month a usage count belongs to, in UTC: "2026-12". */
export const monthKey = (now: Date = new Date()): string => now.toISOString().slice(0, 7);

/** May this account run background work (reports, imports) right now? A past-due or cancelled account may not. */
export function allowsBackground(plan: PlanId, status: string): boolean {
  return PLANS[plan].background && status === "active";
}

/** The first moment of next month (UTC), as a date string: when the count starts again. */
export function nextReset(now: Date = new Date()): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString().slice(0, 10);
}
