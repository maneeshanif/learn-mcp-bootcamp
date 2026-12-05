import type { Report } from "./report-math";

/**
 * Step 14: the MCP Tasks view of a sales-report run. The task id IS the report id IS the Workflow instance id, so one
 * lookup (under row-level security, in the caller's company) finds all three, and a task id from another company simply
 * does not exist for the caller.
 *
 * The Tasks extension is still rolling out in clients, so the same lifecycle is also offered as plain tools
 * (generate_sales_report, get_task, get_task_result, update_task, cancel_task) that work everywhere. Each tool returns the
 * task in the extension's shape (taskId, status, statusMessage, pollIntervalMs), so a client with Tasks support can use it
 * as it is, and the step 13 tools (start_sales_report, get_report_status, approve_report) stay as the older fallback.
 */

/** The Tasks extension's statuses. */
export type TaskStatus = "working" | "input_required" | "completed" | "failed" | "cancelled";

/** Our database status -> the task status the client sees. */
export function taskStatusFor(dbStatus: string): TaskStatus {
  switch (dbStatus) {
    case "input_required":
      return "input_required";
    case "completed":
    case "published":
      return "completed";
    case "failed":
      return "failed";
    case "refused":
    case "expired":
    case "cancelled":
      return "cancelled";
    default:
      return "working"; // running, awaiting_approval
  }
}

export const isFinished = (status: TaskStatus) => status === "completed" || status === "failed" || status === "cancelled";

export type TaskRow = {
  report_id: string;
  status: string;
  progress: string;
  with_approval?: boolean;
  pages_done?: number | null;
  pages_total?: number | null;
  input_prompt?: string | null;
  refused_reason?: string | null;
  summary?: unknown;
  period_from?: string;
  period_to?: string;
  updated_at?: string;
};

export const POLL_INTERVAL_MS = 3000;

export type TaskView = {
  taskId: string;
  status: TaskStatus;
  statusMessage: string;
  pollIntervalMs: number;
  period?: string;
  progress?: { done: number; total: number };
  /** Set while status is input_required: what the user is asked. */
  question?: string;
  updatedAt?: string;
};

/** The task as the model and the widget see it. Small on purpose: the report itself comes from get_task_result. */
export function taskView(row: TaskRow): TaskView {
  const status = taskStatusFor(row.status);
  return {
    taskId: row.report_id,
    status,
    statusMessage: row.refused_reason ?? row.progress,
    pollIntervalMs: POLL_INTERVAL_MS,
    ...(row.period_from && row.period_to ? { period: `${row.period_from} to ${row.period_to}` } : {}),
    ...(row.pages_total != null && row.pages_total > 0 ? { progress: { done: Math.min(row.pages_done ?? 0, row.pages_total), total: row.pages_total } } : {}),
    ...(status === "input_required" && row.input_prompt ? { question: row.input_prompt } : {}),
    ...(row.updated_at ? { updatedAt: row.updated_at } : {}),
  };
}

/** What the TaskStatus widget receives as structuredContent. */
export type TaskPayload = { task: TaskView; result?: Report };
