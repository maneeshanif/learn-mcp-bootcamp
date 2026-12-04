import type { Auth } from "./auth";

/** Invitations last a week, then they stop working. */
export const INVITATION_DAYS = 7;
/** A company can have at most this many open invitations, so a bug or an abuse cannot fill the table. */
export const MAX_PENDING_INVITATIONS = 50;

export type PendingInvitation = { id: string; organizationId: string; company: string; role: string };

/**
 * Open invitations for ONE email address. The caller passes the signed-in user's own email, taken from their
 * session, never from a request body. Expired ones are filtered here, not trusted to a cleanup job.
 */
export async function pendingInvitationsFor(db: D1Database, email: string): Promise<PendingInvitation[]> {
  const { results } = await db
    .prepare(
      `SELECT i.id AS id, i.organizationId AS organizationId, o.name AS company, COALESCE(i.role, 'member') AS role, i.expiresAt AS expiresAt
         FROM invitation i JOIN organization o ON o.id = i.organizationId
        WHERE lower(i.email) = ?1 AND i.status = 'pending'
        ORDER BY i.createdAt LIMIT 20`,
    )
    .bind(email.trim().toLowerCase())
    .all<PendingInvitation & { expiresAt: string | number }>();
  const now = Date.now();
  return results.filter((r) => new Date(r.expiresAt).getTime() > now).map(({ expiresAt: _expiresAt, ...rest }) => rest);
}

export class InvitationError extends Error {}

/**
 * Accepts one invitation for the signed-in user.
 *
 * The rule: only a signed-in user whose account email equals the invited address may accept, and only while the
 * invitation is pending and unexpired. This server sends no email, so it cannot prove the person owns the address
 * (see TENANCY.md, "Limits"): `emailVerified` is reported so a deployment that adds email can require it.
 */
export async function acceptInvitation(
  auth: Auth,
  db: D1Database,
  user: { id: string; email: string },
  invitationId: string,
): Promise<{ company: string; role: string }> {
  const open = (await pendingInvitationsFor(db, user.email)).find((i) => i.id === invitationId);
  if (!open) throw new InvitationError("There is no open invitation for your email address with that id. It may have expired or been used.");
  const { adapter } = await auth.$context;
  const already = await db
    .prepare("SELECT 1 AS found FROM member WHERE organizationId = ?1 AND userId = ?2")
    .bind(open.organizationId, user.id)
    .first();
  if (!already) {
    const role = open.role === "admin" ? "admin" : "member";
    await adapter.create({ model: "member", data: { organizationId: open.organizationId, userId: user.id, role, createdAt: new Date() } });
  }
  await adapter.update({ model: "invitation", where: [{ field: "id", value: open.id }], update: { status: "accepted" } });
  return { company: open.company, role: open.role === "admin" ? "admin" : "member" };
}
