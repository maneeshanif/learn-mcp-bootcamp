import { DurableObject } from "cloudflare:workers";

/** At most this many write-tool calls per user in any rolling minute (README step 11, instruction 5). */
export const WRITES_PER_WINDOW = 20;
export const WINDOW_MS = 60_000;
/** A draft nobody touches for this long is deleted by the alarm. */
export const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;
/** A draft is small on purpose: it lives in one object's storage and goes into the model's context. */
export const MAX_DRAFT_LINES = 20;

export type DraftLine = { product: string; quantity: number };
export type Draft = { customer: string | null; lines: DraftLine[]; updatedAt: number };
export type RateDecision = { allowed: true; remaining: number } | { allowed: false; retryAfterSeconds: number };
export type DraftChange = { ok: true; draft: Draft } | { ok: false; reason: string };

/**
 * One UserState object per signed-in user, named org:<orgId>:user:<userId> by tenantObjectName (src/tenant.ts)
 * from the VERIFIED company and user, never from tool input. Every request for that name reaches this one object,
 * so reads and writes are strongly consistent: two simultaneous calls cannot both slip under the rate limit.
 *
 * It holds two small things: the user's draft order and the timestamps of their recent write calls.
 * It is NOT a business database: the order itself is saved in Neon when the draft is submitted.
 */
export class UserState extends DurableObject<Env> {
  /**
   * Belt and braces: the first caller tells the object its own name, and every later call must say the same one.
   * Even if a bug routed another person's request here, the object would refuse it instead of mixing two users' state.
   */
  private async claim(owner: string): Promise<void> {
    const stored = await this.ctx.storage.get<string>("owner");
    if (stored === undefined) {
      await this.ctx.storage.put("owner", owner);
    } else if (stored !== owner) {
      throw new Error("This object belongs to another user.");
    }
  }

  // ---- the draft order ----------------------------------------------------------------------------------

  async viewDraft(owner: string): Promise<Draft | null> {
    await this.claim(owner);
    return (await this.ctx.storage.get<Draft>("draft")) ?? null;
  }

  /** Adds a product line (adding the same product again adds to its quantity) and/or sets the customer. */
  async addToDraft(owner: string, change: { customer?: string | undefined; line?: DraftLine | undefined }): Promise<DraftChange> {
    await this.claim(owner);
    const draft = (await this.ctx.storage.get<Draft>("draft")) ?? { customer: null, lines: [], updatedAt: 0 };
    if (change.customer) draft.customer = change.customer;
    if (change.line) {
      const key = change.line.product.toLowerCase();
      const existing = draft.lines.find((l) => l.product.toLowerCase() === key);
      if (existing) {
        existing.quantity += change.line.quantity;
        if (existing.quantity > 10_000) return { ok: false, reason: `${existing.product} would be more than 10,000 units. Nothing was changed.` };
      } else {
        if (draft.lines.length >= MAX_DRAFT_LINES) return { ok: false, reason: `A draft holds at most ${MAX_DRAFT_LINES} lines. Submit or clear it first.` };
        draft.lines.push({ product: change.line.product, quantity: change.line.quantity });
      }
    }
    draft.updatedAt = Date.now();
    await this.ctx.storage.put("draft", draft);
    await this.scheduleCleanup(draft.updatedAt + DRAFT_TTL_MS);
    return { ok: true, draft };
  }

  async clearDraft(owner: string): Promise<boolean> {
    await this.claim(owner);
    return this.ctx.storage.delete("draft");
  }

  // ---- the rate limit ----------------------------------------------------------------------------------

  /**
   * Records one write-tool call, or says when the user may try again. A sliding window: the timestamps of the
   * calls in the last minute are kept, and a 21st call inside that minute is refused. Reading, pruning and writing
   * happen with no await in between, so the object handles one call at a time and the count is exact.
   */
  async hit(owner: string, now: number = Date.now()): Promise<RateDecision> {
    await this.claim(owner);
    const recent = ((await this.ctx.storage.get<number[]>("hits")) ?? []).filter((t) => t > now - WINDOW_MS);
    if (recent.length >= WRITES_PER_WINDOW) {
      const oldest = recent[0]!;
      await this.ctx.storage.put("hits", recent);
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((oldest + WINDOW_MS - now) / 1000)) };
    }
    recent.push(now);
    await this.ctx.storage.put("hits", recent);
    await this.scheduleCleanup(now + WINDOW_MS);
    return { allowed: true, remaining: WRITES_PER_WINDOW - recent.length };
  }

  // ---- the alarm ----------------------------------------------------------------------------------------

  /** Keeps ONE alarm, at the earliest time something needs cleaning. */
  private async scheduleCleanup(at: number): Promise<void> {
    const current = await this.ctx.storage.getAlarm();
    if (current === null || at < current) await this.ctx.storage.setAlarm(at);
  }

  /**
   * Runs when the alarm fires (Cloudflare wakes the object for it). Deletes a draft untouched for 24 hours and old
   * rate-limit timestamps, then sets the next alarm only if something is left. With no requests and no alarm the object
   * is simply evicted from memory; its storage stays and it wakes on the next request for its name.
   */
  async alarm(): Promise<void> {
    await this.cleanup(Date.now());
  }

  /** The alarm's work, with the clock passed in so a test can move time forward without waiting 24 hours. */
  async cleanup(now: number): Promise<void> {
    let next: number | null = null;

    const draft = await this.ctx.storage.get<Draft>("draft");
    if (draft) {
      if (now - draft.updatedAt >= DRAFT_TTL_MS) await this.ctx.storage.delete("draft");
      else next = draft.updatedAt + DRAFT_TTL_MS;
    }
    const hits = ((await this.ctx.storage.get<number[]>("hits")) ?? []).filter((t) => t > now - WINDOW_MS);
    if (hits.length) {
      await this.ctx.storage.put("hits", hits);
      const at = hits[0]! + WINDOW_MS;
      next = next === null ? at : Math.min(next, at);
    } else {
      await this.ctx.storage.delete("hits");
    }
    if (next !== null) await this.ctx.storage.setAlarm(next);
  }
}
