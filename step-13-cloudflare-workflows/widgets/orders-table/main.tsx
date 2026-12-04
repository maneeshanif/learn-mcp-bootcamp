import { StrictMode, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import "../shared/styles.css";
import { AlertIcon, SortIcon } from "../shared/Icons";
import { fmtDate, rupees, textOfResult, useWidget } from "../shared/useWidget";

// The shape of list_orders' structuredContent. The widget checks it instead of trusting it: a host might send anything.
type Order = { order_id: string; order_ref: string; order_date: string; customer: string; items: number; total: number };
type Page = { orders: Order[]; returned: number; next_cursor: string | null };

function parsePage(value: unknown): Page | null {
  const v = value as Partial<Page> | undefined;
  if (!v || !Array.isArray(v.orders)) return null;
  return { orders: v.orders as Order[], returned: v.orders.length, next_cursor: typeof v.next_cursor === "string" ? v.next_cursor : null };
}

type SortKey = "order_date" | "order_ref" | "customer" | "items" | "total";

function OrdersTable() {
  const { app, data, setData, input, failure, connectError } = useWidget("stockroom-orders-table", parsePage);
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: "order_date", desc: true });
  const [loading, setLoading] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);

  const rows = useMemo(() => {
    const list = [...(data?.orders ?? [])];
    list.sort((a, b) => {
      const x = a[sort.key];
      const y = b[sort.key];
      const order = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y));
      return sort.desc ? -order : order;
    });
    return list;
  }, [data, sort]);

  // "Load more" is the widget calling a tool back through the host: the SAME list_orders tool, the same filters the
  // model used, plus the cursor. The server checks the caller's company again on this call, like on any other.
  async function loadMore() {
    if (!app || !data?.next_cursor) return;
    setLoading(true);
    setMoreError(null);
    try {
      const result = await app.callServerTool({ name: "list_orders", arguments: { ...input, cursor: data.next_cursor } });
      const next = parsePage(result.structuredContent);
      if (result.isError || !next) {
        setMoreError(textOfResult(result) || "Could not load the next page.");
      } else {
        setData({ orders: [...data.orders, ...next.orders], returned: data.orders.length + next.orders.length, next_cursor: next.next_cursor });
      }
    } catch (error) {
      setMoreError(error instanceof Error ? error.message : "Could not load the next page.");
    } finally {
      setLoading(false);
    }
  }

  function header(key: SortKey, label: string, numeric = false) {
    const active = sort.key === key;
    const dir = active ? (sort.desc ? "desc" : "asc") : "none";
    return (
      <th className={numeric ? "num" : undefined} aria-sort={active ? (sort.desc ? "descending" : "ascending") : "none"}>
        <button type="button" onClick={() => setSort({ key, desc: active ? !sort.desc : key === "order_date" || numeric })}>
          {label}
          <SortIcon dir={dir} />
        </button>
      </th>
    );
  }

  if (connectError) return <ErrorCard text={`Could not connect to the chat: ${connectError.message}`} />;
  if (failure) return <ErrorCard text={failure} />;
  if (!data)
    return (
      <div className="card skel" aria-busy="true" aria-label="Loading orders">
        <i style={{ width: "30%", height: 18 }} />
        <i />
        <i />
        <i />
        <i style={{ width: "70%" }} />
      </div>
    );
  if (data.orders.length === 0)
    return (
      <div className="card empty">
        <strong>No orders match</strong>
        Ask for a different customer, date range or amount.
      </div>
    );

  const shownTotal = data.orders.reduce((sum, o) => sum + o.total, 0);
  return (
    <div className="card">
      <div className="head">
        <h1 className="title">Orders</h1>
        <span className="sub">
          {data.orders.length} {data.orders.length === 1 ? "order" : "orders"}
          {data.next_cursor ? " so far" : ""} worth {rupees(shownTotal)}
        </span>
      </div>
      <div className="scroll">
        <table>
          <thead>
            <tr>
              {header("order_date", "Date")}
              {header("order_ref", "Order")}
              {header("customer", "Customer")}
              {header("items", "Lines", true)}
              {header("total", "Total", true)}
            </tr>
          </thead>
          <tbody>
            {rows.map((o) => (
              <tr key={o.order_id}>
                <td>{fmtDate(o.order_date)}</td>
                <td className="ref">{o.order_ref}</td>
                <td className="who">{o.customer}</td>
                <td className="num">{o.items}</td>
                <td className="num total">{rupees(o.total)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {moreError && (
        <div className="alert error" role="alert">
          <AlertIcon />
          {moreError}
        </div>
      )}
      <div className="foot">
        <span className="muted">{data.next_cursor ? "Sorting reorders only the orders shown." : "That is every order that matches."}</span>
        {data.next_cursor && (
          <button type="button" className="btn" onClick={loadMore} disabled={loading}>
            {loading && <span className="spinner" aria-hidden="true" />}
            {loading ? "Loading" : "Load more orders"}
          </button>
        )}
      </div>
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
    <OrdersTable />
  </StrictMode>,
);
