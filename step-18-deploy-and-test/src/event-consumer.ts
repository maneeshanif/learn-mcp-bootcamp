import { forTenant } from "./db";
import { CLAIM_DELIVERY_SQL, GET_EVENT_SQL, SET_DELIVERY_SQL, parseEventMessage, type EventMessage, type EventType } from "./events";
import { databaseFor } from "./router";
import { bindingForOrg, NoAccessError, tenantForEnvelope, tenantObjectName, type DatabaseBinding } from "./tenant";
import { checkWebhookUrl } from "./webhook-url";
import type { QueueMessage } from "./import-consumer";

export type EventConsumerEnv = Pick<Env, "AUTH_DB" | "COMPANY_EVENTS" | DatabaseBinding>;
/** After this many tries a delivery is recorded as failed for good. */
export const MAX_DELIVERY_ATTEMPTS = 3;
const WEBHOOK_TIMEOUT_MS = 5000;

type StoredEvent = { event_id: string; event_type: EventType; payload: unknown; created_by: string; request_id: string; created_at: string };

/**
 * The queue consumer for events (step 15). Delivery is AT LEAST ONCE, so the same message can arrive twice. Two things make that safe:
 *   - the delivery of an event to a subscription is CLAIMED in event_deliveries (one row per event and subscription); a delivery that
 *     already succeeded returns no row from the claim, so a duplicate message does nothing;
 *   - each webhook call carries an Idempotency-Key header (event id + subscription id) so the receiver can ignore a repeat too.
 *
 * Authority at run time: the subscription was made long ago. Right before delivering, the consumer asks D1 again whether the
 * subscriber is STILL a member of the company; if not, nothing is sent and their subscriptions are dropped.
 * Company isolation: the event is read under the company's row-level security and the subscriptions come from THAT company's own
 * object, so another company's events and subscribers are out of reach.
 */
export async function handleEventBatch(env: EventConsumerEnv, messages: readonly QueueMessage[], fetcher: typeof fetch = fetch): Promise<void> {
  for (const message of messages) {
    let parsed: EventMessage;
    try {
      parsed = parseEventMessage(message.body);
    } catch (error) {
      console.error("event consumer: malformed message dropped", error instanceof Error ? error.message : error);
      message.ack();
      continue;
    }
    try {
      const retry = await deliverEvent(env, parsed, fetcher);
      if (retry) message.retry({ delaySeconds: 10 * 2 ** Math.min(message.attempts ?? 1, 5) });
      else message.ack();
    } catch (error) {
      console.error("event consumer: will retry", error instanceof Error ? error.message : error);
      message.retry({ delaySeconds: 10 * 2 ** Math.min(message.attempts ?? 1, 5) });
    }
  }
}

/** Returns true when some delivery should be tried again. */
async function deliverEvent(env: EventConsumerEnv, { envelope, eventId }: EventMessage, fetcher: typeof fetch): Promise<boolean> {
  const dbBinding = await bindingForOrg(env.AUTH_DB, envelope.orgId);
  const database = databaseFor({ orgId: envelope.orgId, dbBinding }, env);
  const event = (await forTenant(database, (db) => db.query<StoredEvent>(GET_EVENT_SQL, [envelope.orgId, eventId]))).rows[0];
  if (!event) return false; // not in this company: nothing to deliver, and retrying will not change that
  const company = env.COMPANY_EVENTS.getByName(tenantObjectName({ orgId: envelope.orgId, userId: envelope.userId }, "company"));
  const subscribers = await company.subscribersFor(envelope.orgId, event.event_type);

  let again = false;
  for (const sub of subscribers) {
    if (!sub.webhookUrl) continue; // poll subscribers read list_recent_events; nothing to push
    try {
      await tenantForEnvelope(env.AUTH_DB, { orgId: envelope.orgId, userId: sub.userId, requestId: envelope.requestId });
    } catch (error) {
      if (!(error instanceof NoAccessError)) throw error;
      await company.dropUser(envelope.orgId, sub.userId); // no longer a member: no delivery, and the subscription goes
      continue;
    }
    const claimed = (await forTenant(database, (db) => db.query<{ attempts: number }>(CLAIM_DELIVERY_SQL, [envelope.orgId, eventId, sub.id]))).rows[0];
    if (!claimed) continue; // already delivered: a duplicate message
    const outcome = await post(sub.webhookUrl, event, envelope, sub.id, fetcher);
    const final = outcome.ok || claimed.attempts >= MAX_DELIVERY_ATTEMPTS;
    await forTenant(database, (db) => db.query(SET_DELIVERY_SQL, [envelope.orgId, eventId, sub.id, outcome.ok ? "delivered" : final ? "failed" : "pending", outcome.detail]));
    if (!outcome.ok && !final) again = true;
  }
  return again;
}

async function post(url: string, event: StoredEvent, envelope: EventMessage["envelope"], subId: string, fetcher: typeof fetch): Promise<{ ok: boolean; detail: string }> {
  const check = checkWebhookUrl(url); // checked again at delivery time, not only when it was stored
  if (!check.ok) return { ok: false, detail: check.reason };
  try {
    const response = await fetcher(check.url, {
      method: "POST",
      redirect: "manual", // a redirect could lead anywhere, so it counts as a failure
      headers: { "content-type": "application/json", "idempotency-key": `${event.event_id}:${subId}` },
      body: JSON.stringify({ id: event.event_id, type: event.event_type, created_at: event.created_at, envelope, data: event.payload }),
      signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
    });
    if (response.status >= 200 && response.status < 300) return { ok: true, detail: `HTTP ${response.status}` };
    if (response.status >= 300 && response.status < 400) return { ok: false, detail: "The webhook answered with a redirect, which is not followed." };
    return { ok: false, detail: `HTTP ${response.status}` };
  } catch (error) {
    return { ok: false, detail: error instanceof Error ? error.message.slice(0, 200) : "The webhook did not answer." };
  }
}

/** Events whose retries ran out. They stay in the outbox and in list_recent_events; the deliveries are recorded as failed. */
export async function handleEventDeadLetters(env: EventConsumerEnv, messages: readonly QueueMessage[]): Promise<void> {
  for (const message of messages) {
    try {
      const { envelope, eventId } = parseEventMessage(message.body);
      const dbBinding = await bindingForOrg(env.AUTH_DB, envelope.orgId);
      const database = databaseFor({ orgId: envelope.orgId, dbBinding }, env);
      await forTenant(database, (db) =>
        db.query(
          `UPDATE event_deliveries SET status = 'failed', detail = 'Gave up after several tries.', updated_at = now()
            WHERE org_id = $1 AND event_id = $2 AND status = 'pending'`,
          [envelope.orgId, eventId],
        ),
      );
      message.ack();
    } catch (error) {
      console.error("event dead letter could not be recorded", error instanceof Error ? error.message : error);
      message.ack(); // nothing more can be done with it
    }
  }
}
