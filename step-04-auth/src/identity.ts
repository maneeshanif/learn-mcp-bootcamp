import type { JWTPayload } from "jose";

/** The namespaced claim our auth server adds to access tokens: the company the user chose when connecting. */
export const ORG_CLAIM = "https://learn-mcp.dev/org_id";

export const ROLES = ["member", "admin"] as const;
export type Role = (typeof ROLES)[number];

/** Who is calling. Built once per request from the verified token and the database, never from tool input. */
export type Identity = {
  userId: string;
  orgId: string;
  role: Role;
  email: string;
};

export class NoAccessError extends Error {}

/**
 * Turns verified token claims into an Identity.
 *
 * The user and company come from the signed token. The ROLE does not: it is
 * looked up in the membership table on every request, so demoting or removing
 * someone takes effect on their very next call, even though their token is
 * still valid for up to an hour.
 */
export async function resolveIdentity(db: D1Database, claims: JWTPayload): Promise<Identity> {
  const userId = typeof claims.sub === "string" ? claims.sub : "";
  const orgId = typeof claims[ORG_CLAIM] === "string" ? (claims[ORG_CLAIM] as string) : "";
  if (!userId || !orgId) {
    throw new NoAccessError("This token has no company. Disconnect and reconnect the connector to choose one.");
  }
  const row = await db
    .prepare(
      `SELECT m.role AS role, u.email AS email
         FROM member m JOIN user u ON u.id = m.userId
        WHERE m.userId = ?1 AND m.organizationId = ?2`,
    )
    .bind(userId, orgId)
    .first<{ role: string; email: string }>();
  if (!row) throw new NoAccessError("You are not a member of this company any more.");
  // Better Auth's built-in roles also include "owner"; we treat anything that is not admin/owner as member.
  const role: Role = row.role === "admin" || row.role === "owner" ? "admin" : "member";
  return { userId, orgId, role, email: row.email };
}

/** Every KV key starts with the company and the owner, so one user's prefix can never match another's. */
export function noteKeyPrefix(identity: Pick<Identity, "orgId" | "userId">): string {
  return `org:${identity.orgId}:user:${identity.userId}:note:`;
}
