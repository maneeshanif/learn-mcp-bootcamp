import type { JWTPayload } from "jose";

/** The namespaced claim our auth server adds to access tokens: the company the user chose when connecting. */
export const ORG_CLAIM = "https://learn-mcp.dev/org_id";

export const ROLES = ["member", "admin"] as const;
export type Role = (typeof ROLES)[number];

/**
 * How a company's data is kept apart (book lesson 19.7):
 *   shared      many companies in one database, kept apart by row-level security (the default);
 *   enterprise  the company has its own database behind its own Hyperdrive binding.
 */
export type Tier = "shared" | "enterprise";

/**
 * The Hyperdrive bindings a company may be routed to. The D1 `tenants` table stores one of these names, and
 * the router refuses anything else, so a bad row can never make the Worker reach for a binding it should not.
 * A new dedicated company means a new binding in wrangler.jsonc, a new name here and one `tenants` row.
 */
export const DATABASE_BINDINGS = ["HYPERDRIVE", "HYPERDRIVE_ACME"] as const;
export type DatabaseBinding = (typeof DATABASE_BINDINGS)[number];
export const SHARED_BINDING: DatabaseBinding = "HYPERDRIVE";

/**
 * Who is calling, and for which company. Resolved ONCE per request by resolveTenant() from the verified token
 * and the database, then handed to every tool, resource and prompt. It is never built from tool input.
 */
export type Tenant = {
  userId: string;
  orgId: string;
  role: Role;
  tier: Tier;
  email: string;
  /** Which Hyperdrive binding holds this company's data (HYPERDRIVE for the shared tier). Only the router reads it. */
  dbBinding: DatabaseBinding;
  /** Ties every log line, queue message and audit entry of this request together. */
  requestId: string;
};

export class NoAccessError extends Error {}

/**
 * Turns verified token claims into a Tenant.
 *
 * The user and company come from the signed token (the company is the one the person chose when they
 * connected; a token speaks for one company for its whole life). Membership, ROLE and TIER do not: they are
 * looked up in the database on every request. So removing someone, demoting an admin or moving a company
 * to a dedicated database takes effect on the very next call, even though the token is valid for up to an hour.
 */
export async function resolveTenant(db: D1Database, claims: JWTPayload, requestId: string = crypto.randomUUID()): Promise<Tenant> {
  const userId = typeof claims.sub === "string" ? claims.sub : "";
  const orgId = typeof claims[ORG_CLAIM] === "string" ? (claims[ORG_CLAIM] as string) : "";
  if (!userId || !orgId) {
    throw new NoAccessError("This token has no company. Disconnect and reconnect the connector to choose one.");
  }
  const row = await db
    .prepare(
      `SELECT m.role AS role, u.email AS email, t.tier AS tier, t.db_binding AS db_binding
         FROM member m
         JOIN user u ON u.id = m.userId
         LEFT JOIN tenants t ON t.org_id = m.organizationId
        WHERE m.userId = ?1 AND m.organizationId = ?2`,
    )
    .bind(userId, orgId)
    .first<{ role: string; email: string; tier: string | null; db_binding: string | null }>();
  if (!row) throw new NoAccessError("You are not a member of this company any more.");

  // A company with no `tenants` row is a normal shared-tier company (every personal company is).
  const tier: Tier = row.tier === "enterprise" ? "enterprise" : "shared";
  const dbBinding = (row.db_binding ?? SHARED_BINDING) as string;
  // Fail closed: an unknown binding, or a shared company pointed anywhere but the shared database, is a
  // configuration mistake, and guessing a database for it is how data leaks.
  if (!(DATABASE_BINDINGS as readonly string[]).includes(dbBinding) || (tier === "shared") !== (dbBinding === SHARED_BINDING)) {
    throw new NoAccessError("This company's database is not set up correctly. Ask the Stockroom team to check it.");
  }

  // Better Auth's built-in roles also include "owner"; we treat anything that is not admin/owner as member.
  const role: Role = row.role === "admin" || row.role === "owner" ? "admin" : "member";
  return { userId, orgId, role, tier, email: row.email, dbBinding: dbBinding as DatabaseBinding, requestId };
}

// ---------------------------------------------------------------------------------------------------------
// Tenant-scoped helpers. Every later step builds names and messages with THESE, never by hand, so no key,
// object, queue message, Workflow run, task or event can be created without a company in it.
// ---------------------------------------------------------------------------------------------------------

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const PART = /^[A-Za-z0-9._-]{1,128}$/;

function checkedOrg(ctx: { orgId: string }): string {
  if (!ID.test(ctx.orgId)) throw new Error("Not a valid company id for a tenant-scoped name.");
  return ctx.orgId;
}

/**
 * A Workers KV key (or cache key) that always starts with the company: tenantKey(ctx, "settings") is
 * "org:<orgId>:settings". Parts may not contain ":" or spaces, so a part can never look like the start of
 * another company's key.
 */
export function tenantKey(ctx: { orgId: string }, ...parts: string[]): string {
  if (parts.length === 0) throw new Error("tenantKey needs at least one part after the company.");
  for (const part of parts) {
    if (!PART.test(part)) throw new Error(`"${part}" is not allowed in a tenant key (letters, digits, dot, dash and underscore only).`);
  }
  return `org:${checkedOrg(ctx)}:${parts.join(":")}`;
}

/**
 * The name of a Durable Object for this caller: "org:<orgId>:user:<userId>" by default, or "org:<orgId>" for
 * state the whole company shares (a rate limit, a quota). Built from the verified Tenant, never from tool input.
 */
export function tenantObjectName(ctx: { orgId: string; userId: string }, scope: "user" | "company" = "user"): string {
  const org = checkedOrg(ctx);
  if (scope === "company") return `org:${org}`;
  if (!ID.test(ctx.userId)) throw new Error("Not a valid user id for a tenant-scoped name.");
  return `org:${org}:user:${ctx.userId}`;
}

/**
 * Carried by every queue message, Workflow run, task and event from step 11 on. The handler re-checks it
 * (is this user still a member? what is their role now?) before it touches data.
 */
export type TenantEnvelope = { orgId: string; userId: string; requestId: string };

export function envelopeFor(ctx: Pick<Tenant, "orgId" | "userId" | "requestId">): TenantEnvelope {
  return { orgId: ctx.orgId, userId: ctx.userId, requestId: ctx.requestId };
}

/** A message from the outside is not trusted until it parses as an envelope. */
export function parseEnvelope(value: unknown): TenantEnvelope {
  const v = value as Partial<TenantEnvelope> | null;
  if (!v || typeof v !== "object" || !ID.test(String(v.orgId)) || !ID.test(String(v.userId)) || typeof v.requestId !== "string" || !v.requestId) {
    throw new Error("Not a valid tenant envelope (orgId, userId and requestId are all required).");
  }
  return { orgId: v.orgId as string, userId: v.userId as string, requestId: v.requestId };
}

/**
 * AUTHORITY AT RUN TIME (steps 12 to 16). Background work (a queue message, a Workflow step, a task) can run long after the
 * request that started it, and the person may have been removed or demoted since. So a handler never trusts the role it
 * saw when the work began: it calls this to look up the user's CURRENT membership, role and database in D1, right before
 * each consequential action. Throws NoAccessError when the user is no longer a member of that company.
 */
export async function tenantForEnvelope(db: D1Database, envelope: TenantEnvelope): Promise<Tenant> {
  return resolveTenant(db, { sub: envelope.userId, [ORG_CLAIM]: envelope.orgId }, envelope.requestId);
}

/**
 * Which database holds a company's data, WITHOUT requiring the user to still be a member. Only for recording an outcome
 * about work that already exists (for example marking an import "refused" because its user was removed): the handler
 * still may not read or change anything else, and it never calls this to decide what a person may do.
 */
export async function bindingForOrg(db: D1Database, orgId: string): Promise<DatabaseBinding> {
  const row = await db.prepare("SELECT db_binding FROM tenants WHERE org_id = ?1").bind(orgId).first<{ db_binding: string | null }>();
  const binding = row?.db_binding ?? SHARED_BINDING;
  if (!(DATABASE_BINDINGS as readonly string[]).includes(binding)) throw new Error("This company's database is not set up correctly.");
  return binding as DatabaseBinding;
}
