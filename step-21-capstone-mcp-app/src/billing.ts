import type { CallToolResult, InputRequiredResult, ServerContext } from "@modelcontextprotocol/server";
import { forTenant, lookupCompany, type TenantDatabase } from "./db";
import { requireConfirmation, type ConfirmationCodec } from "./confirm";
import { allowsBackground, HEAVY_SHARE, HEAVY_TOOLS, monthKey, nextReset, PLANS, UNMETERED_TOOLS, type PaidPlanId, type Plan, type PlanId } from "./plans";
import type { CompanyMeter } from "./company-meter";
import { databaseFor } from "./router";
import { cachePlan, dropCachedPlan, readCachedPlan } from "./settings";
import { createCheckoutSession, planForPrice, type StripeEvent } from "./stripe";
import { SHARED_BINDING, type Tenant } from "./tenant";

type ToolErrorResult = { isError: true; content: { type: "text"; text: string }[] };

// ---- SQL. Every statement filters by org_id itself (a test checks it), on top of row-level security. -------------------------------
export const GET_ACCOUNT_SQL = `SELECT plan, status, stripe_customer_id FROM billing_accounts WHERE org_id = $1`;
export const INSERT_CHECKOUT_SQL = `INSERT INTO billing_checkouts (org_id, session_id, plan, started_by) VALUES ($1, $2, $3, $4)`;
export const GET_CHECKOUT_SQL = `SELECT plan FROM billing_checkouts WHERE org_id = $1 AND session_id = $2`;
export const CLAIM_EVENT_SQL = `
  INSERT INTO billing_events (org_id, event_id, type, stripe_time) VALUES ($1, $2, $3, $4)
  ON CONFLICT (org_id, event_id) DO NOTHING
  RETURNING event_id`;
export const LOCK_ACCOUNT_SQL = `SELECT last_event_at::text AS last_event_at FROM billing_accounts WHERE org_id = $1 FOR UPDATE`;
export const UPSERT_ACCOUNT_SQL = `
  INSERT INTO billing_accounts (org_id, plan, status, stripe_customer_id, stripe_subscription_id, last_event_at)
  VALUES ($1, $2, $3, $4, $5, $6)
  ON CONFLICT (org_id) DO UPDATE
     SET plan = EXCLUDED.plan,
         status = EXCLUDED.status,
         stripe_customer_id = coalesce(EXCLUDED.stripe_customer_id, billing_accounts.stripe_customer_id),
         stripe_subscription_id = coalesce(EXCLUDED.stripe_subscription_id, billing_accounts.stripe_subscription_id),
         last_event_at = EXCLUDED.last_event_at,
         updated_at = now()`;

type BillingEnv = Pick<Env, "HYPERDRIVE" | "HYPERDRIVE_ACME" | "SETTINGS_KV" | "STRIPE_SECRET_KEY" | "STRIPE_WEBHOOK_SECRET" | "STRIPE_PRICE_PRO" | "STRIPE_PRICE_BUSINESS" | "UPGRADE_LINKS" | "BETTER_AUTH_URL">;

/** Billing lives in the SHARED database for every company, whichever database holds its business data. */
export const billingDatabase = (env: Pick<Env, "HYPERDRIVE" | "HYPERDRIVE_ACME">, orgId: string): TenantDatabase => databaseFor({ orgId, dbBinding: SHARED_BINDING }, env);

export type Account = { plan: Plan; status: string };

const asPlanId = (value: string): PlanId => (value in PLANS ? (value as PlanId) : "free");

/** The company's plan from the database (never the cache). No row means the free plan. */
export async function readAccount(env: Pick<Env, "HYPERDRIVE" | "HYPERDRIVE_ACME">, orgId: string): Promise<Account> {
  const row = (await forTenant(billingDatabase(env, orgId), (db) => db.query<{ plan: string; status: string }>(GET_ACCOUNT_SQL, [orgId]))).rows[0];
  return { plan: PLANS[asPlanId(row?.plan ?? "free")], status: row?.status ?? "none" };
}

/**
 * Run-time check for background work (step 13 reports, step 12 imports). Called right before each page or batch, long after the
 * request that started it: a company that cancelled, or whose payment failed, must not keep spending. Reads the DATABASE, not the cache.
 */
export async function backgroundAllowed(env: Pick<Env, "HYPERDRIVE" | "HYPERDRIVE_ACME">, orgId: string): Promise<{ ok: true } | { ok: false; reason: string }> {
  const account = await readAccount(env, orgId);
  if (allowsBackground(account.plan.id, account.status)) return { ok: true };
  return { ok: false, reason: `The company's plan no longer includes background work (it is ${account.plan.label}, status ${account.status}), so this was stopped. Nothing more was done.` };
}

// ---- The billing object a request uses ------------------------------------------------------------------------------------------

export type Billing = {
  account(): Promise<Account>;
  usage(): Promise<{ used: number; limit: number; remaining: number; resetsOn: string }>;
  /** Spends units. Returns a recoverable error when they do not fit; null when the call may go ahead. */
  spend(units: number, tool: string): Promise<ToolErrorResult | null>;
  /** Like spend, but spends nothing. */
  check(units: number, tool: string): Promise<ToolErrorResult | null>;
  /** The gate instrument() runs before every tool: ordinary tools cost 1 unit; unmetered and heavy tools are skipped. */
  gate(tool: string): Promise<ToolErrorResult | null>;
  /** A link for a company admin to open OUTSIDE the chat, or null when upgrade links are switched off (the ChatGPT listing setting). */
  upgradeLink(plan?: PaidPlanId): string | null;
  upgradeLinksEnabled: boolean;
};

export function billingFor(
  env: BillingEnv,
  tenant: Pick<Tenant, "orgId" | "userId" | "requestId">,
  meter: DurableObjectStub<CompanyMeter>,
  toolError: (text: string) => ToolErrorResult,
): Billing {
  const month = monthKey();
  const upgradeLinksEnabled = (env.UPGRADE_LINKS as string) !== "false";
  const upgradeLink = (plan: PaidPlanId = "pro") => (upgradeLinksEnabled ? `${env.BETTER_AUTH_URL.replace(/\/$/, "")}/billing/upgrade?plan=${plan}` : null);

  const account = async (): Promise<Account> => {
    const cached = await readCachedPlan(env.SETTINGS_KV, tenant.orgId);
    if (cached) return { plan: PLANS[asPlanId(cached.plan)], status: cached.status };
    const fresh = await readAccount(env, tenant.orgId);
    await cachePlan(env.SETTINGS_KV, tenant.orgId, { plan: fresh.plan.id, status: fresh.status });
    return fresh;
  };

  const limitMessage = (a: Account, used: number, units: number, tool: string): ToolErrorResult => {
    const link = upgradeLink(a.plan.id === "pro" ? "business" : "pro");
    const how = link
      ? `A company admin can upgrade by opening this link in a browser (it opens outside the chat): ${link}`
      : "Ask a company admin to change the plan on the Stockroom website.";
    return toolError(
      `402 Plan limit reached. ${tool} needs ${units} unit(s), and the ${a.plan.label} plan has used ${used} of ${a.plan.monthlyUnits} this month. ` +
        `Nothing was done. The count restarts on ${nextReset()}. Tell the user; do not retry before then or after upgrading. ${how}`,
    );
  };

  const run = async (units: number, tool: string, spendIt: boolean): Promise<ToolErrorResult | null> => {
    try {
      const a = await account();
      const decision = spendIt ? await meter.spend(tenant.orgId, month, units, a.plan.monthlyUnits) : await meter.check(tenant.orgId, month, units, a.plan.monthlyUnits);
      return decision.allowed ? null : limitMessage(a, decision.used, units, tool);
    } catch (error) {
      // A meter fault must not take every tool down: the limit is a guard rail and the invoice comes from Stripe, not from this count. Logged, fails open.
      console.error("billing meter unavailable", error instanceof Error ? error.message : error);
      return null;
    }
  };

  return {
    account,
    async usage() {
      const a = await account();
      const used = await meter.usage(tenant.orgId, month);
      return { used, limit: a.plan.monthlyUnits, remaining: Math.max(0, a.plan.monthlyUnits - used), resetsOn: nextReset() };
    },
    spend: (units, tool) => run(units, tool, true),
    check: (units, tool) => run(units, tool, false),
    async gate(tool) {
      if (UNMETERED_TOOLS.has(tool) || HEAVY_TOOLS.has(tool)) return null;
      return run(1, tool, true);
    },
    upgradeLink,
    upgradeLinksEnabled,
  };
}

/**
 * Wraps the handler of a HEAVY tool (a report). It checks that the plan allows background work and that the units fit, asks the person to
 * confirm when the action would use a large share of the month (step 16's sealed-state confirmation, with the plain two-call fallback),
 * and only then spends the units and runs the tool. instrument() does not charge these tools, so nothing is charged twice.
 */
export function heavyAction<A extends Record<string, unknown>>(
  deps: { billing: Billing; codec: ConfirmationCodec; identity: Pick<Tenant, "orgId" | "userId">; toolError: (text: string) => ToolErrorResult },
  spec: { tool: string; units: (args: A) => number; describe: (args: A) => string; /** Refuses bad input BEFORE anything is checked or charged. */ precheck?: (args: A) => ToolErrorResult | null },
  handler: (args: A, ctx: ServerContext) => unknown | Promise<unknown>,
) {
  const { billing, codec, identity, toolError } = deps;
  const run = async (args: A, ctx: ServerContext) => {
    const blocked = await billing.spend(spec.units(args), spec.tool);
    return blocked ?? (await handler(args, ctx));
  };
  const confirmed = requireConfirmation({ codec, identity, toolError }, {
    tool: spec.tool,
    summary: (args: A) => `${spec.describe(args)} This uses ${spec.units(args)} of this month's usage units. `,
    word: () => "continue",
  }, run);
  return async (input: A & { confirmation_token?: string; confirm_word?: string }, ctx: ServerContext): Promise<CallToolResult | InputRequiredResult> => {
    const { confirmation_token, confirm_word, ...rest } = input;
    void confirmation_token;
    void confirm_word;
    const args = rest as unknown as A;
    const invalid = spec.precheck?.(args);
    if (invalid) return invalid as CallToolResult;
    const account = await billing.account();
    if (!allowsBackground(account.plan.id, account.status)) {
      const link = billing.upgradeLink("pro");
      return toolError(
        `402 ${spec.tool} runs in the background, which needs the Pro or Business plan (this company is on ${account.plan.label}, status ${account.status}). Nothing was started. ` +
          (link ? `A company admin can upgrade by opening this link in a browser (outside the chat): ${link}` : "Ask a company admin to change the plan on the Stockroom website."),
      );
    }
    const units = spec.units(args);
    const tooBig = await billing.check(units, spec.tool);
    if (tooBig) return tooBig as CallToolResult;
    if (units / account.plan.monthlyUnits >= HEAVY_SHARE) return confirmed(input, ctx);
    return (await run(args, ctx)) as CallToolResult;
  };
}

// ---- Checkout and the webhook ------------------------------------------------------------------------------------------------

/**
 * Creates a Stripe Checkout session for the signed-in company and RECORDS it against that company in Neon. The caller must already have
 * checked that the person is an admin of `orgId`. The company is never put in Stripe metadata: the webhook finds it from this record.
 */
export async function startCheckout(env: BillingEnv, who: { orgId: string; userId: string; email?: string }, plan: PaidPlanId, fetcher?: typeof fetch): Promise<{ url: string; sessionId: string }> {
  const priceId = plan === "pro" ? env.STRIPE_PRICE_PRO : env.STRIPE_PRICE_BUSINESS;
  if (!priceId || priceId.includes("REPLACE")) throw new Error(`The Stripe test price for the ${plan} plan is not configured (STRIPE_PRICE_${plan.toUpperCase()}).`);
  const base = env.BETTER_AUTH_URL.replace(/\/$/, "");
  const session = await createCheckoutSession(env.STRIPE_SECRET_KEY, { priceId, successUrl: `${base}/billing/return?status=success`, cancelUrl: `${base}/billing/return?status=cancel`, customerEmail: who.email }, fetcher);
  await forTenant(billingDatabase(env, who.orgId), (db) => db.query(INSERT_CHECKOUT_SQL, [who.orgId, session.id, plan, who.userId]));
  return { url: session.url, sessionId: session.id };
}

export type EventOutcome = "applied" | "duplicate" | "stale" | "ignored";

/**
 * Applies one VERIFIED Stripe event. The company comes only from our own records (the session or subscription id we stored), never from
 * anything in the event's metadata. Each event is applied once (its id is stored), and an event older than the last one applied is ignored.
 */
export async function applyStripeEvent(env: BillingEnv, event: StripeEvent): Promise<EventOutcome> {
  const object = event.data.object as Record<string, unknown>;
  const sharedUrl = billingDatabase(env, "lookup").connectionString;
  const text = (v: unknown) => (typeof v === "string" ? v : null);

  let orgId: string | null = null;
  if (event.type === "checkout.session.completed") orgId = text(object.id) ? await lookupCompany(sharedUrl, "session", object.id as string) : null;
  else if (event.type === "customer.subscription.updated" || event.type === "customer.subscription.deleted") orgId = text(object.id) ? await lookupCompany(sharedUrl, "subscription", object.id as string) : null;
  if (!orgId) return "ignored";

  const outcome = await forTenant(billingDatabase(env, orgId), async (db) => {
    let plan: PlanId;
    let status: string;
    let customer: string | null = text(object.customer);
    let subscription: string | null = null;
    if (event.type === "checkout.session.completed") {
      const stored = (await db.query<{ plan: string }>(GET_CHECKOUT_SQL, [orgId, object.id])).rows[0];
      if (!stored) return "ignored" as const;
      plan = asPlanId(stored.plan);
      status = "active";
      subscription = text(object.subscription);
    } else {
      subscription = text(object.id);
      const stripeStatus = text(object.status) ?? "";
      const items = (object.items as { data?: { price?: { id?: string } }[] } | undefined)?.data;
      const priceId = items?.[0]?.price?.id;
      if (event.type === "customer.subscription.deleted" || stripeStatus === "canceled" || stripeStatus === "incomplete_expired") {
        plan = "free";
        status = "canceled";
      } else {
        const mapped = planForPrice(priceId, { pro: env.STRIPE_PRICE_PRO, business: env.STRIPE_PRICE_BUSINESS });
        if (!mapped) return "ignored" as const;
        plan = mapped;
        status = stripeStatus === "active" || stripeStatus === "trialing" ? "active" : "past_due";
      }
    }
    // Once per event id. A second delivery inserts nothing and changes nothing.
    const claimed = await db.query(CLAIM_EVENT_SQL, [orgId, event.id, event.type, event.created]);
    if (claimed.rowCount === 0) return "duplicate" as const;
    // Order: lock the account row (when there is one), and ignore an event older than the newest applied.
    const last = (await db.query<{ last_event_at: string }>(LOCK_ACCOUNT_SQL, [orgId])).rows[0];
    if (last && event.created < Number(last.last_event_at)) return "stale" as const;
    await db.query(UPSERT_ACCOUNT_SQL, [orgId, plan, status, customer, subscription, event.created]);
    return "applied" as const;
  });
  if (outcome === "applied") await dropCachedPlan(env.SETTINGS_KV, orgId);
  return outcome;
}
