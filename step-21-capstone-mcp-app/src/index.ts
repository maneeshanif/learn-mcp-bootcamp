import { env } from "cloudflare:workers";
import { createMcpHandler } from "agents/mcp/server";
import { McpServer, type McpServerFactory } from "@modelcontextprotocol/server";
import { requireMcpAuth } from "@better-auth/mcp";
import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import { createAuth, mcpResource } from "./auth";
import { registerCompanyTools } from "./company-tools";
import { acceptInvitation, InvitationError, pendingInvitationsFor } from "./invitations";
import { databaseFor } from "./router";
import { NoAccessError, resolveTenant, tenantObjectName, type Tenant } from "./tenant";
import { ICON_DATA_URI, ICON_SVG } from "./icon";
import { acceptInvitationPage, consentPage, htmlResponse, newNonce, selectCompanyPage, signInPage } from "./pages";
import { registerTools, safely, toolError } from "./tools";
import { embedderFor, thresholdFor } from "./embed";
import { registerSearchTools } from "./search-tools";
import { registerWidgets } from "./widgets";
import { registerWidgetTools } from "./widget-tools";
import { skillsFor } from "./skills";
import type { ImportMessage } from "./imports";
import type { EventMessage } from "./events";
import { relayFor } from "./event-relay";
import { registerEventTools } from "./event-tools";
import { handleEventBatch, handleEventDeadLetters } from "./event-consumer";
import { limiterFor, userStateFor } from "./rate-limit";
import { registerDraftTools } from "./draft-tools";
import { registerImportTools } from "./import-tools";
import { registerReportTools } from "./report-tools";
import { registerTaskTools } from "./task-tools";
import { confirmationCodec } from "./confirm";
import { instrument } from "./instrument";
import { applyStripeEvent, billingFor, startCheckout } from "./billing";
import { registerBillingTools } from "./billing-tools";
import { parseStripeEvent, verifyStripeSignature } from "./stripe";
import { billingReturnPage } from "./pages";
import type { PaidPlanId } from "./plans";
import { registerAuditTools } from "./audit-tools";
import { handleDeadLetters, handleImportBatch } from "./import-consumer";

// A Durable Object class must be exported from the Worker's entry file so Cloudflare can find it (see wrangler.jsonc).
export { UserState } from "./user-state";
// Likewise a Workflow class (step 13).
export { SalesReportWorkflow } from "./sales-report";
// And the per-company events object (step 15).
export { CompanyEvents } from "./company-events";
// And the per-company usage meter (step 20).
export { CompanyMeter } from "./company-meter";

/**
 * The factory. The handler calls it on EVERY request, so each request gets a
 * brand-new McpServer. It is also where the tenant arrives: the route below
 * verified the token, resolved who is calling and for which company (and which
 * database holds its data), and passed that in as `authInfo`. Tools never
 * receive a user or company as an argument.
 */
const createServer: McpServerFactory = (ctx) => {
  const tenant = ctx.authInfo?.extra?.tenant as Tenant | undefined;
  if (!tenant) throw new Error("No verified tenant on this request. The /mcp route must authenticate first.");

  // Step 16: confirmations (requestState) are sealed with a key kept as a Wrangler secret and bound to THIS verified company and user.
  const codec = confirmationCodec(env.REQUEST_STATE_KEY, tenant);
  const server = new McpServer(
    {
      name: "learn-mcp-step-21",
      title: "Stockroom Step 21",
      version: "1.0.0",
      icons: [{ src: ICON_DATA_URI, mimeType: "image/svg+xml", sizes: ["any"] }],
    },
    // Every echoed requestState is verified (signature, expiry, company, user, method) BEFORE a handler runs; a bad one never reaches a tool.
    { requestState: { verify: (state, ctx) => codec.verify(state, ctx) } },
  );

  // The tenant router picks the database (shared or this company's own). Tools get the result and never see the tier.
  const database = databaseFor(tenant, env);
  // Step 16: from here on every registered tool is scope-checked (when enforced) and audited, without each tool remembering to.
  // Step 20: this company's usage meter (a Durable Object named "org:<orgId>" from the verified company) and the plan check every tool call goes through.
  const billing = billingFor(env, tenant, env.COMPANY_METER.getByName(tenantObjectName(tenant, "company")), toolError);
  instrument(server, { database, identity: tenant, enforceScopes: (env.ENFORCE_TOOL_SCOPES as string) === "true", billing });
  console.log(JSON.stringify({ event: "tenant", org: tenant.orgId, tier: tenant.tier, database: tenant.dbBinding, requestId: tenant.requestId }));

  // Step 11: this caller's own Durable Object (named from the verified company and user), and the rate limit every write tool checks first.
  const state = userStateFor(env, tenant);
  const limiter = limiterFor(state, toolError);

  // The sales tools reach Neon through Hyperdrive, as the least-privilege connector role.
  // Step 15: events are written to an outbox in the order's own transaction; this relay publishes them to a queue afterwards.
  const relay = relayFor(database, tenant, env.EVENTS_QUEUE);
  registerTools(server, database, tenant, env.AUTH_DB, limiter, relay, codec);
  // The draft order (step 11): built over several messages in the caller's UserState object, saved in Neon by submit_draft.
  registerDraftTools(server, { database, identity: tenant, state, limiter, relay, codec }, { toolError, safely });
  // Search by meaning (step 8): policy passages and product descriptions, in the same database under the same row-level security.
  registerSearchTools(server, database, tenant, { embed: embedderFor(env), threshold: thresholdFor(env), limiter }, { toolError, safely });
  // Screens (step 9): the React pages as ui:// resources, and the tools behind the order form. The orders table and the
  // sales chart are attached to list_orders and get_sales_summary in order-tools.ts.
  registerWidgets(server);
  registerWidgetTools(server, database, tenant, { toolError, safely });
  // Bulk import through a queue (step 12): the tool answers at once, the queue consumer below saves the rows later.
  registerImportTools(server, { database, identity: tenant, queue: env.ORDER_IMPORTS, limiter }, { toolError, safely });
  // Durable sales reports (step 13): a Workflow started, followed and approved through these tools.
  registerReportTools(server, { database, identity: tenant, workflow: env.SALES_REPORT, limiter, billing, codec }, { toolError, safely });
  // The same Workflow as an MCP task (step 14): a handle at once, then get_task, update_task, cancel_task and get_task_result.
  registerTaskTools(server, { database, identity: tenant, workflow: env.SALES_REPORT, limiter, codec, billing }, { toolError, safely });
  // Events (step 15): subscriptions in the company's own Durable Object, and list_recent_events as the fallback for every client.
  registerEventTools(server, { database, identity: tenant, company: env.COMPANY_EVENTS.getByName(tenantObjectName(tenant, "company")), relay, limiter }, { toolError, safely });
  // Plans and usage (step 20): get_my_plan for everyone, upgrade_plan for admins (not registered when upgrade links are off).
  registerBillingTools(server, { identity: tenant, billing, env }, { toolError, safely });
  // The audit log (step 16), admin only.
  registerAuditTools(server, { database, identity: tenant }, { toolError, safely });
  // The company tools: settings (cached in KV under the company's own key), members and invitations.
  registerCompanyTools(
    server,
    { tenant, database, settingsKv: env.SETTINGS_KV, authDb: env.AUTH_DB, auth: () => createAuth(env), baseUrl: env.BETTER_AUTH_URL, limiter, codec },
    { toolError, safely },
  );
  // Skills over MCP (step 10): the shared monthly-sales-review skill and this company's own company-playbook skill.
  // Built for THIS caller (tenant and database from the verified token) and attached before the server connects.
  skillsFor(tenant, database).attach(server);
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
      let tenant: Tenant;
      try {
        tenant = await resolveTenant(env.AUTH_DB, claims);
      } catch (error) {
        if (error instanceof NoAccessError) return forbidden(error.message);
        throw error;
      }
      return handler.fetch(req, {
        authInfo: {
          token: "", // the raw token is never passed on
          clientId: typeof claims.azp === "string" ? claims.azp : "unknown",
          scopes: typeof claims.scope === "string" ? claims.scope.split(" ") : [],
          extra: { tenant },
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

/**
 * /accept-invitation: a signed-in page. The server sends no email, so an invited person signs in with the
 * invited address and accepts here. Which invitations show up (and which can be accepted) depends only on the
 * email of the SESSION, never on anything in the request.
 */
async function acceptInvitationRoute(request: Request): Promise<Response> {
  const auth = createAuth(env);
  const session = await auth.api.getSession({ headers: request.headers });
  if (request.method === "POST") {
    if (!session) return Response.json({ message: "Please sign in first." }, { status: 401 });
    // A browser sends Origin on a POST; refuse anything that did not come from this site's own page.
    if (request.headers.get("Origin") !== new URL(env.BETTER_AUTH_URL).origin) {
      return Response.json({ message: "This request did not come from the invitation page." }, { status: 403 });
    }
    const body = (await request.json().catch(() => null)) as { invitationId?: unknown } | null;
    if (typeof body?.invitationId !== "string" || !body.invitationId) return Response.json({ message: "invitationId is required." }, { status: 400 });
    try {
      const joined = await acceptInvitation(auth, env.AUTH_DB, { id: session.user.id, email: session.user.email }, body.invitationId);
      return Response.json(joined);
    } catch (error) {
      if (error instanceof InvitationError) return Response.json({ message: error.message }, { status: 403 });
      throw error;
    }
  }
  if (!session) return Response.redirect(new URL("/sign-in?next=/accept-invitation", request.url).toString(), 302);
  const invitations = await pendingInvitationsFor(env.AUTH_DB, session.user.email);
  const nonce = newNonce();
  return htmlResponse(acceptInvitationPage(nonce, { email: session.user.email, emailVerified: !!session.user.emailVerified, invitations }), nonce);
}

/**
 * POST /stripe/webhook (step 20). Stripe calls this with no signed-in user. The raw body is checked against Stripe's signature FIRST;
 * anything unsigned, altered or older than five minutes is refused before a single byte is parsed. The company is found from our own
 * records (billing.ts), never from the payload. A processing fault answers 500 so Stripe retries; a duplicate or stale event answers 200.
 */
async function stripeWebhookRoute(request: Request): Promise<Response> {
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { Allow: "POST" } });
  const raw = await request.text();
  if (raw.length > 500_000 || !(await verifyStripeSignature(raw, request.headers.get("stripe-signature"), env.STRIPE_WEBHOOK_SECRET))) {
    return new Response("Invalid signature", { status: 400 });
  }
  const event = parseStripeEvent(raw);
  if (!event) return new Response("Not a Stripe event", { status: 400 });
  try {
    const outcome = await applyStripeEvent(env, event);
    console.log(JSON.stringify({ event: "stripe_webhook", type: event.type, id: event.id, outcome }));
    return Response.json({ received: true, outcome });
  } catch (error) {
    console.error("stripe webhook failed", error instanceof Error ? error.message : error);
    return new Response("Could not process the event; Stripe will retry.", { status: 500 });
  }
}

/**
 * GET /billing/upgrade?plan=pro|business: the plain link an admin opens OUTSIDE the chat. It needs a signed-in browser session, checks in the
 * database that the person is an ADMIN of the session's active company, creates the Checkout session for that company and sends the browser to Stripe.
 */
async function billingUpgradeRoute(request: Request): Promise<Response> {
  if ((env.UPGRADE_LINKS as string) === "false") return new Response("Upgrades are not offered here.", { status: 404 });
  const url = new URL(request.url);
  const plan = url.searchParams.get("plan");
  if (plan !== "pro" && plan !== "business") return new Response("Choose plan=pro or plan=business.", { status: 400 });
  const auth = createAuth(env);
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) return Response.redirect(new URL(`/sign-in?next=${encodeURIComponent(`/billing/upgrade?plan=${plan}`)}`, request.url).toString(), 302);
  const orgId = (session.session as { activeOrganizationId?: string | null }).activeOrganizationId;
  const member = orgId ? await env.AUTH_DB.prepare("SELECT role FROM member WHERE organizationId = ?1 AND userId = ?2").bind(orgId, session.user.id).first<{ role: string }>() : null;
  if (!orgId || !member) return new Response("You are not a member of the active company.", { status: 403 });
  if (member.role !== "admin") return new Response("Only a company admin can upgrade the plan. Ask an admin to open this link.", { status: 403 });
  try {
    const { url: checkoutUrl } = await startCheckout(env, { orgId, userId: session.user.id, email: session.user.email }, plan as PaidPlanId);
    return Response.redirect(checkoutUrl, 303);
  } catch (error) {
    console.error("could not start the checkout", error instanceof Error ? error.message : error);
    return new Response("The checkout could not be started. Try again in a moment.", { status: 502 });
  }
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
    if (pathname === "/stripe/webhook") return stripeWebhookRoute(request);
    if (pathname === "/billing/upgrade") return billingUpgradeRoute(request);
    if (pathname === "/billing/return") {
      const nonce = newNonce();
      return htmlResponse(billingReturnPage(nonce, new URL(request.url).searchParams.get("status") === "success"), nonce);
    }
    if (pathname === "/consent") return consentRoute(request);
    if (pathname === "/select-company") return selectCompanyRoute(request);
    if (pathname === "/accept-invitation") return acceptInvitationRoute(request);
    if (pathname === "/icon.svg") {
      // The icon is public and static, so it can be fetched and cached freely.
      return new Response(ICON_SVG, {
        headers: { "Content-Type": "image/svg+xml", "Cache-Control": "public, max-age=86400" },
      });
    }
    return new Response("Stockroom MCP server (step 12). Connect it at /mcp from Claude or ChatGPT.", {
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  },
  // Queue consumer (step 12): the same Worker that serves /mcp also receives the queue's batches. The dead-letter queue is
  // named like the main one plus "-dlq"; its messages are the ones whose retries ran out.
  async queue(batch, env) {
    // Two queue families live in this Worker: the order imports (step 12) and the events (step 15). Names end in "-dlq" for dead letters.
    const dead = batch.queue.endsWith("-dlq");
    if (batch.queue.includes("-events")) {
      if (dead) await handleEventDeadLetters(env, batch.messages);
      else await handleEventBatch(env, batch.messages);
    } else if (dead) await handleDeadLetters(env, batch.messages);
    else await handleImportBatch(env, batch.messages);
  },
} satisfies ExportedHandler<Env, ImportMessage | EventMessage>;
