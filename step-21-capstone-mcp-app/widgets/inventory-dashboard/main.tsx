import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import "../shared/styles.css";
import { AlertIcon } from "../shared/Icons";
import { DataTable, ErrorCard, KpiGrid, LoadingCard, Section } from "../shared/components";
import { fmtDate, rupees, textOfResult, useWidget } from "../shared/useWidget";

type Item = { product_id: string; name: string; supplier: string; on_hand: number; reorder_point: number; low: boolean };
type Po = { po_id: string; po_ref: string; supplier: string; status: string; created: string; lines: number; total: number };
type Data = { kpis: { products: number; low_items: number; units_on_hand: number; open_pos: number }; low_items: Item[]; recent_orders: Po[] };

const parse = (value: unknown): Data | null => {
  const v = value as Partial<Data> | undefined;
  return v && v.kpis && Array.isArray(v.low_items) && Array.isArray(v.recent_orders) ? (v as Data) : null;
};

/** The inventory dashboard (step 21): one screen for "how is the stockroom?". Refresh calls the same tool again. */
function InventoryDashboard() {
  const { app, data, setData, failure, connectError } = useWidget("stockroom-inventory-dashboard", parse);
  const [loading, setLoading] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function refresh() {
    if (!app || loading) return;
    setLoading(true);
    setProblem(null);
    try {
      const result = await app.callServerTool({ name: "show_inventory_dashboard", arguments: {} });
      const parsed = parse(result.structuredContent);
      if (result.isError || !parsed) setProblem(textOfResult(result) || "Could not refresh the dashboard.");
      else setData(parsed);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "Could not refresh the dashboard.");
    } finally {
      setLoading(false);
    }
  }

  if (connectError) return <ErrorCard text={`Could not connect to the chat: ${connectError.message}`} />;
  if (failure) return <ErrorCard text={failure} />;
  if (!data) return <LoadingCard label="Loading the inventory dashboard" lines={5} />;

  const k = data.kpis;
  return (
    <div className="card">
      <div className="head">
        <h1 className="title">Inventory dashboard</h1>
        <button type="button" className="btn ghost" onClick={refresh} disabled={loading}>
          {loading ? "Refreshing…" : "Refresh"}
        </button>
      </div>
      {problem && (
        <div className="alert error" role="alert">
          <AlertIcon />
          {problem}
        </div>
      )}
      <div className={loading ? "busy" : undefined} aria-busy={loading}>
        {/* Inventory numbers are a snapshot, so there is no earlier period to compare with: the cards say so in words. */}
        <KpiGrid
          items={[
            { label: "Products tracked", value: k.products.toLocaleString("en-US"), changePct: null, note: "Right now" },
            { label: "Low on stock", value: k.low_items.toLocaleString("en-US"), changePct: null, note: k.low_items ? "At or below reorder point" : "Nothing to reorder" },
            { label: "Units on hand", value: k.units_on_hand.toLocaleString("en-US"), changePct: null, note: "All products" },
            { label: "Open purchase orders", value: k.open_pos.toLocaleString("en-US"), changePct: null, note: "Waiting for delivery" },
          ]}
        />
        <div className="dash-grid">
          <Section title="Most below reorder point">
            <DataTable
              rows={data.low_items}
              rowKey={(i) => i.product_id}
              empty="Nothing is low. Good."
              columns={[
                { key: "n", header: "Product", render: (i) => i.name },
                { key: "o", header: "On hand", numeric: true, render: (i) => i.on_hand.toLocaleString("en-US") },
                { key: "r", header: "Reorder at", numeric: true, render: (i) => i.reorder_point.toLocaleString("en-US") },
              ]}
            />
          </Section>
          <Section title="Latest purchase orders">
            <DataTable
              rows={data.recent_orders}
              rowKey={(o) => o.po_id}
              empty="No purchase orders yet."
              columns={[
                { key: "d", header: "Date", render: (o) => fmtDate(o.created) },
                { key: "r", header: "Order", render: (o) => o.po_ref },
                { key: "s", header: "Status", render: (o) => <span className={o.status === "open" ? "pill" : "pill ok"}>{o.status}</span> },
                { key: "t", header: "Total", numeric: true, render: (o) => rupees(o.total) },
              ]}
            />
          </Section>
        </div>
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <InventoryDashboard />
  </StrictMode>,
);
