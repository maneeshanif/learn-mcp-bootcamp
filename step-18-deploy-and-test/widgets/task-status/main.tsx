import { StrictMode, useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import "../shared/styles.css";
import { AlertIcon } from "../shared/Icons";
import { rupees, textOfResult, useWidget } from "../shared/useWidget";

// The shape of the task tools' structuredContent. The widget checks it instead of trusting it.
type Task = {
  taskId: string;
  status: "working" | "input_required" | "completed" | "failed" | "cancelled";
  statusMessage: string;
  pollIntervalMs: number;
  period?: string;
  progress?: { done: number; total: number };
  question?: string;
};
type Row = { name: string; orders: number; units: number; revenue: number };
type Result = { total: { orders: number; units: number; revenue: number }; top_products: Row[]; top_customers: Row[] };
type Payload = { task: Task; result?: Result };

const STATUSES = ["working", "input_required", "completed", "failed", "cancelled"];
function parsePayload(value: unknown): Payload | null {
  const v = value as Partial<Payload> | undefined;
  if (!v?.task || typeof v.task.taskId !== "string" || !STATUSES.includes(v.task.status)) return null;
  return { task: v.task as Task, result: v.result as Result | undefined };
}

const LABEL: Record<Task["status"], string> = { working: "Working", input_required: "Needs your answer", completed: "Completed", failed: "Failed", cancelled: "Cancelled" };

function TaskStatus() {
  const { app, data, setData, failure, connectError } = useWidget("stockroom-task-status", parsePayload);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const taskId = data?.task.taskId;
  const status = data?.task.status;
  const hasResult = !!data?.result;
  const pollMs = data?.task.pollIntervalMs ?? 3000;
  const timer = useRef<number | undefined>(undefined);

  const call = useCallback(
    async (name: string, args: Record<string, unknown>) => {
      if (!app) return;
      setBusy(true);
      setError(null);
      try {
        const result = await app.callServerTool({ name, arguments: args });
        const next = parsePayload(result.structuredContent);
        if (result.isError || !next) setError(textOfResult(result) || "The task did not answer.");
        else setData((old) => ({ task: next.task, result: next.result ?? (name === "get_task" ? old?.result : undefined) }));
      } catch (e) {
        setError(e instanceof Error ? e.message : "The task did not answer.");
      } finally {
        setBusy(false);
      }
    },
    [app, setData],
  );

  // While the task is working, ask again every pollIntervalMs. When it completes, fetch the report once.
  useEffect(() => {
    if (!app || !taskId) return;
    if (status === "working") {
      timer.current = window.setTimeout(() => void call("get_task", { task_id: taskId }), pollMs);
    } else if (status === "completed" && !hasResult) {
      void call("get_task_result", { task_id: taskId });
    }
    return () => window.clearTimeout(timer.current);
  }, [app, taskId, status, hasResult, pollMs, data?.task.statusMessage, call]);

  if (connectError) return <ErrorCard text={`Could not connect to the host: ${connectError.message}`} />;
  if (failure) return <ErrorCard text={failure} />;
  if (!data)
    return (
      <div className="card empty" aria-busy="true">
        <span className="spinner" aria-hidden="true" /> Waiting for the task...
      </div>
    );

  const { task, result } = data;
  const pct = task.progress && task.progress.total > 0 ? Math.round((task.progress.done / task.progress.total) * 100) : null;
  return (
    <div className="card">
      <div className="head">
        <h1 className="title">Sales report{task.period ? ` (${task.period})` : ""}</h1>
        <span className="sub" role="status">
          {LABEL[task.status]}
        </span>
      </div>
      <p className="muted">{task.statusMessage}</p>
      {task.status === "working" && (
        <div role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct ?? undefined} aria-label="Report progress" style={{ height: 8, borderRadius: 4, background: "var(--w-bg-soft)", overflow: "hidden", margin: "10px 0" }}>
          <div style={{ width: `${pct ?? 8}%`, height: "100%", background: "var(--w-accent)", transition: "width .3s" }} />
        </div>
      )}
      {task.status === "input_required" && task.question && (
        <div className="alert ok" role="alert">
          {task.question}
        </div>
      )}
      {error && (
        <div className="alert error" role="alert">
          <AlertIcon />
          {error}
        </div>
      )}
      {result && (
        <>
          <p>
            <strong>{result.total.orders}</strong> orders, <strong>{result.total.units}</strong> units, revenue <strong>{rupees(result.total.revenue)}</strong>
          </p>
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>Top products</th>
                  <th className="num">Revenue</th>
                </tr>
              </thead>
              <tbody>
                {result.top_products.map((r) => (
                  <tr key={r.name}>
                    <td>{r.name}</td>
                    <td className="num">{rupees(r.revenue)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      <div className="foot">
        <span className="muted">Task {task.taskId}</span>
        {task.status === "input_required" && (
          <span>
            <button type="button" className="btn primary" disabled={busy} onClick={() => call("update_task", { task_id: task.taskId, accept: true })}>
              Continue
            </button>{" "}
            <button type="button" className="btn" disabled={busy} onClick={() => call("update_task", { task_id: task.taskId, accept: false })}>
              Cancel report
            </button>
          </span>
        )}
        {task.status === "working" && (
          <button type="button" className="btn" disabled={busy} onClick={() => call("cancel_task", { task_id: task.taskId })}>
            Cancel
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
    <TaskStatus />
  </StrictMode>,
);
