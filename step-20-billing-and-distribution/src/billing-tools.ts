import type { McpServer } from "@modelcontextprotocol/server";
import { inputRequired, inputResponse } from "@modelcontextprotocol/server";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import { startCheckout, type Billing } from "./billing";
import { supportsElicitation } from "./confirm";
import { PLANS, type PaidPlanId } from "./plans";
import type { Tenant } from "./tenant";
import { WIDGETS } from "./widgets";

type ToolErrorResult = { isError: true; content: { type: "text"; text: string }[] };
type Helpers = {
  toolError: (text: string) => ToolErrorResult;
  safely: <T>(action: string, work: () => Promise<T>) => Promise<T | ToolErrorResult>;
};

/**
 * The billing tools (step 20). Neither takes a company or a user: both come from the verified token.
 *  - get_my_plan: the plan, this month's usage and what the plan includes. Any member. Always works, even over the limit.
 *  - upgrade_plan: starts a Stripe TEST-mode Checkout for the signed-in company. Admins only. It never takes card details and never
 *    changes the plan: only Stripe's webhook does that, after the payment. Not registered at all when upgrade links are off
 *    (the ChatGPT directory setting, see DISTRIBUTION.md).
 */
export function registerBillingTools(
  server: McpServer,
  deps: { identity: Tenant; billing: Billing; env: Parameters<typeof startCheckout>[0] },
  { toolError, safely }: Helpers,
): void {
  const { identity, billing, env } = deps;

  registerAppTool(
    server,
    "get_my_plan",
    {
      title: "My plan and usage",
      description:
        "Show this company's plan (Free, Pro or Business), how many usage units it has used this month out of its limit, when the count restarts, " +
        "and whether the plan includes background work (reports and imports). Use it when the user asks about their plan, limits, usage, " +
        "'why was I blocked' or 'how much do I have left'. Works even when the limit has been reached. Read-only, and it does not use up any units.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        plan: z.enum(["free", "pro", "business"]),
        plan_label: z.string(),
        status: z.string().describe("none (never subscribed), active, past_due or canceled."),
        used: z.number(),
        limit: z.number(),
        remaining: z.number(),
        resets_on: z.string(),
        background_work: z.boolean().describe("True when reports and imports are allowed right now."),
        can_upgrade: z.boolean().describe("True when this person can ask to upgrade from the chat (an admin, upgrade links on, not already on the top plan)."),
        price_usd: z.number().nullable().describe("Monthly price of the next plan up, or null when upgrades are not offered."),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: WIDGETS.planUsage.uri } },
    },
    async () =>
      safely("read the plan", async () => {
        const [account, usage] = await Promise.all([billing.account(), billing.usage()]);
        const next = account.plan.id === "free" ? PLANS.pro : account.plan.id === "pro" ? PLANS.business : null;
        const canUpgrade = billing.upgradeLinksEnabled && identity.role === "admin" && next !== null;
        const view = {
          plan: account.plan.id,
          plan_label: account.plan.label,
          status: account.status,
          used: usage.used,
          limit: usage.limit,
          remaining: usage.remaining,
          resets_on: usage.resetsOn,
          background_work: account.plan.background && account.status === "active",
          can_upgrade: canUpgrade,
          price_usd: billing.upgradeLinksEnabled && next ? next.priceUsd : null,
        };
        return {
          content: [
            {
              type: "text" as const,
              text: `${view.plan_label} plan (${view.status}): ${view.used} of ${view.limit} units used this month, ${view.remaining} left, restarts on ${view.resets_on}. Reports and imports: ${view.background_work ? "included" : "not included"}.`,
            },
          ],
          structuredContent: view,
        };
      }),
  );

  if (!billing.upgradeLinksEnabled) return;

  server.registerTool(
    "upgrade_plan",
    {
      title: "Upgrade the plan",
      description:
        "Start an upgrade to the Pro or Business plan for this company. Admins only. It opens a secure Stripe Checkout page in the browser (TEST mode in this " +
        "bootcamp): the user pays THERE, never in the chat, and the plan changes only when Stripe confirms the payment, so afterwards call get_my_plan to check. " +
        "Use it when the user asks to upgrade, to buy a plan or to get more usage. Never ask the user for card details. It creates a checkout session but charges nothing by itself.",
      inputSchema: z.object({ plan: z.enum(["pro", "business"]).describe("The plan to upgrade to.") }),
      outputSchema: z.object({ plan: z.string(), checkout_url: z.string().nullable(), note: z.string() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async ({ plan }, ctx) => {
      if (identity.role !== "admin") return toolError("403 Forbidden: only company admins can upgrade the plan. Your role in this company is member. Ask a company admin.");
      // Round 2 of the URL elicitation: the person came back from the Checkout page. Nothing is created again; the plan changes only by webhook.
      if (ctx.mcpReq.inputResponses && inputResponse(ctx.mcpReq.inputResponses, "open").kind === "elicit") {
        return {
          content: [{ type: "text" as const, text: "Thanks. The plan changes only when Stripe confirms the payment (usually a few seconds). Call get_my_plan to see the result." }],
          structuredContent: { plan, checkout_url: null, note: "Waiting for Stripe's confirmation." },
        };
      }
      return safely("start the checkout", async () => {
        const account = await billing.account();
        if (account.plan.id === plan && account.status === "active") return toolError(`This company is already on the ${account.plan.label} plan. Nothing was started.`);
        const { url } = await startCheckout(env, { orgId: identity.orgId, userId: identity.userId, email: identity.email }, plan as PaidPlanId);
        const message = `Open Stripe Checkout (test mode) to upgrade ${PLANS[plan].label} for $${PLANS[plan].priceUsd}/month. Pay on that page, not in the chat.`;
        if (supportsElicitation(ctx)) return inputRequired({ inputRequests: { open: inputRequired.elicitUrl({ message, url }) } });
        return {
          content: [{ type: "text" as const, text: `${message}\nGive the user this link and ask them to open it in a browser: ${url}\nThe plan changes only when Stripe confirms the payment. Afterwards call get_my_plan.` }],
          structuredContent: { plan, checkout_url: url, note: "Opens outside the chat. The plan changes only by Stripe's webhook." },
        };
      });
    },
  );
}
