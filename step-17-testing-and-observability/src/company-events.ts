import { DurableObject } from "cloudflare:workers";
import { EVENT_TYPES, type EventType } from "./events";

export const MAX_SUBSCRIPTIONS_PER_USER = 10;
export const MAX_SUBSCRIPTIONS_PER_COMPANY = 100;

export type Subscription = { id: string; userId: string; types: EventType[]; webhookUrl: string | null; createdAt: number };

/**
 * One CompanyEvents object per COMPANY, named "org:<orgId>" by tenantObjectName(ctx, "company") from the verified company, never
 * from tool input. It holds the company's event subscriptions.
 *
 * The trade-off (README step 15, instruction 4): subscriptions could instead live per user in the step 11 UserState object. That is
 * simpler for "my subscriptions", but a company-wide event such as sales.threshold_reached would then have to find every subscribed
 * user's object. One object per company is one place to fan out from, at the price that it holds every member's subscriptions
 * (a small list, capped here) and that all of a company's subscription changes go through one object (fine at this scale).
 * Threshold state is NOT here: it sits in Neon next to the orders, so it changes in the same transaction as the order.
 */
export class CompanyEvents extends DurableObject<Env> {
  /** The first caller names the company; any later call for another company is refused (belt and braces). */
  private async claim(orgId: string): Promise<Subscription[]> {
    const owner = await this.ctx.storage.get<string>("org");
    if (owner === undefined) await this.ctx.storage.put("org", orgId);
    else if (owner !== orgId) throw new Error("This object belongs to another company.");
    return (await this.ctx.storage.get<Subscription[]>("subs")) ?? [];
  }

  async subscribe(orgId: string, userId: string, types: EventType[], webhookUrl: string | null): Promise<{ ok: true; subscription: Subscription } | { ok: false; reason: string }> {
    const subs = await this.claim(orgId);
    const wanted = [...new Set(types)].filter((t): t is EventType => (EVENT_TYPES as readonly string[]).includes(t));
    if (wanted.length === 0) return { ok: false, reason: "Choose at least one known event type." };
    if (subs.filter((s) => s.userId === userId).length >= MAX_SUBSCRIPTIONS_PER_USER) return { ok: false, reason: `You already have ${MAX_SUBSCRIPTIONS_PER_USER} subscriptions. Remove one first.` };
    if (subs.length >= MAX_SUBSCRIPTIONS_PER_COMPANY) return { ok: false, reason: "This company has reached its subscription limit." };
    const subscription: Subscription = { id: `sub-${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`, userId, types: wanted, webhookUrl, createdAt: Date.now() };
    await this.ctx.storage.put("subs", [...subs, subscription]);
    return { ok: true, subscription };
  }

  /** A user sees their own subscriptions; an admin (admin = true) sees the company's. */
  async list(orgId: string, userId: string, admin: boolean): Promise<Subscription[]> {
    const subs = await this.claim(orgId);
    return admin ? subs : subs.filter((s) => s.userId === userId);
  }

  async unsubscribe(orgId: string, userId: string, admin: boolean, id: string): Promise<boolean> {
    const subs = await this.claim(orgId);
    const keep = subs.filter((s) => !(s.id === id && (admin || s.userId === userId)));
    if (keep.length === subs.length) return false;
    await this.ctx.storage.put("subs", keep);
    return true;
  }

  /** Who should be told about this event type, in this company. Used by the queue consumer. */
  async subscribersFor(orgId: string, type: EventType): Promise<Subscription[]> {
    return (await this.claim(orgId)).filter((s) => s.types.includes(type));
  }

  /** Removes every subscription of a user who is no longer a member (called by the consumer). */
  async dropUser(orgId: string, userId: string): Promise<number> {
    const subs = await this.claim(orgId);
    const keep = subs.filter((s) => s.userId !== userId);
    if (keep.length !== subs.length) await this.ctx.storage.put("subs", keep);
    return subs.length - keep.length;
  }
}
