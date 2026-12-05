import { StrictMode, useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import "../shared/styles.css";
import { AlertIcon, CheckIcon, CloseIcon, PlusIcon } from "../shared/Icons";
import { fmtDate, rupees, textOfResult, useWidget } from "../shared/useWidget";

type Prefill = { customer?: string; items?: { product: string; quantity: number }[]; order_date?: string };
type Options = { customers: { name: string; email: string }[]; products: { name: string; price: number }[] };
type Line = { product: string; quantity: number };
type Receipt = { order_ref: string; order_date: string; customer: string; total: number; lines: { product: string; quantity: number; unit_price: number }[] };

const parsePrefill = (value: unknown): Prefill => ((value as { prefill?: Prefill } | undefined)?.prefill ?? {}) as Prefill;
// A fresh reference for each order the form submits. If the user double-clicks Submit, or the host retries the call, the
// server refuses the second one ("already exists") instead of recording the order twice.
const newRef = () => `FORM-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;

function OrderForm() {
  const { app, isConnected, data, failure, connectError } = useWidget<Prefill>("stockroom-order-form", parsePrefill);
  const [options, setOptions] = useState<Options | null>(null);
  const [customer, setCustomer] = useState("");
  const [lines, setLines] = useState<Line[]>([{ product: "", quantity: 1 }]);
  const [date, setDate] = useState("");
  const [orderRef, setOrderRef] = useState(newRef);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<Receipt | null>(null);

  // The pick lists come from a tool only this widget can call (hidden from the model): the same company check as any tool.
  useEffect(() => {
    if (!app || !isConnected) return;
    app
      .callServerTool({ name: "list_order_form_options", arguments: {} })
      .then((result) => {
        const found = result.structuredContent as Options | undefined;
        if (result.isError || !found) setProblem(textOfResult(result) || "Could not load the customers and products.");
        else setOptions(found);
      })
      .catch((error: unknown) => setProblem(error instanceof Error ? error.message : "Could not load the customers and products."));
  }, [app, isConnected]);

  // The model may pre-fill the form from what the user said ("an order for ... of ...").
  useEffect(() => {
    if (!data) return;
    if (data.customer) setCustomer(data.customer);
    if (data.items?.length) setLines(data.items.map((i) => ({ product: i.product, quantity: i.quantity })));
    if (data.order_date) setDate(data.order_date);
  }, [data]);

  const price = useMemo(() => new Map((options?.products ?? []).map((p) => [p.name.toLowerCase(), p.price])), [options]);
  const estimate = lines.reduce((sum, l) => sum + (price.get(l.product.toLowerCase()) ?? 0) * (Number.isFinite(l.quantity) ? l.quantity : 0), 0);
  const today = new Date().toISOString().slice(0, 10);
  const ready = !!customer && lines.length > 0 && lines.every((l) => l.product && Number.isInteger(l.quantity) && l.quantity >= 1) && !busy;

  function setLine(index: number, patch: Partial<Line>) {
    setLines((current) => current.map((l, i) => (i === index ? { ...l, ...patch } : l)));
  }

  // Submitting calls create_order through the host. The server re-checks who is calling and for which company, validates
  // the names, prices the lines from the catalog and saves the order in one transaction. The widget only collects input.
  async function submit() {
    if (!app || !ready) return;
    setBusy(true);
    setProblem(null);
    try {
      const result = await app.callServerTool({
        name: "create_order",
        arguments: { customer, items: lines, order_ref: orderRef, ...(date ? { order_date: date } : {}) },
      });
      if (result.isError) {
        setProblem(textOfResult(result) || "The order was not saved.");
        return;
      }
      const order = (result.structuredContent as { order?: Receipt } | undefined)?.order;
      if (!order) {
        setProblem("The server answered without an order. Check the orders list before trying again.");
        return;
      }
      setReceipt(order);
      // Tell the model (without adding a chat message) what the user just did, so its next answer knows.
      await app.updateModelContext({ content: [{ type: "text", text: `The user recorded order ${order.order_ref} for ${order.customer}, total Rs ${order.total}, from the order form.` }] }).catch(() => {});
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "The order was not saved.");
    } finally {
      setBusy(false);
    }
  }

  function again() {
    setReceipt(null);
    setLines([{ product: "", quantity: 1 }]);
    setOrderRef(newRef());
    setProblem(null);
  }

  if (connectError) return <ErrorCard text={`Could not connect to the chat: ${connectError.message}`} />;
  if (failure) return <ErrorCard text={failure} />;

  if (receipt) {
    return (
      <div className="card">
        <div className="receipt-head" role="status">
          <span className="badge">
            <CheckIcon />
          </span>
          <div>
            <h1 className="title">Order recorded</h1>
            <span className="sub">Saved in one step with all its lines.</span>
          </div>
        </div>
        <dl className="facts">
          <div>
            <dt>Order</dt>
            <dd>{receipt.order_ref}</dd>
          </div>
          <div>
            <dt>Customer</dt>
            <dd>{receipt.customer}</dd>
          </div>
          <div>
            <dt>Date</dt>
            <dd>{fmtDate(receipt.order_date)}</dd>
          </div>
        </dl>
        <div className="rlines">
          {receipt.lines.map((l) => (
            <div className="rl" key={l.product}>
              <span>
                {l.product}
                <span className="sub">
                  {l.quantity} × {rupees(l.unit_price)}
                </span>
              </span>
              <span>{rupees(l.quantity * l.unit_price)}</span>
            </div>
          ))}
          <div className="rl rl-total">
            <span>Total</span>
            <span>{rupees(receipt.total)}</span>
          </div>
        </div>
        <div className="foot">
          <span />
          <button type="button" className="btn" onClick={again}>
            <PlusIcon />
            Record another order
          </button>
        </div>
      </div>
    );
  }

  return (
    <form
      className="card"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div className="head">
        <h1 className="title">New order</h1>
        <span className="sub">{options ? "Prices come from today's catalog." : "Loading customers and products…"}</span>
      </div>
      <div className="field">
        <label htmlFor="customer">Customer</label>
        <select id="customer" value={customer} onChange={(e) => setCustomer(e.target.value)} disabled={!options}>
          <option value="">Choose a customer</option>
          {customer && !options?.customers.some((c) => c.name === customer) && <option value={customer}>{customer}</option>}
          {options?.customers.map((c) => (
            <option key={c.email} value={c.name}>
              {c.name}
            </option>
          ))}
        </select>
      </div>
      <div className="lines-head" aria-hidden="true">
        <span>Product</span>
        <span>Quantity</span>
        <span style={{ textAlign: "right" }}>Amount</span>
        <span />
      </div>
      {lines.map((line, index) => {
        const unit = price.get(line.product.toLowerCase());
        const amount = unit !== undefined && Number.isFinite(line.quantity) ? unit * line.quantity : null;
        return (
          <div className="line" key={index}>
            <select className="p" aria-label={`Product, line ${index + 1}`} value={line.product} onChange={(e) => setLine(index, { product: e.target.value })} disabled={!options}>
              <option value="">Choose a product</option>
              {line.product && !price.has(line.product.toLowerCase()) && <option value={line.product}>{line.product}</option>}
              {options?.products.map((p) => (
                <option key={p.name} value={p.name}>
                  {p.name} ({rupees(p.price)})
                </option>
              ))}
            </select>
            <input className="q" aria-label={`Quantity, line ${index + 1}`} type="number" min={1} max={10000} step={1} value={Number.isFinite(line.quantity) ? line.quantity : ""} onChange={(e) => setLine(index, { quantity: e.target.valueAsNumber })} />
            <span className={`amount${amount === null ? " none" : ""}`}>{amount === null ? "Not priced" : rupees(amount)}</span>
            <button type="button" className="btn icon-only x" aria-label={`Remove line ${index + 1}`} title="Remove line" onClick={() => setLines((c) => c.filter((_, i) => i !== index))} disabled={lines.length === 1}>
              <CloseIcon />
            </button>
          </div>
        );
      })}
      <button type="button" className="btn ghost add-line" onClick={() => setLines((c) => [...c, { product: "", quantity: 1 }])} disabled={lines.length >= 20}>
        <PlusIcon />
        Add a line
      </button>
      <div className="field" style={{ maxWidth: 220 }}>
        <label htmlFor="date">Order date</label>
        <input id="date" type="date" max={today} value={date} onChange={(e) => setDate(e.target.value)} />
        <div className="hint">Leave empty to use today.</div>
      </div>
      {problem && (
        <div className="alert error" role="alert">
          <AlertIcon />
          {problem}
        </div>
      )}
      <div className="summary">
        <div>
          <div className="sum-label">Estimated total</div>
          <div className="sum-total">{rupees(estimate)}</div>
        </div>
        <button type="submit" className="btn primary" disabled={!ready}>
          {busy && <span className="spinner" aria-hidden="true" />}
          {busy ? "Saving" : "Record order"}
        </button>
      </div>
    </form>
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
    <OrderForm />
  </StrictMode>,
);
