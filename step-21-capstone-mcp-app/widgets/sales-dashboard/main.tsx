import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import "../shared/styles.css";
import { AlertIcon } from "../shared/Icons";
import { BarChart, DataTable, ErrorCard, KpiGrid, LoadingCard, Section } from "../shared/components";
import { compact, fmtDate, rupees, textOfResult, useWidget } from "../shared/useWidget";

type Kpi = { id: string; label: string; format: "money" | "count"; value: number; change_pct: number | null };
type Group = { label: string; orders: number; units: number; revenue: number };
type Order = { order_id: string; order_ref: string; order_date: string; customer: string; items: number; total: number };
type Data = { period: string; from: string | null; to: string | null; focus: "customers" | "products"; kpis: Kpi[]; trend: Group[]; ranking: Group[]; recent_orders: Order[] };

const PERIODS = [
  { id: "this_month", label: "This month" },
  { id: "last_month", label: "Last month" },
  { id: "last_30_days", label: "30 days" },
  { id: "this_year", label: "This year" },
] as const;

function parse(value: unknown): Data | null {
  const v = value as Partial<Data> | undefined;
  return v && Array.isArray(v.kpis) && Array.isArray(v.trend) ? (v as Data) : null;
}

function Dashboard() {
  const { app, data, setData, input, failure, connectError } = useWidget("stockroom-sales-dashboard", parse);
  const [period, setPeriod] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  // Changing the period or the focus asks the server again, through the host: the same tool, the same company check.
  async function reload(next: { period?: string; focus?: "customers" | "products" }) {
    if (!app || loading) return;
    setLoading(true);
    setProblem(null);
    try {
      const args = { period: next.period ?? period ?? (input.period as string | undefined) ?? "this_month", focus: next.focus ?? data?.focus ?? "customers" };
      const result = await app.callServerTool({ name: "show_sales_dashboard", arguments: args });
      const parsed = parse(result.structuredContent);
      if (result.isError || !parsed) setProblem(textOfResult(result) || "Could not load the dashboard.");
      else {
        setData(parsed);
        if (next.period) setPeriod(next.period);
      }
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "Could not load the dashboard.");
    } finally {
      setLoading(false);
    }
  }

  if (connectError) return <ErrorCard text={`Could not connect to the chat: ${connectError.message}`} />;
  if (failure) return <ErrorCard text={failure} />;
  if (!data) return <LoadingCard label="Loading the dashboard" lines={5} />;

  const activePeriod = period ?? (input.period as string | undefined) ?? (input.date_from ? "" : "this_month");
  const total = data.ranking.reduce((s, g) => s + g.revenue, 0);
  return (
    <div className="card">
      <div className="head">
        <h1 className="title">Sales dashboard</h1>
        <span className="sub">
          {data.period}
          {data.from ? `, ${data.from} to ${data.to}` : ""}
        </span>
      </div>
      <div className="toolbar">
        <div className="seg" role="group" aria-label="Period">
          {PERIODS.map((p) => (
            <button key={p.id} type="button" aria-pressed={activePeriod === p.id} onClick={() => reload({ period: p.id })} disabled={loading}>
              {p.label}
            </button>
          ))}
        </div>
        <div className="seg" role="group" aria-label="Ranking">
          <button type="button" aria-pressed={data.focus === "customers"} onClick={() => reload({ focus: "customers" })} disabled={loading}>
            Customers
          </button>
          <button type="button" aria-pressed={data.focus === "products"} onClick={() => reload({ focus: "products" })} disabled={loading}>
            Products
          </button>
        </div>
      </div>
      {problem && (
        <div className="alert error" role="alert">
          <AlertIcon />
          {problem}
        </div>
      )}
      <div className={loading ? "busy" : undefined} aria-busy={loading}>
        <KpiGrid items={data.kpis.map((k) => ({ label: k.label, value: k.format === "money" ? rupees(k.value) : k.value.toLocaleString("en-US"), changePct: k.change_pct }))} />
        <div className="dash-grid">
          <Section title="Revenue, last six months">
            {data.trend.length === 0 ? (
              <p className="muted">No sales in these months.</p>
            ) : (
              <BarChart variant="columns" ariaLabel="Revenue by month" caption="Revenue by month" items={data.trend.map((g) => ({ label: g.label, value: g.revenue, short: compact(g.revenue), full: rupees(g.revenue) }))} />
            )}
          </Section>
          <Section title={data.focus === "customers" ? "Top customers" : "Top products"} hint="by revenue">
            {data.ranking.length === 0 ? (
              <p className="muted">No sales in this period.</p>
            ) : (
              <BarChart
                variant="rows"
                ariaLabel={`Top ${data.focus}`}
                caption={`Top ${data.focus} by revenue`}
                items={data.ranking.map((g) => ({ label: g.label, value: g.revenue, short: rupees(g.revenue), full: rupees(g.revenue), share: total > 0 ? Math.round((g.revenue / total) * 100) : 0 }))}
              />
            )}
          </Section>
        </div>
        <Section title="Latest orders">
          <DataTable
            rows={data.recent_orders}
            rowKey={(o) => o.order_id}
            empty="No orders in this period."
            columns={[
              { key: "d", header: "Date", render: (o) => fmtDate(o.order_date) },
              { key: "r", header: "Order", render: (o) => o.order_ref },
              { key: "c", header: "Customer", render: (o) => o.customer },
              { key: "t", header: "Total", numeric: true, render: (o) => rupees(o.total) },
            ]}
          />
        </Section>
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Dashboard />
  </StrictMode>,
);
