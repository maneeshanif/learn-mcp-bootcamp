import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import "../shared/styles.css";
import { AlertIcon } from "../shared/Icons";
import { compact, rupees, textOfResult, useWidget } from "../shared/useWidget";

type Group = { label: string; orders: number; units: number; revenue: number };
type Summary = { group_by: string; groups: Group[]; total: { orders: number; units: number; revenue: number }; omitted_groups: boolean };
type GroupBy = "month" | "product" | "customer";
type Metric = "revenue" | "orders";

function parseSummary(value: unknown): Summary | null {
  const v = value as Partial<Summary> | undefined;
  if (!v || !Array.isArray(v.groups) || !v.total) return null;
  return v as Summary;
}

const GROUPS: { id: GroupBy; label: string }[] = [
  { id: "month", label: "Month" },
  { id: "product", label: "Product" },
  { id: "customer", label: "Customer" },
];

function SalesChart() {
  const { app, data, setData, input, failure, connectError } = useWidget("stockroom-sales-chart", parseSummary);
  const [metric, setMetric] = useState<Metric>("revenue");
  const [loading, setLoading] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  // Switching the grouping calls get_sales_summary again through the host, with the date range the model asked for.
  async function regroup(group_by: GroupBy) {
    if (!app || loading) return;
    setLoading(true);
    setProblem(null);
    try {
      const { date_from, date_to, limit } = input as { date_from?: string; date_to?: string; limit?: number };
      const result = await app.callServerTool({ name: "get_sales_summary", arguments: { group_by, date_from, date_to, limit } });
      const next = parseSummary(result.structuredContent);
      if (result.isError || !next) setProblem(textOfResult(result) || "Could not load the summary.");
      else setData(next);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "Could not load the summary.");
    } finally {
      setLoading(false);
    }
  }

  if (connectError) return <ErrorCard text={`Could not connect to the chat: ${connectError.message}`} />;
  if (failure) return <ErrorCard text={failure} />;
  if (!data)
    return (
      <div className="card skel" aria-busy="true" aria-label="Loading the chart">
        <i style={{ width: "40%", height: 18 }} />
        <i />
        <i style={{ width: "85%" }} />
        <i style={{ width: "60%" }} />
      </div>
    );

  const groupBy = (GROUPS.find((g) => g.id === data.group_by)?.id ?? "month") as GroupBy;
  const value = (g: Group) => (metric === "revenue" ? g.revenue : g.orders);
  const format = (n: number) => (metric === "revenue" ? rupees(n) : `${n.toLocaleString("en-US")} ${n === 1 ? "order" : "orders"}`);
  const max = Math.max(1, ...data.groups.map(value));
  const whole = metric === "revenue" ? data.total.revenue : data.total.orders;
  const share = (g: Group) => (whole > 0 ? Math.round((value(g) / whole) * 100) : 0);
  const topIndex = data.groups.reduce((best, g, i, all) => (value(g) > value(all[best]!) ? i : best), 0);
  const top = data.groups[topIndex];
  const range = input.date_from || input.date_to ? `${input.date_from ?? "the start"} to ${input.date_to ?? "today"}` : null;

  return (
    <div className="card">
      <div className="head">
        <h1 className="title">
          {metric === "revenue" ? "Revenue" : "Orders"} by {groupBy}
        </h1>
        <span className="sub">
          {rupees(data.total.revenue)} from {data.total.orders} orders{range ? `, ${range}` : ""}
        </span>
      </div>
      <div className="toolbar">
        <div className="seg" role="group" aria-label="Group by">
          {GROUPS.map((g) => (
            <button key={g.id} type="button" aria-pressed={groupBy === g.id} onClick={() => regroup(g.id)} disabled={loading}>
              {g.label}
            </button>
          ))}
        </div>
        <div className="seg" role="group" aria-label="Measure">
          <button type="button" aria-pressed={metric === "revenue"} onClick={() => setMetric("revenue")}>
            Revenue
          </button>
          <button type="button" aria-pressed={metric === "orders"} onClick={() => setMetric("orders")}>
            Orders
          </button>
        </div>
      </div>
      {problem && (
        <div className="alert error" role="alert">
          <AlertIcon />
          {problem}
        </div>
      )}
      {top && data.groups.length > 1 && (
        <p className="insight">
          <strong>{top.label}</strong> leads with {format(value(top))}, {share(top)}% of the total.
        </p>
      )}
      <div className={loading ? "busy" : undefined} aria-busy={loading}>
        {data.groups.length === 0 ? (
          <div className="empty">
            <strong>No sales in this range</strong>
            Try a wider date range.
          </div>
        ) : groupBy === "month" ? (
          <div role="img" aria-label={`${metric} by month`} key={`m-${metric}`}>
            <div className="plot">
              {data.groups.map((g, i) => (
                <div className={`col${i === topIndex ? " top" : ""}`} key={g.label} title={`${g.label}: ${format(value(g))}`}>
                  <span className="col-num">{metric === "revenue" ? compact(g.revenue) : g.orders}</span>
                  <div className="col-fill" style={{ height: `${Math.max(2, (value(g) / max) * 82)}%`, ["--i" as string]: i }} />
                </div>
              ))}
            </div>
            <div className="col-names">
              {data.groups.map((g) => (
                <div key={g.label}>{g.label}</div>
              ))}
            </div>
          </div>
        ) : (
          <div className="rank" role="img" aria-label={`${metric} by ${groupBy}`} key={`r-${groupBy}-${metric}`}>
            {data.groups.map((g, i) => (
              <div className={`rank-row${i === topIndex ? " top" : ""}`} key={g.label} title={`${g.label}: ${format(value(g))}`}>
                <span className="rank-label">{g.label}</span>
                <div className="rank-track">
                  <div className="rank-fill" style={{ width: `${(value(g) / max) * 100}%`, ["--i" as string]: i }} />
                </div>
                <span className="rank-value">{metric === "revenue" ? rupees(g.revenue) : g.orders}</span>
                <span className="rank-share">{share(g)}%</span>
              </div>
            ))}
          </div>
        )}
      </div>
      {/* The same numbers as a table for screen readers, since the bars are only a picture. */}
      <table className="sr-only">
        <caption>
          {metric} by {groupBy}
        </caption>
        <tbody>
          {data.groups.map((g) => (
            <tr key={g.label}>
              <td>{g.label}</td>
              <td>{format(value(g))}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {data.omitted_groups && <p className="muted" style={{ margin: "12px 0 0" }}>Only the top groups are shown. The total above includes everything.</p>}
    </div>
  );
}

function ErrorCard({ text }: { text: string }) {
  return (
    <div className="card">
      <div className="alert error" role="alert">
        <AlertIcon />
        {text}
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <SalesChart />
  </StrictMode>,
);
