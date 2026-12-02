import { betterAuth } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { mcp } from "@better-auth/mcp";
import { cimd } from "@better-auth/cimd";
import { fetchClientMetadataResource } from "./cimd-fetch";
import { ORG_CLAIM } from "./identity";

/** The MCP endpoint's full URL. It is the OAuth "resource": tokens are issued for exactly this audience. */
export const mcpResource = (baseURL: string) => `${baseURL.replace(/\/$/, "")}/mcp`;

/**
 * Builds Better Auth for ONE request. A Worker only sees its bindings (the D1
 * database and secrets) inside a request, so nothing here is cached between
 * requests; the state all lives in D1.
 */
export function createAuth(env: Pick<Env, "AUTH_DB" | "BETTER_AUTH_SECRET" | "BETTER_AUTH_URL">) {
  const baseURL = env.BETTER_AUTH_URL;
  const db = env.AUTH_DB;

  return betterAuth({
    baseURL,
    secret: env.BETTER_AUTH_SECRET,
    // Better Auth talks to D1 directly through the binding.
    database: db,
    // The jwt plugin's /token route would hand out session JWTs; MCP clients must use /oauth2/token only.
    disabledPaths: ["/token"],
    emailAndPassword: { enabled: true, minPasswordLength: 10, autoSignIn: true },
    databaseHooks: {
      user: {
        create: {
          // First sign-in: every user gets a personal company and is its admin.
          after: async (user) => {
            const orgId = crypto.randomUUID();
            const now = new Date().toISOString();
            await db.batch([
              db
                .prepare("INSERT INTO organization (id, name, slug, createdAt) VALUES (?1, ?2, ?3, ?4)")
                .bind(orgId, `${user.name || user.email} company`, `personal-${user.id.toLowerCase()}`, now),
              db
                .prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, 'admin', ?4)")
                .bind(crypto.randomUUID(), orgId, user.id, now),
            ]);
          },
        },
      },
      session: {
        create: {
          // Start every session in the user's oldest company; the connect flow can change it.
          before: async (session) => {
            const row = await db
              .prepare("SELECT organizationId FROM member WHERE userId = ?1 ORDER BY createdAt LIMIT 1")
              .bind(session.userId)
              .first<{ organizationId: string }>();
            return { data: { ...session, activeOrganizationId: row?.organizationId ?? null } };
          },
        },
      },
    },
    plugins: [
      // Companies and roles. `creatorRole: "admin"` so a personal company's owner is an admin.
      organization({ creatorRole: "admin" }),
      // The signing keys for access tokens. No Set-Auth-JWT header: only /oauth2/token should issue tokens.
      jwt({ disableSettingJwtHeader: true }),
      // mcp() IS the OAuth server (do not add oauthProvider() as well).
      mcp({
        loginPage: "/sign-in",
        consentPage: "/consent",
        resource: mcpResource(baseURL),
        // The step after sign-in where a person with several companies chooses one.
        postLogin: {
          page: "/select-company",
          shouldRedirect: async ({ session, user, isContinuation }) => {
            const { results } = await db
              .prepare("SELECT organizationId FROM member WHERE userId = ?1")
              .bind(user.id)
              .all<{ organizationId: string }>();
            const ids = results.map((r) => r.organizationId);
            if (!ids.includes(session.activeOrganizationId as string)) return true;
            return !isContinuation && ids.length > 1;
          },
          // Better Auth stores the consent, and later the token, against this ID: the chosen company.
          consentReferenceId: ({ session }) => (session.activeOrganizationId as string | undefined) ?? undefined,
        },
        // Put the chosen company into the access token so tools can read it from a verified source.
        customAccessTokenClaims: ({ referenceId }) => (referenceId ? { [ORG_CLAIM]: referenceId } : {}),
      }),
      // Client ID Metadata Documents: how Claude and ChatGPT identify themselves (no pre-registration).
      cimd({ fetchClientMetadataResource, metadataProfile: "mcp-2026-07-28" }),
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;
