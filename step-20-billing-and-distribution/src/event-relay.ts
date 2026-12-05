import { forTenant, type TenantDatabase } from "./db";
import { MARK_PUBLISHED_SQL, UNPUBLISHED_SQL, type EventMessage } from "./events";
import { span } from "./log";
import { envelopeFor, type Tenant } from "./tenant";

/** At most this many events are put on the queue per relay run, so one call stays small. */
export const RELAY_BATCH = 20;

/**
 * The relay half of the transactional outbox. The event rows were saved with the order; this moves the ones not yet published
 * onto the queue and stamps published_at. If it fails (the queue is down), the rows stay unpublished and the NEXT relay run
 * (after the next order, or a call to list_recent_events) sends them: an event is never lost, and a slow queue never blocks a tool.
 * If the queue accepts a message and the stamp fails, the event is sent again later: consumers ignore the duplicate.
 */
export async function relayEvents(database: TenantDatabase, identity: Pick<Tenant, "orgId" | "userId" | "requestId">, queue: Queue<EventMessage>): Promise<number> {
  const pending = await forTenant(database, async (db) => (await db.query<{ event_id: string }>(UNPUBLISHED_SQL, [identity.orgId, RELAY_BATCH])).rows);
  if (pending.length === 0) return 0;
  // The envelope names the company the event BELONGS to (it is the verified caller's company), so the consumer fans out only there.
  const envelope = envelopeFor(identity);
  await span("queue.send_events", { orgId: identity.orgId, requestId: identity.requestId }, () => queue.sendBatch(pending.map((e) => ({ body: { kind: "event_ready" as const, envelope, eventId: e.event_id } }))));
  await forTenant(database, (db) =>
    db.query(MARK_PUBLISHED_SQL, [
      identity.orgId,
      pending.map((e) => e.event_id),
    ]),
  );
  return pending.length;
}

/** A relay that never throws: a tool call must not fail because the queue was slow. */
export type Relay = () => Promise<void>;
export function relayFor(database: TenantDatabase, identity: Tenant, queue: Queue<EventMessage>): Relay {
  return async () => {
    try {
      await relayEvents(database, identity, queue);
    } catch (error) {
      console.error("event relay failed, the events stay in the outbox", error);
    }
  };
}
