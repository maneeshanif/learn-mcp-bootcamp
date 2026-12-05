import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant, type TenantDatabase } from "./db";
import type { CompanyEvents } from "./company-events";
import { EVENT_TYPES, READ_THRESHOLD_SQL, RECENT_EVENTS_SQL, UPSERT_THRESHOLD_SQL, hintFor, type EventType } from "./events";
import type { Relay } from "./event-relay";
import type { Limiter } from "./rate-limit";
import { tenantObjectName, type Tenant } from "./tenant";
import { checkWebhookUrl } from "./webhook-url";

type ToolErrorResult = { isError: true; content: { type: "text"; text: string }[] };
type Helpers = {
  toolError: (text: string) => ToolErrorResult;
  safely: <T>(action: string, work: () => Promise<T>) => Promise<T | ToolErrorResult>;
};

const Types = z.array(z.enum(EVENT_TYPES)).min(1).max(EVENT_TYPES.length);

/**
 * The event tools (step 15). The Events extension is still rolling out in clients, so the same two events are also readable with
 * list_recent_events (a fallback that works everywhere). Subscriptions live in the company's CompanyEvents object; the events
 * themselves are rows in Neon. Nothing here takes a company or user as input.
 */
export function registerEventTools(
  server: McpServer,
  deps: { database: TenantDatabase; identity: Tenant; company: DurableObjectStub<CompanyEvents>; relay: Relay; limiter: Limiter },
  { toolError, safely }: Helpers,
): void {
  const { database, identity, company, relay, limiter } = deps;
  const admin = identity.role === "admin";

  server.registerTool(
    "list_recent_events",
    {
      title: "List recent events",
      description:
        "List the company's most recent events (order.created, sales.threshold_reached), newest first, each with a 'next_step' hint. This is the fallback for clients " +
        "without the Events extension: call it to see what happened. It also sends any event that has not been published yet. Read-only for the data.",
      inputSchema: z.object({
        type: z.enum(EVENT_TYPES).optional().describe("Only this kind of event."),
        limit: z.number().int().min(1).max(50).default(10).describe("How many events, 1 to 50."),
      }),
      outputSchema: z.object({
        events: z.array(z.object({ event_id: z.string(), type: z.string(), created_at: z.string(), data: z.unknown(), next_step: z.string() })),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ type, limit }) =>
      safely("list the events", async () => {
        await relay();
        const rows = (await forTenant(database, (db) => db.query<{ event_id: string; event_type: EventType; payload: unknown; created_at: string }>(RECENT_EVENTS_SQL, [identity.orgId, type ?? null, limit]))).rows;
        const events = rows.map((r) => ({ event_id: r.event_id, type: r.event_type, created_at: r.created_at, data: r.payload, next_step: hintFor(r.event_type, r.payload) }));
        const text = events.length === 0 ? "No events yet." : events.map((e) => `${e.created_at} ${e.type} ${e.event_id}\n  Data: ${JSON.stringify(e.data).slice(0, 600)}${e.next_step ? `\n  Next: ${e.next_step}` : ""}`).join("\n");
        return { content: [{ type: "text" as const, text }], structuredContent: { events } };
      }),
  );

  server.registerTool(
    "subscribe_to_events",
    {
      title: "Subscribe to events",
      description:
        `Subscribe the caller to ${EVENT_TYPES.join(" and ")}. Without a webhook_url the events are read with list_recent_events. With a webhook_url (admin only) each event ` +
        "is POSTed there as JSON with the company envelope; the address must be https on a public domain name (no IP address, no internal host, no redirects). " +
        "Events of other companies are never delivered. Counts toward the write limit.",
      inputSchema: z.object({ types: Types.describe("The event types to receive."), webhook_url: z.string().max(500).optional().describe("Admin only. https address to POST each event to.") }),
      outputSchema: z.object({ subscription_id: z.string(), types: z.array(z.string()), delivery: z.string() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async ({ types, webhook_url }) => {
      let url: string | null = null;
      if (webhook_url) {
        if (!admin) return toolError("403 Forbidden: only company admins can set a webhook. Subscribe without a webhook_url and read list_recent_events instead.");
        const checked = checkWebhookUrl(webhook_url);
        if (!checked.ok) return toolError(`${checked.reason} Nothing was subscribed.`);
        url = checked.url;
      }
      const limited = await limiter("subscribe_to_events");
      if (limited) return limited;
      return safely("subscribe", async () => {
        const made = await company.subscribe(identity.orgId, identity.userId, types, url);
        if (!made.ok) return toolError(made.reason);
        const delivery = url ? `webhook ${new URL(url).host}` : "list_recent_events";
        return {
          content: [{ type: "text" as const, text: `Subscribed (${made.subscription.id}) to ${made.subscription.types.join(", ")}, delivered by ${delivery}.` }],
          structuredContent: { subscription_id: made.subscription.id, types: made.subscription.types, delivery },
        };
      });
    },
  );

  server.registerTool(
    "list_event_subscriptions",
    {
      title: "List event subscriptions",
      description: "List the caller's event subscriptions (an admin sees the whole company's). Read-only.",
      inputSchema: z.object({}),
      outputSchema: z.object({ subscriptions: z.array(z.object({ id: z.string(), user_id: z.string(), types: z.array(z.string()), delivery: z.string() })) }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () =>
      safely("list subscriptions", async () => {
        const subs = (await company.list(identity.orgId, identity.userId, admin)).map((s) => ({ id: s.id, user_id: s.userId, types: s.types, delivery: s.webhookUrl ? `webhook ${new URL(s.webhookUrl).host}` : "list_recent_events" }));
        const text = subs.length === 0 ? "No subscriptions." : subs.map((s) => `${s.id}: ${s.types.join(", ")} via ${s.delivery}`).join("\n");
        return { content: [{ type: "text" as const, text }], structuredContent: { subscriptions: subs } };
      }),
  );

  server.registerTool(
    "unsubscribe_from_events",
    {
      title: "Unsubscribe from events",
      description: "Remove one of the caller's subscriptions by its id (an admin can remove any in the company). Counts toward the write limit.",
      inputSchema: z.object({ subscription_id: z.string().regex(/^sub-[a-f0-9]{16}$/, "An id from list_event_subscriptions.") }),
      outputSchema: z.object({ removed: z.boolean() }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ subscription_id }) => {
      const limited = await limiter("unsubscribe_from_events");
      if (limited) return limited;
      return safely("unsubscribe", async () => {
        const removed = await company.unsubscribe(identity.orgId, identity.userId, admin, subscription_id);
        if (!removed) return toolError(`No subscription ${subscription_id} of yours was found.`);
        return { content: [{ type: "text" as const, text: `Subscription ${subscription_id} removed.` }], structuredContent: { removed: true } };
      });
    },
  );

  server.registerTool(
    "set_sales_threshold",
    {
      title: "Set the sales threshold",
      description:
        "Admin only. Set the monthly sales amount (Rs) at which the sales.threshold_reached event fires. It fires once per calendar month, for the order that takes the " +
        "month's sales to the amount. Leave amount out to just read the current threshold. Counts toward the write limit when it changes.",
      inputSchema: z.object({ amount: z.number().positive().max(1_000_000_000).optional().describe("Monthly sales in Rs. Leave out to read the current value.") }),
      outputSchema: z.object({ sales_threshold: z.number().nullable(), last_crossed_month: z.string().nullable() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ amount }) => {
      if (amount === undefined) {
        return safely("read the threshold", async () => {
          const row = (await forTenant(database, (db) => db.query<{ sales_threshold: number; last_crossed_month: string | null }>(READ_THRESHOLD_SQL, [identity.orgId]))).rows[0];
          const text = row ? `Threshold: Rs ${row.sales_threshold} per month (last reached: ${row.last_crossed_month ?? "never"}).` : "No threshold is set.";
          return { content: [{ type: "text" as const, text }], structuredContent: { sales_threshold: row?.sales_threshold ?? null, last_crossed_month: row?.last_crossed_month ?? null } };
        });
      }
      if (!admin) return toolError("403 Forbidden: only company admins can set the sales threshold. Your role in this company is member. Ask a company admin.");
      const limited = await limiter("set_sales_threshold");
      if (limited) return limited;
      return safely("set the threshold", async () => {
        const row = (await forTenant(database, (db) => db.query<{ sales_threshold: number; last_crossed_month: string | null }>(UPSERT_THRESHOLD_SQL, [identity.orgId, amount]))).rows[0]!;
        return { content: [{ type: "text" as const, text: `Threshold set to Rs ${row.sales_threshold} per month.` }], structuredContent: { sales_threshold: row.sales_threshold, last_crossed_month: row.last_crossed_month } };
      });
    },
  );
}
