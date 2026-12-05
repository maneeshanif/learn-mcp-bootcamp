import { z } from "zod";
import type { Client } from "pg";
import { parseEnvelope, type TenantEnvelope } from "./tenant";

/**
 * THE EVENTS (step 15). Two, with small payloads: enough to act on, never a whole table.
 *
 *   order.created
 *     When: an order is saved by create_order or submit_draft (not by a bulk import).
 *     Payload: { order_id, order_ref, order_date, customer, total, lines }  (the order itself is read with list_orders)
 *
 *   sales.threshold_reached
 *     When: the first order that takes a calendar month's sales to the company's threshold (set_sales_threshold), once per month.
 *     Payload: { month: "YYYY-MM", total, threshold, from, to }  (from and to are that month's first and last day)
 *
 * Every event carries the step 7 tenant envelope (orgId, userId, requestId) and is delivered only to subscribers of the SAME company.
 */
export const EVENT_TYPES = ["order.created", "sales.threshold_reached"] as const;
export type EventType = (typeof EVENT_TYPES)[number];

export const OrderCreatedPayload = z.object({
  order_id: z.string(),
  order_ref: z.string(),
  order_date: z.string(),
  customer: z.string(),
  total: z.number(),
  lines: z.number().int(),
});
export const ThresholdPayload = z.object({ month: z.string().regex(/^\d{4}-\d{2}$/), total: z.number(), threshold: z.number(), from: z.string(), to: z.string() });
export type OrderCreated = z.infer<typeof OrderCreatedPayload>;
export type ThresholdReached = z.infer<typeof ThresholdPayload>;

/** What goes on the queue: only a pointer. The consumer reads the event from the database, under the company's row-level security. */
export type EventMessage = { kind: "event_ready"; envelope: TenantEnvelope; eventId: string };

export function parseEventMessage(body: unknown): EventMessage {
  const v = body as { kind?: unknown; envelope?: unknown; eventId?: unknown } | null;
  if (!v || v.kind !== "event_ready") throw new Error("Not an event message.");
  return { kind: "event_ready", envelope: parseEnvelope(v.envelope), eventId: z.string().regex(/^evt-[a-f0-9]{24}$/).parse(v.eventId) };
}

export const newEventId = () => `evt-${crypto.randomUUID().replaceAll("-", "").slice(0, 24)}`;

/** First and last day of a YYYY-MM month. */
export function monthBounds(month: string): { from: string; to: string } {
  const [y, m] = month.split("-").map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, "0")}` };
}

/**
 * The example flow (README step 15, instruction 5): an event can lead the model to the next step. The hint is plain text for the
 * model, built from the payload, never from anything a user typed.
 */
export function hintFor(type: EventType, payload: unknown): string {
  if (type === "sales.threshold_reached") {
    const p = ThresholdPayload.safeParse(payload);
    if (p.success) return `Offer to start a report for the month: call generate_sales_report with from ${p.data.from} and to ${p.data.to}, then show the task with get_task.`;
  }
  if (type === "order.created") {
    const p = OrderCreatedPayload.safeParse(payload);
    if (p.success) return `Offer to show the order: call list_orders for customer "${p.data.customer}" to display the orders table.`;
  }
  return "";
}

// ---- SQL (every statement filters by org_id itself, on top of row-level security) --------------------------------

export const INSERT_EVENT_SQL = `
  INSERT INTO events (org_id, event_id, event_type, payload, created_by, request_id)
  VALUES ($1, $2, $3, $4::jsonb, $5, $6)`;

export const GET_THRESHOLD_SQL = `
  SELECT sales_threshold::float8 AS sales_threshold, last_crossed_month
    FROM event_settings WHERE org_id = $1
   FOR UPDATE`;

export const MONTH_TOTAL_SQL = `
  SELECT coalesce(round(sum(i.quantity * i.unit_price), 2), 0)::float8 AS total
    FROM orders o
    JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
   WHERE o.org_id = $1
     AND o.order_date >= ($2 || '-01')::date
     AND o.order_date <  (($2 || '-01')::date + interval '1 month')`;

export const MARK_CROSSED_SQL = `
  UPDATE event_settings SET last_crossed_month = $2, updated_at = now() WHERE org_id = $1`;

export const UPSERT_THRESHOLD_SQL = `
  INSERT INTO event_settings (org_id, sales_threshold) VALUES ($1, $2)
  ON CONFLICT (org_id) DO UPDATE SET sales_threshold = EXCLUDED.sales_threshold, updated_at = now()
  RETURNING sales_threshold::float8 AS sales_threshold, last_crossed_month`;

export const READ_THRESHOLD_SQL = `
  SELECT sales_threshold::float8 AS sales_threshold, last_crossed_month FROM event_settings WHERE org_id = $1`;

export const UNPUBLISHED_SQL = `
  SELECT event_id, created_by, request_id FROM events
   WHERE org_id = $1 AND published_at IS NULL
   ORDER BY created_at, event_id
   LIMIT $2`;

export const MARK_PUBLISHED_SQL = `
  UPDATE events SET published_at = now() WHERE org_id = $1 AND event_id = ANY($2::text[]) AND published_at IS NULL`;

export const RECENT_EVENTS_SQL = `
  SELECT event_id, event_type, payload, to_char(created_at, 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at
    FROM events
   WHERE org_id = $1 AND ($2::text IS NULL OR event_type = $2)
   ORDER BY created_at DESC, event_id
   LIMIT $3`;

export const GET_EVENT_SQL = `
  SELECT event_id, event_type, payload, created_by, request_id,
         to_char(created_at, 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at
    FROM events WHERE org_id = $1 AND event_id = $2`;

/** A claim on (event, subscription). A delivery that already succeeded returns no row, so a duplicate message does nothing. */
export const CLAIM_DELIVERY_SQL = `
  INSERT INTO event_deliveries (org_id, event_id, subscription_id) VALUES ($1, $2, $3)
  ON CONFLICT (org_id, event_id, subscription_id) DO UPDATE
     SET attempts = event_deliveries.attempts + 1, updated_at = now()
   WHERE event_deliveries.status <> 'delivered'
  RETURNING attempts`;

export const SET_DELIVERY_SQL = `
  UPDATE event_deliveries SET status = $4, detail = $5, updated_at = now()
   WHERE org_id = $1 AND event_id = $2 AND subscription_id = $3 AND status <> 'delivered'`; // a late failure report never undoes a delivery

/**
 * Called INSIDE the same transaction that saved the order (placeOrder). This is the transactional outbox: if the order
 * rolls back, these rows roll back with it; if it commits, they are committed with it and the relay publishes them later.
 */
export async function recordOrderEvents(
  db: Client,
  identity: { orgId: string; userId: string; requestId: string },
  order: { order_id: string; order_ref: string; order_date: string; customer: string; total: number; lines: number },
): Promise<void> {
  const created: OrderCreated = { order_id: order.order_id, order_ref: order.order_ref, order_date: order.order_date, customer: order.customer, total: order.total, lines: order.lines };
  await db.query(INSERT_EVENT_SQL, [identity.orgId, newEventId(), "order.created", JSON.stringify(created), identity.userId, identity.requestId]);

  // The threshold row is locked (FOR UPDATE) so two orders saved at the same moment cannot both fire the event.
  const setting = (await db.query<{ sales_threshold: number; last_crossed_month: string | null }>(GET_THRESHOLD_SQL, [identity.orgId])).rows[0];
  if (!setting) return;
  const month = order.order_date.slice(0, 7);
  if (setting.last_crossed_month === month) return;
  const total = (await db.query<{ total: number }>(MONTH_TOTAL_SQL, [identity.orgId, month])).rows[0]!.total;
  if (total < setting.sales_threshold) return;
  const { from, to } = monthBounds(month);
  const reached: ThresholdReached = { month, total, threshold: setting.sales_threshold, from, to };
  await db.query(MARK_CROSSED_SQL, [identity.orgId, month]);
  await db.query(INSERT_EVENT_SQL, [identity.orgId, newEventId(), "sales.threshold_reached", JSON.stringify(reached), identity.userId, identity.requestId]);
}
