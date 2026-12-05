import { Client } from "pg";
import { span } from "./log";

/**
 * Which database a call goes to, and which company it is for. `connectionString` comes from the Hyperdrive
 * binding the tenant router chose (src/router.ts) and `orgId` from the VERIFIED token, never from tool input.
 */
export type TenantDatabase = { connectionString: string; orgId: string };

/**
 * The ONLY way tools reach business data (book lessons 19.8 and 19.9).
 *
 * It opens a connection, starts a transaction, tells Postgres which company this is with
 *   set_config('app.tenant_id', $1, true)
 * (the `true` means "for this transaction only"), runs the tool's queries, and commits. The row-level
 * security policies compare every row's org_id with that setting, so even a query that forgets its
 * `WHERE org_id = ...` can only see this company's rows.
 *
 * Why `true` (transaction-local) and a parameter, never string-building: the connection behind a pool
 * is shared by many requests. A session-level setting would still be there for the NEXT request on the
 * same connection and show it the wrong company. A transaction-local one disappears at COMMIT or ROLLBACK.
 * And the company goes in as $1, so it can't smuggle SQL in.
 *
 * Hyperdrive pools the real connections to Neon. A Worker still opens a short-lived client per call
 * (a Worker must not keep state between requests), but with Hyperdrive that "connection" is cheap:
 * it talks to a nearby pooler, not all the way to the database.
 *
 * The error listener matters: if Postgres drops the connection while it is idle, pg emits an "error"
 * event. With no listener that is an unhandled error and the request crashes.
 */
export function forTenant<T>(ctx: TenantDatabase, work: (db: Client) => Promise<T>): Promise<T> {
  if (!ctx.orgId) throw new Error("forTenant needs a company. It comes from the verified token.");
  // A custom span (step 17) around the whole transaction: connect, set the company, run the work, commit.
  return span("db.transaction", { orgId: ctx.orgId }, () => runInTransaction(ctx, work));
}

async function runInTransaction<T>(ctx: TenantDatabase, work: (db: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: ctx.connectionString });
  client.on("error", (error) => console.error("postgres connection error", error));
  await client.connect();
  try {
    await client.query("BEGIN");
    try {
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [ctx.orgId]);
      const result = await work(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    }
  } finally {
    // Closing can fail if the connection is already gone; that is fine.
    await client.end().catch(() => {});
  }
}

/**
 * The ONE query that runs with no company set (step 20). A Stripe webhook arrives with no signed-in user, so there is no
 * company to put in `set_config`, and forced row-level security would hide every row. This runs one of two fixed SQL
 * functions (written in migration 0016) that take a Stripe id and return only the company id behind it, or nothing. It is a
 * closed list: the caller picks the function by name from this type, never passes SQL. The caller then calls forTenant with
 * the company it found, before it changes anything.
 */
export type CompanyLookup = "session" | "subscription";
const LOOKUP_SQL: Record<CompanyLookup, string> = {
  session: "SELECT billing_company_for_session($1) AS org_id",
  subscription: "SELECT billing_company_for_subscription($1) AS org_id",
};
export async function lookupCompany(connectionString: string, kind: CompanyLookup, stripeId: string): Promise<string | null> {
  const client = new Client({ connectionString });
  client.on("error", (error) => console.error("postgres connection error", error));
  await client.connect();
  try {
    const result = await client.query<{ org_id: string | null }>(LOOKUP_SQL[kind], [stripeId]);
    return result.rows[0]?.org_id ?? null;
  } finally {
    await client.end().catch(() => {});
  }
}
