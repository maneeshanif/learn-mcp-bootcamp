import { DurableObject } from "cloudflare:workers";

export type Spend = { allowed: boolean; used: number; limit: number };

/**
 * One CompanyMeter per COMPANY, named "org:<orgId>" by tenantObjectName(ctx, "company") from the verified company, never from tool
 * input. It counts the company's usage units for the current month.
 *
 * Why a Durable Object: every tool call of every member, on any Worker instance anywhere, reaches this ONE object, one at a time.
 * Twenty calls at once therefore cannot all read "99 used" and all be let through (a database read-then-write could). The object
 * reads, decides and writes with no await in between except its own storage (whose input gate keeps other calls out meanwhile).
 * The count restarts when the month key changes. It is a meter, not a ledger: the invoice comes from Stripe, not from this number.
 */
export class CompanyMeter extends DurableObject<Env> {
  // Calls to one meter are queued one after another. Reading the count, checking the limit and writing it back are separate awaits, so two
  // calls that arrive together could both read the same count and both be let through (found by the "twenty calls at once" test).
  private queue: Promise<unknown> = Promise.resolve();
  private serial<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work, work);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async load(orgId: string, month: string): Promise<number> {
    const owner = await this.ctx.storage.get<string>("org");
    if (owner === undefined) await this.ctx.storage.put("org", orgId);
    else if (owner !== orgId) throw new Error("This object belongs to another company.");
    const stored = await this.ctx.storage.get<string>("month");
    if (stored !== month) {
      await this.ctx.storage.put({ month, used: 0 });
      return 0;
    }
    return (await this.ctx.storage.get<number>("used")) ?? 0;
  }

  /** Spends `units` if they fit in `limit`; otherwise spends nothing. */
  async spend(orgId: string, month: string, units: number, limit: number): Promise<Spend> {
    return this.serial(async () => {
      const used = await this.load(orgId, month);
      if (used + units > limit) return { allowed: false, used, limit };
      await this.ctx.storage.put("used", used + units);
      return { allowed: true, used: used + units, limit };
    });
  }

  /** Would `units` fit? Spends nothing. */
  async check(orgId: string, month: string, units: number, limit: number): Promise<Spend> {
    const used = await this.load(orgId, month);
    return { allowed: used + units <= limit, used, limit };
  }

  async usage(orgId: string, month: string): Promise<number> {
    return this.load(orgId, month);
  }
}
