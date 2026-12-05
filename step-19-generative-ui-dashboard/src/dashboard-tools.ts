import type { McpServer } from "@modelcontextprotocol/server";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import { forTenant, type TenantDatabase } from "./db";
import type { Tenant } from "./tenant";
import { LIST_ORDERS_SQL, SUMMARY_TOTAL_SQL, summarySql } from "./queries";
import { buildKpis, customBounds, monthStartBack, periodBounds, PERIODS, type Totals } from "./dashboard";
import { WIDGETS } from "./widgets";

type Helpers = {
  toolError: (text: string) => { isError: true; content: { type: "text"; text: string }[] };
  safely: <T>(action: string, work: () => Promise<T>) => Promise<T | { isError: true; content: { type: "text"; text: string }[] }>;
};

type GroupRow = { label: string; orders: number; units: number; revenue: number };
type OrderRow = { order_id: string; order_ref: string; order_date: string; customer: string; items: number; total: number };

const KpiSchema = z.object({
  id: z.enum(["revenue", "orders", "units", "avg_order"]),
  label: z.string(),
  format: z.enum(["money", "count"]),
  value: z.number(),
  previous: z.number().nullable(),
  change_pct: z.number().nullable().describe("Percent change against the previous period, or null when there is nothing to compare with."),
});
const GroupSchema = z.object({ label: z.string(), orders: z.number(), units: z.number(), revenue: z.number() });
const periodInput = {
  period: z.enum(PERIODS).optional().describe("The period to show. Defaults to this_month. Ignored when both date_from and date_to are given."),
  date_from: z.iso.date().optional().describe("Start of a custom range, YYYY-MM-DD. Use together with date_to."),
  date_to: z.iso.date().optional().describe("End of a custom range, YYYY-MM-DD, inclusive."),
};

/**
 * The dashboard tools (step 19). Both are read-only and take no company or user: the company comes from the verified
 * token through forTenant, and every query is the same fixed, org-filtered SQL the step 6 tools already use (no new SQL).
 *  - get_sales_kpis: four headline numbers with their change, shown as KPI cards.
 *  - show_sales_dashboard: one screen with the KPIs, a six-month trend, a top-5 ranking and the latest orders.
 */
export function registerDashboardTools(server: McpServer, tenant: TenantDatabase, identity: Tenant, { toolError, safely }: Helpers): void {
  const resolve = (period: (typeof PERIODS)[number] | undefined, date_from?: string, date_to?: string) => {
    const today = new Date().toISOString().slice(0, 10);
    if (date_from || date_to) {
      if (!date_from || !date_to) return null;
      if (date_from > date_to) return null;
      return customBounds(date_from, date_to);
    }
    return periodBounds(period ?? "this_month", today);
  };
  const badRange = () => toolError("For a custom range give BOTH date_from and date_to (YYYY-MM-DD), with date_from not after date_to. Or use `period` instead.");

  registerAppTool(
    server,
    "get_sales_kpis",
    {
      title: "Sales KPIs",
      description:
        "The four headline numbers for a period (revenue, orders, units sold, average order) each with its change in percent against " +
        "the period just before it, plus the top customer and top product. Choose `period` (this_month, last_month, last_30_days, " +
        "this_year, last_year, all_time) or give both date_from and date_to. Where the app can show screens it opens KPI CARDS. " +
        "Use it for quick questions like 'how are we doing', 'are sales up', 'what is our average order'. For a full picture " +
        "(trend, ranking and recent orders on one screen) use show_sales_dashboard; for a ranking or month-by-month chart use get_sales_summary. Read-only.",
      inputSchema: z.object(periodInput),
      outputSchema: z.object({
        period: z.string(),
        from: z.string().nullable(),
        to: z.string().nullable(),
        compared_with: z.object({ from: z.string().nullable(), to: z.string().nullable() }).nullable(),
        kpis: z.array(KpiSchema),
        top_customer: GroupSchema.nullable(),
        top_product: GroupSchema.nullable(),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: WIDGETS.kpiCards.uri } },
    },
    async ({ period, date_from, date_to }) => {
      const bounds = resolve(period, date_from, date_to);
      if (!bounds) return badRange();
      return safely("calculate the KPIs", async () => {
        const { now, before, topCustomer, topProduct } = await forTenant(tenant, async (client) => {
          const cur = [bounds.current.from, bounds.current.to];
          const now = (await client.query<Totals>(SUMMARY_TOTAL_SQL, [identity.orgId, ...cur])).rows[0]!;
          const before = bounds.previous ? (await client.query<Totals>(SUMMARY_TOTAL_SQL, [identity.orgId, bounds.previous.from, bounds.previous.to])).rows[0]! : null;
          const topCustomer = (await client.query<GroupRow>(summarySql("customer"), [identity.orgId, ...cur, 1])).rows[0] ?? null;
          const topProduct = (await client.query<GroupRow>(summarySql("product"), [identity.orgId, ...cur, 1])).rows[0] ?? null;
          return { now, before, topCustomer, topProduct };
        });
        const kpis = buildKpis(now, before);
        const text = [
          `${bounds.label}${bounds.current.from ? ` (${bounds.current.from} to ${bounds.current.to})` : ""}:`,
          ...kpis.map((k) => `- ${k.label}: ${k.format === "money" ? `Rs ${k.value}` : k.value}${k.change_pct === null ? "" : ` (${k.change_pct > 0 ? "+" : ""}${k.change_pct}% vs the previous period)`}`),
          topCustomer ? `Top customer: ${topCustomer.label} (Rs ${topCustomer.revenue})` : "No sales in this period.",
          topProduct ? `Top product: ${topProduct.label} (Rs ${topProduct.revenue})` : "",
        ]
          .filter(Boolean)
          .join("\n");
        return {
          content: [{ type: "text" as const, text }],
          structuredContent: { period: bounds.label, from: bounds.current.from, to: bounds.current.to, compared_with: bounds.previous, kpis, top_customer: topCustomer, top_product: topProduct },
        };
      });
    },
  );

  registerAppTool(
    server,
    "show_sales_dashboard",
    {
      title: "Sales dashboard",
      description:
        "ONE screen that answers 'how are sales going?': the KPI cards for a period, a six-month revenue trend, a top-5 ranking by " +
        "customers or products (choose with `focus`) and the five latest orders. Choose `period` (default this_month) or give both date_from and date_to. " +
        "Use it when the user asks for a dashboard, an overview, a snapshot or 'show me everything'. For just the numbers use get_sales_kpis; " +
        "to browse or filter orders use list_orders; to regroup or page through a chart use get_sales_summary. Where the app cannot show screens " +
        "the text gives the same figures. Read-only.",
      inputSchema: z.object({ ...periodInput, focus: z.enum(["customers", "products"]).optional().describe("What the top-5 ranking is about. Defaults to customers.") }),
      outputSchema: z.object({
        period: z.string(),
        from: z.string().nullable(),
        to: z.string().nullable(),
        focus: z.enum(["customers", "products"]),
        kpis: z.array(KpiSchema),
        trend: z.array(GroupSchema),
        ranking: z.array(GroupSchema),
        recent_orders: z.array(z.object({ order_id: z.string(), order_ref: z.string(), order_date: z.string(), customer: z.string(), items: z.number(), total: z.number() })),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: WIDGETS.salesDashboard.uri } },
    },
    async ({ period, date_from, date_to, focus }) => {
      const bounds = resolve(period, date_from, date_to);
      if (!bounds) return badRange();
      const chosen = focus ?? "customers";
      return safely("build the dashboard", async () => {
        const data = await forTenant(tenant, async (client) => {
          const cur = [bounds.current.from, bounds.current.to];
          const now = (await client.query<Totals>(SUMMARY_TOTAL_SQL, [identity.orgId, ...cur])).rows[0]!;
          const before = bounds.previous ? (await client.query<Totals>(SUMMARY_TOTAL_SQL, [identity.orgId, bounds.previous.from, bounds.previous.to])).rows[0]! : null;
          // The trend always shows the six months up to the end of the period, whatever the period is.
          const trendEnd = bounds.current.to ?? new Date().toISOString().slice(0, 10);
          const trend = (await client.query<GroupRow>(summarySql("month"), [identity.orgId, monthStartBack(trendEnd, 5), trendEnd, 6])).rows.reverse();
          const ranking = (await client.query<GroupRow>(summarySql(chosen === "customers" ? "customer" : "product"), [identity.orgId, ...cur, 5])).rows;
          const recent = (await client.query<OrderRow>(LIST_ORDERS_SQL, [identity.orgId, ...cur, null, null, null, null, 5])).rows;
          return { kpis: buildKpis(now, before), trend, ranking, recent };
        });
        const revenue = data.kpis[0]!;
        const text = [
          `Dashboard, ${bounds.label}: revenue Rs ${revenue.value}${revenue.change_pct === null ? "" : ` (${revenue.change_pct > 0 ? "+" : ""}${revenue.change_pct}% vs the previous period)`}, ${data.kpis[1]!.value} orders.`,
          `Top ${chosen}: ${data.ranking.map((g) => `${g.label} (Rs ${g.revenue})`).join(", ") || "none"}.`,
          `Latest orders: ${data.recent.map((o) => `${o.order_ref} ${o.customer} Rs ${o.total}`).join("; ") || "none"}.`,
        ].join("\n");
        return {
          content: [{ type: "text" as const, text }],
          structuredContent: { period: bounds.label, from: bounds.current.from, to: bounds.current.to, focus: chosen, kpis: data.kpis, trend: data.trend, ranking: data.ranking, recent_orders: data.recent },
        };
      });
    },
  );
}
