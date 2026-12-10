import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "../shared/styles.css";
import { AlertIcon, CheckIcon } from "../shared/Icons";
import { ErrorCard, LoadingCard } from "../shared/components";
import { rupees, textOfResult, useWidget } from "../shared/useWidget";

type Item = { product: string; on_hand: number; reorder_point: number; suggested_qty: number; unit_cost: number };
type Group = { supplier: string; items: Item[] };
type Data = { can_order: boolean; suppliers: Group[]; filter_supplier?: string | null; low_elsewhere?: { supplier: string; count: number }[] };
type Placed = { po_ref: string; supplier: string; total: number };

const parse = (value: unknown): Data | null => {
  const v = value as Partial<Data> | undefined;
  return v && Array.isArray(v.suppliers) ? (v as Data) : null;
};

/**
 * The reorder form (step 21). show_reorder_form fills it with the low items, one group per supplier. The user sets the
 * quantities (0 leaves an item out) and places ONE purchase order per supplier through create_purchase_order. The server
 * re-checks the role (manager only), the supplier, the products and the costs: this form only collects the numbers.
 */
function ReorderForm() {
  const { app, data, failure, connectError } = useWidget("stockroom-reorder-form", parse);
  const [qty, setQty] = useState<Record<string, number>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [placed, setPlaced] = useState<Placed[]>([]);
  // The server asks for confirmation before a purchase order is placed (the person types "order"). Held here until they do.
  const [pending, setPending] = useState<{ supplier: string; items: { product: string; quantity: number }[]; token: string; word: string } | null>(null);
  const [typed, setTyped] = useState("");

  useEffect(() => {
    if (!data) return;
    const start: Record<string, number> = {};
    for (const g of data.suppliers) for (const i of g.items) start[`${g.supplier}|${i.product}`] = i.suggested_qty;
    setQty(start);
  }, [data]);

  async function place(group: Group, confirmation?: { token: string; word: string }) {
    if (!app || busy) return;
    const items = confirmation && pending ? pending.items : group.items
      .map((i) => ({ product: i.product, quantity: qty[`${group.supplier}|${i.product}`] ?? 0 }))
      .filter((i) => Number.isInteger(i.quantity) && i.quantity > 0);
    if (items.length === 0) {
      setProblem(`Set a quantity for at least one ${group.supplier} item.`);
      return;
    }
    setBusy(group.supplier);
    setProblem(null);
    try {
      const args = confirmation
        ? { supplier: group.supplier, items, confirmation_token: confirmation.token, confirm_word: confirmation.word }
        : { supplier: group.supplier, items };
      const result = await app.callServerTool({ name: "create_purchase_order", arguments: args });
      const asked = result.structuredContent as { confirmation_required?: boolean; confirmation_token?: string; confirm_word_hint?: string } | undefined;
      if (!result.isError && asked?.confirmation_required && asked.confirmation_token) {
        setPending({ supplier: group.supplier, items, token: asked.confirmation_token, word: asked.confirm_word_hint ?? "order" });
        setTyped("");
        return;
      }
      setPending(null);
      const po = result.structuredContent as Placed | undefined;
      if (result.isError || !po?.po_ref) {
        setProblem(textOfResult(result) || "The purchase order was not placed.");
        return;
      }
      setPlaced((p) => [...p, { po_ref: po.po_ref, supplier: po.supplier, total: po.total }]);
      await app
        .updateModelContext({ content: [{ type: "text", text: `The user placed ${po.po_ref} with ${po.supplier}, total Rs ${po.total}, from the reorder form.` }] })
        .catch(() => {});
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "The purchase order was not placed.");
    } finally {
      setBusy(null);
    }
  }

  if (connectError) return <ErrorCard text={`Could not connect to the chat: ${connectError.message}`} />;
  if (failure) return <ErrorCard text={failure} />;
  if (!data) return <LoadingCard label="Loading the reorder form" lines={5} />;

  if (data.suppliers.length === 0) {
    const elsewhere = data.low_elsewhere ?? [];
    // Filtered to one supplier: say that THIS supplier has nothing low, and name the suppliers that do.
    if (data.filter_supplier)
      return (
        <div className="card empty">
          <strong>Nothing to reorder from {data.filter_supplier}</strong>
          {elsewhere.length
            ? `None of the low items come from ${data.filter_supplier}. Low items from other suppliers: ${elsewhere.map((e) => `${e.supplier} (${e.count})`).join(", ")}.`
            : "No item is at or below its reorder point."}
        </div>
      );
    return (
      <div className="card empty">
        <strong>Nothing to reorder</strong>
        Every item is above its reorder point.
      </div>
    );
  }

  return (
    <div className="card">
      <div className="head">
        <h1 className="title">Reorder low stock</h1>
        <span className="sub">One purchase order per supplier. Set 0 to leave an item out.</span>
      </div>
      {!data.can_order && (
        <div className="alert error" role="note">
          <AlertIcon />
          Only a manager can place purchase orders. You can still check the suggested quantities and pass them on.
        </div>
      )}
      {problem && (
        <div className="alert error" role="alert">
          <AlertIcon />
          {problem}
        </div>
      )}
      {data.suppliers.map((g) => {
        const done = placed.find((p) => p.supplier.toLowerCase() === g.supplier.toLowerCase());
        const total = g.items.reduce((s, i) => s + (qty[`${g.supplier}|${i.product}`] ?? 0) * i.unit_cost, 0);
        return (
          <section className="section" key={g.supplier}>
            <div className="head">
              <h2 className="section-title">{g.supplier}</h2>
              <span className="sub">{g.items.length} item(s) low</span>
            </div>
            {g.items.map((i) => {
              const key = `${g.supplier}|${i.product}`;
              return (
                <div className="reorder-line" key={key}>
                  <span>
                    {i.product}
                    <span className="sub" style={{ display: "block" }}>
                      {i.on_hand} on hand, reorder at {i.reorder_point}
                    </span>
                  </span>
                  <input
                    type="number"
                    min={0}
                    max={100000}
                    step={1}
                    aria-label={`Quantity of ${i.product}`}
                    value={qty[key] ?? 0}
                    disabled={!!done || !data.can_order}
                    onChange={(e) => setQty((q) => ({ ...q, [key]: Math.max(0, Math.floor(Number(e.target.value) || 0)) }))}
                  />
                  <span className="muted">× {rupees(i.unit_cost)}</span>
                  <span className="amount">{rupees((qty[key] ?? 0) * i.unit_cost)}</span>
                </div>
              );
            })}
            <div className="foot">
              {done ? (
                <span className="alert ok" role="status">
                  <CheckIcon />
                  Placed {done.po_ref}, total {rupees(done.total)}
                </span>
              ) : (
                <>
                  <span className="muted">Estimated total {rupees(total)}</span>
                  {pending && pending.supplier === g.supplier ? (
                    <span className="confirm">
                      <label>
                        Type <strong>{pending.word}</strong> to confirm{" "}
                        <input aria-label={`Type ${pending.word} to confirm`} value={typed} onChange={(e) => setTyped(e.target.value)} />
                      </label>
                      <button type="button" className="btn primary" disabled={busy !== null || typed.trim() !== pending.word} onClick={() => place(g, { token: pending.token, word: typed })}>
                        {busy === g.supplier ? <span className="spinner" aria-hidden="true" /> : null}
                        Confirm order
                      </button>
                      <button type="button" className="btn" disabled={busy !== null} onClick={() => setPending(null)}>
                        Cancel
                      </button>
                    </span>
                  ) : (
                    <button type="button" className="btn primary" disabled={!data.can_order || busy !== null || total <= 0} onClick={() => place(g)}>
                      {busy === g.supplier ? <span className="spinner" aria-hidden="true" /> : null}
                      {busy === g.supplier ? "Placing…" : `Place order with ${g.supplier}`}
                    </button>
                  )}
                </>
              )}
            </div>
          </section>
        );
      })}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ReorderForm />
  </StrictMode>,
);
