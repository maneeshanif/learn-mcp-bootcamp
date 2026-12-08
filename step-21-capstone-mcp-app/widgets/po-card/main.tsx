import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import "../shared/styles.css";
import { AlertIcon, CheckIcon } from "../shared/Icons";
import { ErrorCard, LoadingCard } from "../shared/components";
import { fmtDate, rupees, textOfResult, useWidget } from "../shared/useWidget";

type Po = {
  po_ref: string;
  supplier: string;
  status: "open" | "received" | "cancelled";
  created: string;
  received: string | null;
  lines: { product: string; quantity: number; unit_cost: number }[];
  total: number;
  units_added?: number;
};

const parse = (value: unknown): Po | null => {
  const v = value as Partial<Po> | undefined;
  return v && typeof v.po_ref === "string" && Array.isArray(v.lines) ? (v as Po) : null;
};

/**
 * The purchase-order card (step 21). Shown by get_purchase_order, create_purchase_order and receive_purchase_order.
 * "Mark received" calls receive_purchase_order through the host: the server locks the order and refuses a second receive,
 * so a double click cannot add the stock twice.
 */
function PoCard() {
  const { app, data, setData, failure, connectError } = useWidget("stockroom-po-card", parse);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [justReceived, setJustReceived] = useState<number | null>(null);

  async function receive() {
    if (!app || !data || busy) return;
    setBusy(true);
    setProblem(null);
    try {
      const result = await app.callServerTool({ name: "receive_purchase_order", arguments: { po_ref: data.po_ref } });
      const parsed = parse(result.structuredContent);
      if (result.isError || !parsed) {
        setProblem(textOfResult(result) || "The delivery was not recorded.");
        return;
      }
      setData(parsed);
      setJustReceived(parsed.units_added ?? null);
      await app
        .updateModelContext({ content: [{ type: "text", text: `The user marked ${parsed.po_ref} as received from the purchase-order card; ${parsed.units_added ?? 0} unit(s) were added to stock.` }] })
        .catch(() => {});
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "The delivery was not recorded.");
    } finally {
      setBusy(false);
    }
  }

  if (connectError) return <ErrorCard text={`Could not connect to the chat: ${connectError.message}`} />;
  if (failure) return <ErrorCard text={failure} />;
  if (!data) return <LoadingCard label="Loading the purchase order" lines={4} />;

  const units = data.lines.reduce((s, l) => s + l.quantity, 0);
  return (
    <div className="card">
      <div className="receipt-head">
        {data.status === "received" && (
          <span className="badge">
            <CheckIcon />
          </span>
        )}
        <div>
          <h1 className="title">{data.po_ref}</h1>
          <span className="sub">Purchase order from {data.supplier}</span>
        </div>
      </div>
      {justReceived !== null && (
        <div className="alert ok" role="status">
          <CheckIcon />
          Delivery recorded: {justReceived.toLocaleString("en-US")} unit(s) added to stock.
        </div>
      )}
      {problem && (
        <div className="alert error" role="alert">
          <AlertIcon />
          {problem}
        </div>
      )}
      <dl className="facts">
        <div>
          <dt>Status</dt>
          <dd>
            <span className={data.status === "received" ? "pill ok" : data.status === "cancelled" ? "pill low" : "pill"}>{data.status}</span>
          </dd>
        </div>
        <div>
          <dt>Created</dt>
          <dd>{fmtDate(data.created)}</dd>
        </div>
        <div>
          <dt>Received</dt>
          <dd>{data.received ? fmtDate(data.received) : "Not yet"}</dd>
        </div>
        <div>
          <dt>Units</dt>
          <dd>{units.toLocaleString("en-US")}</dd>
        </div>
      </dl>
      <div className="rlines">
        {data.lines.map((l) => (
          <div className="rl" key={l.product}>
            <span>
              {l.product}
              <span className="sub">
                {l.quantity.toLocaleString("en-US")} × {rupees(l.unit_cost)}
              </span>
            </span>
            <span>{rupees(l.quantity * l.unit_cost)}</span>
          </div>
        ))}
        <div className="rl rl-total">
          <span>Total</span>
          <span>{rupees(data.total)}</span>
        </div>
      </div>
      {data.status === "open" && (
        <div className="foot">
          <span className="muted">When the delivery arrives, check the boxes against these lines first.</span>
          <button type="button" className="btn primary" onClick={receive} disabled={busy}>
            {busy ? <span className="spinner" aria-hidden="true" /> : <CheckIcon />}
            {busy ? "Recording…" : "Mark received"}
          </button>
        </div>
      )}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <PoCard />
  </StrictMode>,
);
