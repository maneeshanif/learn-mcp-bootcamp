import { env } from "cloudflare:workers";
import { createMcpHandler } from "agents/mcp/server";
import { McpServer, type McpServerFactory } from "@modelcontextprotocol/server";
import { requireMcpAuth } from "@better-auth/mcp";
import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import { createAuth, mcpResource } from "./auth";
import { NoAccessError, resolveIdentity, type Identity } from "./identity";
import { ICON_DATA_URI, ICON_SVG } from "./icon";
import { consentPage, htmlResponse, newNonce, selectCompanyPage, signInPage } from "./pages";
import { registerPrompts } from "./prompts";
import { registerResources } from "./resources";
import { registerTools } from "./tools";

/**
 * The factory. The handler calls it on EVERY request, so each request gets a
 * brand-new McpServer. It is also where the caller's identity arrives: the
 * route below verified the token, resolved who is calling, and passed that in
 * as `authInfo`. Tools never receive a user or company as an argument.
 */
const createServer: McpServerFactory = (ctx) => {
  const identity = ctx.authInfo?.extra?.identity as Identity | undefined;
  if (!identity) throw new Error("No verified identity on this request. The /mcp route must authenticate first.");

  const server = new McpServer({
    name: "learn-mcp-step-04",
    title: "Stockroom Step 04",
    version: "1.0.0",
    icons: [{ src: ICON_DATA_URI, mimeType: "image/svg+xml", sizes: ["any"] }],
  });

  // After a create or delete, tell clients the resource list changed. `handler`
  // is defined below; the factory only runs per request, after it exists.
  registerTools(server, env.NOTES, identity, env.AUTH_DB, () => handler.notify.resourcesChanged());
  registerResources(server, env.NOTES, identity);
  registerPrompts(server);
  return server;
};

/**
 * Created ONCE, when the Worker starts. It holds only configuration, never
 * data about a request, so sharing it across requests is safe.
 *
 * `legacy: "stateless"` lets clients that still send the old `initialize`
 * handshake connect: each of their POSTs gets a fresh server and no session ID
 * is kept.
 */
const handler = createMcpHandler(createServer, { route: "/mcp", legacy: "stateless" });

/** A JSON-RPC style error response for a signed-in user who may not use this company. */
function forbidden(message: string): Response {
  return Response.json({ jsonrpc: "2.0", error: { code: -32001, message }, id: null }, { status: 403 });
}

/** /mcp: no valid token, no tools. */
async function mcpRoute(request: Request, ctx: ExecutionContext): Promise<Response> {
  // CORS preflights carry no token; the MCP handler answers them.
  if (request.method === "OPTIONS") return handler(request, env, ctx);

  const auth = createAuth(env);
  const protectedRoute = requireMcpAuth(
    auth,
    async (req, claims) => {
      let identity: Identity;
      try {
        identity = await resolveIdentity(env.AUTH_DB, claims);
      } catch (error) {
        if (error instanceof NoAccessError) return forbidden(error.message);
        throw error;
      }
      return handler.fetch(req, {
        authInfo: {
          token: "", // the raw token is never passed on
          clientId: typeof claims.azp === "string" ? claims.azp : "unknown",
          scopes: typeof claims.scope === "string" ? claims.scope.split(" ") : [],
          extra: { identity },
        },
      });
    },
    // Must equal mcp({ resource }): tokens issued for another audience are refused.
    { resource: mcpResource(env.BETTER_AUTH_URL) },
  );
  return protectedRoute(request);
}

/** /consent: shows who is asking and what they want. Only a correctly signed query is trusted. */
async function consentRoute(request: Request): Promise<Response> {
  const auth = createAuth(env);
  const params = new URL(request.url).searchParams;
  const signed = new Set(["sig", "ba_param", ...params.getAll("ba_param")]);
  const query = new URLSearchParams([...params].filter(([key]) => signed.has(key))).toString();
  const { secret } = await auth.$context;
  if (!(await verifyOAuthQueryParams(query, secret))) {
    return new Response("This sign-in link is invalid or has expired. Start again from your AI app.", { status: 400 });
  }
  const verified = new URLSearchParams(query);

  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) return new Response("Please sign in first.", { status: 401 });
  const client = await auth.api.getOAuthClientPublic({
    query: { client_id: verified.get("client_id") ?? "" },
    headers: request.headers,
  });
  const org = await env.AUTH_DB.prepare("SELECT name FROM organization WHERE id = ?1")
    .bind((session.session as { activeOrganizationId?: string | null }).activeOrganizationId ?? "")
    .first<{ name: string }>();

  let redirectHost = verified.get("redirect_uri") ?? "";
  try {
    const u = new URL(redirectHost);
    redirectHost = u.host || u.href; // a custom-scheme redirect has no host: show the whole URI
  } catch {
    // leave as is
  }
  const nonce = newNonce();
  return htmlResponse(
    consentPage(nonce, {
      clientName: client.client_name ?? "An app",
      clientId: verified.get("client_id") ?? "",
      redirectHost,
      scopes: (verified.get("scope") ?? "").split(" ").filter(Boolean),
      company: org?.name ?? "your company",
      email: session.user.email,
    }),
    nonce,
  );
}

async function selectCompanyRoute(request: Request): Promise<Response> {
  const auth = createAuth(env);
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) return new Response("Please sign in first.", { status: 401 });
  const { results } = await env.AUTH_DB.prepare(
    "SELECT o.id AS id, o.name AS name FROM member m JOIN organization o ON o.id = m.organizationId WHERE m.userId = ?1 ORDER BY m.createdAt",
  )
    .bind(session.user.id)
    .all<{ id: string; name: string }>();
  const nonce = newNonce();
  return htmlResponse(selectCompanyPage(nonce, results), nonce);
}

// Export an object with fetch rather than the handler itself: Wrangler treats
// a function default export as a WorkerEntrypoint class.
export default {
  async fetch(request, _env, ctx) {
    const { pathname } = new URL(request.url);

    if (pathname === "/mcp") return mcpRoute(request, ctx);
    // Better Auth's own endpoints, plus the discovery documents clients look for
    // (/.well-known/oauth-authorization-server, /.well-known/oauth-protected-resource, ...).
    if (pathname.startsWith("/api/auth/") || pathname.startsWith("/.well-known/")) {
      return createAuth(env).handler(request);
    }
    if (pathname === "/sign-in") {
      const nonce = newNonce();
      return htmlResponse(signInPage(nonce), nonce);
    }
    if (pathname === "/consent") return consentRoute(request);
    if (pathname === "/select-company") return selectCompanyRoute(request);
    if (pathname === "/icon.svg") {
      // The icon is public and static, so it can be fetched and cached freely.
      return new Response(ICON_SVG, {
        headers: { "Content-Type": "image/svg+xml", "Cache-Control": "public, max-age=86400" },
      });
    }
    return new Response("Stockroom MCP server (step 04). Connect it at /mcp from Claude or ChatGPT.", {
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  },
} satisfies ExportedHandler<Env>;
