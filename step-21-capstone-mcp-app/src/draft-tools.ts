import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantDatabase } from "./db";
import { placeOrder } from "./order-tools";
import { confirmationFields, requireConfirmation, type ConfirmationCodec } from "./confirm";
import type { Relay } from "./event-relay";
import type { Limiter } from "./rate-limit";
import type { Tenant } from "./tenant";
import type { Draft, UserState } from "./user-state";

type ToolErrorResult = { isError: true; content: { type: "text"; text: string }[] };
type Helpers = {
  toolError: (text: string) => ToolErrorResult;
  safely: <T>(action: string, work: () => Promise<T>) => Promise<T | ToolErrorResult>;
};

const DraftOut = z.object({
  customer: z.string().nullable(),
  lines: z.array(z.object({ product: z.string(), quantity: z.number() })),
  updated_at: z.string().nullable(),
});

const draftData = (draft: Draft | null) => ({
  customer: draft?.customer ?? null,
  lines: draft?.lines ?? [],
  updated_at: draft ? new Date(draft.updatedAt).toISOString() : null,
});

const draftText = (draft: Draft | null) =>
  !draft || (draft.lines.length === 0 && !draft.customer)
    ? "The draft is empty."
    : [
        `Draft order for ${draft.customer ?? "(no customer yet)"}:`,
        ...(draft.lines.length ? draft.lines.map((l) => `- ${l.quantity} x ${l.product}`) : ["- (no lines yet)"]),
        "Nothing is saved to the sales database until submit_draft.",
      ].join("\n");

/**
 * The draft order tools (step 11). The draft lives in the caller's own UserState Durable Object, so a user can build
 * an order over several messages and the next tool call (even on a different Worker copy) sees the same draft.
 * submit_draft saves it in Neon with the SAME function create_order uses, and clears the draft only after that worked.
 */
export function registerDraftTools(
  server: McpServer,
  deps: { database: TenantDatabase; identity: Tenant; state: { name: string; stub: DurableObjectStub<UserState> }; limiter: Limiter; relay?: Relay; codec: ConfirmationCodec },
  { toolError, safely }: Helpers,
): void {
  const { database, identity, state, limiter, relay, codec } = deps;

  server.registerTool(
    "add_to_draft",
    {
      title: "Add to the draft order",
      description:
        "Build the caller's DRAFT order over several messages. Give a product and quantity to add a line (the same product again adds to its " +
        "quantity), and/or the customer (exact email or name) for the order. The draft is kept for the user until they submit or clear it " +
        "(a draft nobody touches for 24 hours is deleted). Nothing is saved to the sales database yet: call view_draft to review it and " +
        "submit_draft to record it. Counts toward the per-user limit of 20 write calls a minute.",
      inputSchema: z.object({
        customer: z.string().trim().min(1).max(200).optional().describe("The customer's exact email or exact name. Sets or replaces the draft's customer."),
        product: z.string().trim().min(1).max(120).optional().describe("Exact product name, any case. Give it together with quantity."),
        quantity: z.number().int().min(1).max(10_000).optional().describe("Units of the product to add, a whole number from 1."),
      }),
      outputSchema: z.object({ draft: DraftOut }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ customer, product, quantity }) => {
      if ((product === undefined) !== (quantity === undefined)) return toolError("Give product and quantity together, or give only the customer.");
      if (!customer && product === undefined) return toolError("Nothing to add. Give a customer, or a product with a quantity.");
      const limited = await limiter("add_to_draft");
      if (limited) return limited;
      return safely("update the draft", async () => {
        const result = await state.stub.addToDraft(state.name, {
          customer,
          line: product !== undefined && quantity !== undefined ? { product, quantity } : undefined,
        });
        if (!result.ok) return toolError(result.reason);
        return { content: [{ type: "text" as const, text: draftText(result.draft) }], structuredContent: { draft: draftData(result.draft) } };
      });
    },
  );

  server.registerTool(
    "view_draft",
    {
      title: "View the draft order",
      description: "Show the caller's current draft order (customer and lines), or say it is empty. Read-only. Use it before submit_draft so the user can confirm.",
      inputSchema: z.object({}),
      outputSchema: z.object({ draft: DraftOut }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () =>
      safely("read the draft", async () => {
        const draft = await state.stub.viewDraft(state.name);
        return { content: [{ type: "text" as const, text: draftText(draft) }], structuredContent: { draft: draftData(draft) } };
      }),
  );

  server.registerTool(
    "clear_draft",
    {
      title: "Clear the draft order",
      description: "Throw away the caller's whole draft order. It cannot be undone, so only call it when the user asks to start over. Counts toward the per-user write limit.",
      inputSchema: z.object({ ...confirmationFields }),
      outputSchema: z.object({ cleared: z.boolean().optional(), confirmation_required: z.boolean().optional(), confirm_word_hint: z.string().optional(), confirmation_token: z.string().optional() }),
      // It deletes the draft (destructive), and clearing an empty draft changes nothing more (idempotent).
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    // Step 16: throwing the draft away needs the person to type "clear".
    requireConfirmation({ codec, identity, toolError }, { tool: "clear_draft", summary: () => "This will THROW AWAY the whole draft order. It cannot be undone.", word: () => "clear" }, async () => {
      const limited = await limiter("clear_draft");
      if (limited) return limited;
      return safely("clear the draft", async () => {
        const cleared = await state.stub.clearDraft(state.name);
        return { content: [{ type: "text" as const, text: cleared ? "The draft was cleared." : "There was no draft to clear." }], structuredContent: { cleared } };
      });
    }),
  );

  server.registerTool(
    "submit_draft",
    {
      title: "Submit the draft order",
      description:
        "Record the caller's draft as a real order in the sales database, with today's catalog prices, then clear the draft. It needs a customer " +
        "and at least one line. Only call it when the user says to submit, after showing them view_draft. If it fails the draft is kept so the " +
        "user can fix it and try again. Counts toward the per-user write limit.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        order: z.object({
          order_ref: z.string(),
          order_date: z.string(),
          customer: z.string(),
          lines: z.array(z.object({ product: z.string(), quantity: z.number(), unit_price: z.number() })),
          total: z.number(),
        }),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async () => {
      const limited = await limiter("submit_draft");
      if (limited) return limited;
      return safely("submit the draft", async () => {
        const draft = await state.stub.viewDraft(state.name);
        if (!draft || draft.lines.length === 0) return toolError("The draft has no lines. Use add_to_draft first.");
        if (!draft.customer) return toolError("The draft has no customer. Call add_to_draft with the customer's exact email or name.");
        // The draft's own id makes a retry safe: the same draft cannot be saved as two orders.
        const order_ref = `DRAFT-${draft.updatedAt.toString(36).toUpperCase()}`;
        const placed = await placeOrder(database, identity, { customer: draft.customer, items: draft.lines, order_ref }, toolError);
        if (!placed.ok) return placed.error; // the draft stays, so the user can fix the customer or a product name
        await state.stub.clearDraft(state.name); // only after the order is saved
        await relay?.(); // step 15: publish the order.created event from the outbox
        const o = placed.order;
        const text =
          `Recorded ${o.order_ref} for ${o.customer} on ${o.order_date}:\n` +
          o.lines.map((l) => `- ${l.quantity} x ${l.product} at Rs ${l.unit_price}`).join("\n") +
          `\nTotal: Rs ${o.total}\nThe draft was cleared.`;
        return {
          content: [{ type: "text" as const, text }],
          structuredContent: { order: { order_ref: o.order_ref, order_date: o.order_date, customer: o.customer, lines: o.lines, total: o.total } },
        };
      });
    },
  );
}
