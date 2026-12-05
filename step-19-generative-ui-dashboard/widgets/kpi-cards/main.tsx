import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../shared/styles.css";
import { ErrorCard, KpiGrid, LoadingCard } from "../shared/components";
import { rupees, useWidget } from "../shared/useWidget";

type Kpi = { id: string; label: string; format: "money" | "count"; value: number; change_pct: number | null };
type Group = { label: string; revenue: number };
type Data = { period: string; from: string | null; to: string | null; kpis: Kpi[]; top_customer: Group | null; top_product: Group | null };

function parse(value: unknown): Data | null {
  const v = value as Partial<Data> | undefined;
  return v && Array.isArray(v.kpis) ? (v as Data) : null;
}

function KpiCards() {
  const { data, failure, connectError } = useWidget("stockroom-kpi-cards", parse);
  if (connectError) return <ErrorCard text={`Could not connect to the chat: ${connectError.message}`} />;
  if (failure) return <ErrorCard text={failure} />;
  if (!data) return <LoadingCard label="Loading the numbers" lines={2} />;
  const range = data.from ? `${data.from} to ${data.to}` : "all orders";
  return (
    <div className="card">
      <div className="head">
        <h1 className="title">{data.period}</h1>
        <span className="sub">{range}</span>
      </div>
      <KpiGrid
        items={data.kpis.map((k) => ({ label: k.label, value: k.format === "money" ? rupees(k.value) : k.value.toLocaleString("en-US"), changePct: k.change_pct }))}
      />
      {(data.top_customer || data.top_product) && (
        <p className="insight" style={{ margin: "14px 0 0" }}>
          {data.top_customer && (
            <>
              Top customer <strong>{data.top_customer.label}</strong> ({rupees(data.top_customer.revenue)}).{" "}
            </>
          )}
          {data.top_product && (
            <>
              Top product <strong>{data.top_product.label}</strong> ({rupees(data.top_product.revenue)}).
            </>
          )}
        </p>
      )}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <KpiCards />
  </StrictMode>,
);
