import { z } from "zod";
import { parseEnvelope, type TenantEnvelope } from "./tenant";

/** Orders per page when the Workflow reads a year of sales. A page always holds WHOLE orders. */
export const PAGE_ORDERS = 500;
/** A safety stop: at most this many pages per run (500 orders each), so a run can never loop for ever. */
export const MAX_PAGES = 200;
/** The approval event the "publish" step waits for, and how long it waits. */
export const APPROVAL_EVENT = "approve-report";
/** Step 14: a report over a year long first asks the user to confirm. The answer arrives as this event. */
export const CONFIRM_EVENT = "confirm-large-report";
export const CONFIRM_TIMEOUT = "1 day";
/** A report up to this many days starts at once; a longer one (up to TASK_MAX_DAYS) asks first. */
export const DIRECT_MAX_DAYS = 366;
export const TASK_MAX_DAYS = 1096;
export const APPROVAL_TIMEOUT = "7 days";

/** What the Workflow instance receives as `params`: the step 7 tenant envelope plus the period. */
export type ReportParams = {
  envelope: TenantEnvelope;
  reportId: string;
  from: string;
  to: string;
  /** Step 13 runs ask an admin to approve; a task (step 14) finishes with the report as its result instead. */
  approval: boolean;
};

export const ReportParamsSchema = z.object({ reportId: z.string().regex(/^rpt-[a-f0-9]{24}$/), from: z.iso.date(), to: z.iso.date(), approval: z.boolean().default(true) });

export function parseReportParams(value: unknown): ReportParams {
  const v = value as { envelope?: unknown } | null;
  const envelope = parseEnvelope(v?.envelope);
  const rest = ReportParamsSchema.parse(value);
  return { envelope, ...rest };
}

/** The payload of the confirmation event: who answered (the verified caller) and what they chose. */
export type ConfirmPayload = { userId: string; accept: boolean };

/** The payload of the approval event. The approver is the VERIFIED caller of approve_report, never tool input. */
export type ApprovalPayload = { approverId: string };

// ---- SQL (every statement filters by org_id itself, on top of row-level security) ----------------------------------

/** One page of order lines for whole orders, in order_id order. $4 is the last order_id of the previous page (0 for the first). */
export const REPORT_PAGE_SQL = `
  WITH page AS (
    SELECT order_id, order_date, customer_id
      FROM orders
     WHERE org_id = $1 AND order_date BETWEEN $2::date AND $3::date AND order_id > $4::bigint
     ORDER BY order_id
     LIMIT $5
  )
  SELECT pg.order_id::text AS order_id,
         to_char(pg.order_date, 'YYYY-MM') AS month,
         c.name AS customer,
         p.name AS product,
         i.quantity,
         i.unit_price::float8 AS unit_price
    FROM page pg
    JOIN customers   c ON c.org_id = $1 AND c.customer_id = pg.customer_id
    JOIN order_items i ON i.org_id = $1 AND i.order_id = pg.order_id
    JOIN products    p ON p.org_id = $1 AND p.product_id = i.product_id
   ORDER BY pg.order_id, i.line_no`;

export const INSERT_REPORT_SQL = `
  INSERT INTO reports (org_id, report_id, requested_by, period_from, period_to, with_approval)
  VALUES ($1, $2, $3, $4::date, $5::date, $6)`;

export const GET_REPORT_SQL = `
  SELECT report_id, requested_by, status, progress, summary, refused_reason, with_approval, pages_done, pages_total, input_prompt,
         to_char(period_from, 'YYYY-MM-DD') AS period_from, to_char(period_to, 'YYYY-MM-DD') AS period_to,
         to_char(updated_at, 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS updated_at
    FROM reports
   WHERE org_id = $1 AND report_id = $2`;

export const LIST_REPORTS_SQL = `
  SELECT report_id, status, progress, to_char(created_at, 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at
    FROM reports
   WHERE org_id = $1 AND requested_by = $2
   ORDER BY created_at DESC, report_id
   LIMIT 5`;

/** Progress text only, while the run is still going. */
export const SET_PROGRESS_SQL = `
  UPDATE reports SET progress = $3, pages_done = $4, updated_at = now()
   WHERE org_id = $1 AND report_id = $2 AND status = 'running'`;

/** How many orders the period holds, to size the work (and to decide whether to ask first). */
export const COUNT_ORDERS_SQL = `
  SELECT count(*)::int AS orders FROM orders
   WHERE org_id = $1 AND order_date BETWEEN $2::date AND $3::date`;

export const SET_PAGES_SQL = `
  UPDATE reports SET pages_total = $3, updated_at = now()
   WHERE org_id = $1 AND report_id = $2 AND status IN ('running', 'input_required')`;

/** The run is waiting for the user's answer. Only a running report can move to input_required. */
export const SET_INPUT_REQUIRED_SQL = `
  UPDATE reports SET status = 'input_required', input_prompt = $3, progress = 'Waiting for your answer', updated_at = now()
   WHERE org_id = $1 AND report_id = $2 AND status = 'running'`;

/** The answer was yes: back to running. */
export const RESUME_SQL = `
  UPDATE reports SET status = 'running', input_prompt = NULL, progress = 'Confirmed, reading orders', updated_at = now()
   WHERE org_id = $1 AND report_id = $2 AND status = 'input_required'`;

/** Saves the finished summary for a task (no approval step): the task is completed and the summary is its result. */
export const COMPLETE_SQL = `
  UPDATE reports SET summary = $3::jsonb, status = 'completed', progress = 'Completed', updated_at = now()
   WHERE org_id = $1 AND report_id = $2 AND status = 'running'`;

/** Saves the finished summary and waits for approval. Safe to run again: it only changes a report that is still running. */
export const SAVE_SUMMARY_SQL = `
  UPDATE reports SET summary = $3::jsonb, status = 'awaiting_approval', progress = 'Report ready, waiting for an admin to approve it', updated_at = now()
   WHERE org_id = $1 AND report_id = $2 AND status = 'running'`;

/** Publishes only a report that is waiting for approval, so running the step twice publishes once. */
export const PUBLISH_SQL = `
  UPDATE reports SET status = 'published', approved_by = $3, progress = 'Published', updated_at = now()
   WHERE org_id = $1 AND report_id = $2 AND status = 'awaiting_approval'`;

/** Ends a run that is not finished (refused, expired, failed or cancelled), with the reason. */
export const END_REPORT_SQL = `
  UPDATE reports SET status = $3, refused_reason = $4, progress = $4, updated_at = now()
   WHERE org_id = $1 AND report_id = $2 AND status IN ('running', 'input_required', 'awaiting_approval')`;
