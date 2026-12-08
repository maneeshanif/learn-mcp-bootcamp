import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import "../shared/styles.css";
import { AlertIcon } from "../shared/Icons";
import { DataTable, ErrorCard, LoadingCard } from "../shared/components";
import { textOfResult, useWidget } from "../shared/useWidget";

type Item = { product_id: string; name: string; supplier: string; on_hand: number; reorder_point: number; reorder_qty: number; low: boolean };
type Data = { items: Item[] };

const parse = (value: unknown): Data | null => {
  const v = value as Partial<Data> | undefined;
  return v && Array.isArray(v.items) ? (v as Data) : null;
};

/**
 * The stock table (step 21). Shows what list_stock returned. The filters call list_stock again through the host, so the
 * server applies the same company check as when the model called it. The widget never sees another company's rows.
 */
function StockTable() {
  const { app, data, setData, input, failure, connectError } = useWidget("stockroom-stock-table", parse);
  const [lowOnly, setLowOnly] = useState<boolean | null>(null);
  const [name, setName] = useState("");
  const [loading, setLoading] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const activeLow = lowOnly ?? input.low_only === true;

  async function reload(next: { low_only: boolean; name: string }) {
    if (!app || loading) return;
    setLoading(true);
    setProblem(null);
    try {
      const args = { low_only: next.low_only, ...(next.name.trim() ? { name: next.name.trim() } : {}), limit: 100 };
      const result = await app.callServerTool({ name: "list_stock", arguments: args });
      const parsed = parse(result.structuredContent);
      if (result.isError || !parsed) setProblem(textOfResult(result) || "Could not load the stock.");
      else {
        setData(parsed);
        setLowOnly(next.low_only);
      }
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "Could not load the stock.");
    } finally {
      setLoading(false);
    }
  }

  if (connectError) return <ErrorCard text={`Could not connect to the chat: ${connectError.message}`} />;
  if (failure) return <ErrorCard text={failure} />;
  if (!data) return <LoadingCard label="Loading stock levels" lines={5} />;

  const lowCount = data.items.filter((i) => i.low).length;
  return (
    <div className="card">
      <div className="head">
        <h1 className="title">Stock levels</h1>
        <span className="sub">
          {data.items.length} item(s), {lowCount} low
        </span>
      </div>
      <form
        className="toolbar"
        onSubmit={(e) => {
          e.preventDefault();
          void reload({ low_only: activeLow, name });
        }}
      >
        <div className="seg" role="group" aria-label="Which items">
          <button type="button" aria-pressed={!activeLow} onClick={() => reload({ low_only: false, name })} disabled={loading}>
            All items
          </button>
          <button type="button" aria-pressed={activeLow} onClick={() => reload({ low_only: true, name })} disabled={loading}>
            Low only
          </button>
        </div>
        <input className="search" type="search" placeholder="Search a product" aria-label="Search a product" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} disabled={loading} />
      </form>
      {problem && (
        <div className="alert error" role="alert">
          <AlertIcon />
          {problem}
        </div>
      )}
      <div className={loading ? "busy scroll" : "scroll"} aria-busy={loading}>
        <DataTable
          rows={data.items}
          rowKey={(i) => i.product_id}
          empty={activeLow ? "Nothing is at or below its reorder point." : "No products match."}
          columns={[
            { key: "n", header: "Product", render: (i) => i.name },
            { key: "o", header: "On hand", numeric: true, render: (i) => i.on_hand.toLocaleString("en-US") },
            { key: "r", header: "Reorder at", numeric: true, render: (i) => i.reorder_point.toLocaleString("en-US") },
            { key: "s", header: "Supplier", render: (i) => i.supplier },
            { key: "l", header: "Status", render: (i) => <span className={i.low ? "pill low" : "pill ok"}>{i.low ? "Low" : "OK"}</span> },
          ]}
        />
      </div>
      {lowCount > 0 && <p className="hint">Ask "reorder the low items" to open the reorder form.</p>}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <StockTable />
  </StrictMode>,
);
