import { env, exports } from "cloudflare:workers";
import { expect } from "vitest";
import { createAuth, mcpResource } from "../src/auth";
import { ORG_CLAIM } from "../src/tenant";
// The same SQL that is applied to the real D1 database.
import schemaSql from "../migrations/0001_better_auth.sql?raw";
import tenantsSql from "../migrations/0002_tenants.sql?raw";
import pg from "pg";
import { seedCompany as copyDemoCompany } from "../scripts/seed-lib";

export const MCP_URL = "https://example.com/mcp";

export async function ensureSchema() {
  const existing = await env.AUTH_DB.prepare("SELECT name FROM sqlite_master WHERE name = 'tenants'").first();
  if (existing) return;
  const hasUser = await env.AUTH_DB.prepare("SELECT name FROM sqlite_master WHERE name = 'user'").first();
  const statements = [...(hasUser ? [] : [schemaSql]), tenantsSql]
    .join("\n")
    .split(/;\s*\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  await env.AUTH_DB.batch(statements.map((s) => env.AUTH_DB.prepare(s)));
}

export type Persona = { userId: string; orgId: string; email: string; token: string };

/**
 * Creates (once) a real user through Better Auth's sign-up, so the first-sign-in
 * hook runs and gives them a personal company where they are the admin, then
 * mints an access token for them with the same signing keys the server verifies.
 */
export async function persona(name: string, options: { orgId?: string; plan?: "free" | "pro" | "business" } = {}): Promise<Persona> {
  await ensureSchema();
  const auth = createAuth(env);
  const email = `${name}@example.com`;
  let row = await env.AUTH_DB.prepare("SELECT id FROM user WHERE email = ?1").bind(email).first<{ id: string }>();
  if (!row) {
    await auth.api.signUpEmail({ body: { name, email, password: "correct-horse-battery" } });
    row = await env.AUTH_DB.prepare("SELECT id FROM user WHERE email = ?1").bind(email).first<{ id: string }>();
  }
  const userId = row!.id;
  const org = await env.AUTH_DB.prepare("SELECT organizationId AS id FROM member WHERE userId = ?1 ORDER BY createdAt LIMIT 1")
    .bind(userId)
    .first<{ id: string }>();
  const orgId = options.orgId ?? org!.id;
  // Step 20: every test company starts on the Business plan, so the many calls of older tests never hit a plan limit. The billing
  // tests ask for { plan: "free" } (or set the plan themselves) to test the limits.
  await setPlan(orgId, options.plan ?? "business", { onlyIfMissing: true });
  const { token } = await auth.api.signJWT({
    body: {
      payload: { sub: userId, azp: "test-client", scope: "openid profile", [ORG_CLAIM]: orgId },
      overrideOptions: { jwt: { issuer: `${env.BETTER_AUTH_URL}/api/auth`, audience: mcpResource(env.BETTER_AUTH_URL) } },
    },
  });
  return { userId, orgId, email, token };
}

/** POST one JSON-RPC message to /mcp, the way a client would. Pass a token to be signed in. */
export async function rpc(body: unknown, token?: string): Promise<Response> {
  return exports.default.fetch(
    new Request(MCP_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
    }),
  );
}

/** The server answers as a server-sent event, so pull the JSON out of `data:`. */
export async function readResult(response: Response) {
  const text = await response.text();
  const dataLine = text.split("\n").find((line) => line.startsWith("data:"));
  if (!dataLine) throw new Error(`No data line in response (${response.status}): ${text}`);
  return JSON.parse(dataLine.slice("data:".length).trim());
}

let nextId = 1;
export type ToolResult = {
  isError?: boolean;
  content: { text: string }[];
  structuredContent?: Record<string, any>;
};

/** Call one tool as a given person and return its result object. */
export async function callTool(token: string, name: string, args: Record<string, unknown>): Promise<ToolResult> {
  const response = await rpc({ jsonrpc: "2.0", id: nextId++, method: "tools/call", params: { name, arguments: args } }, token);
  expect(response.status).toBe(200);
  return (await readResult(response)).result as ToolResult;
}

export const textOf = (result: { content: { text: string }[] }) => result.content[0]!.text;

/** Any other JSON-RPC method (tools/list, resources/read, prompts/get ...). */
export async function call(token: string, method: string, params?: unknown) {
  const response = await rpc({ jsonrpc: "2.0", id: nextId++, method, params }, token);
  return readResult(response);
}

/** The OWNER connection string to the test branch (a test-only binding, never a Worker secret). */
export const ownerUrl = () => (env as unknown as { OWNER_DATABASE_URL: string }).OWNER_DATABASE_URL;

/** Opens an owner connection, runs `work` and always closes it. No company is set and no transaction is started. */
export async function ownerRaw<T>(work: (db: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: ownerUrl() });
  client.on("error", () => {});
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end().catch(() => {});
  }
}

/**
 * Runs `work` as the OWNER role in one transaction for one company. On Neon the owner bypasses
 * row-level security, but the tests set the company anyway, as the real scripts do.
 */
export async function ownerAs<T>(orgId: string, work: (db: pg.Client) => Promise<T>): Promise<T> {
  return ownerRaw(async (client) => {
    await client.query("BEGIN");
    try {
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
      const result = await work(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    }
  });
}

/**
 * Copies the demo company's sales into a company, the same code `npm run db:seed` runs. The tests use
 * the real Neon test branch, not a mock, so a wrong SQL statement or policy fails here.
 */
export async function seedCompany(orgId: string): Promise<void> {
  // A company that already has data is left alone (seeding twice would break the UNIQUE keys).
  const has = await ownerAs(orgId, (db) => db.query("SELECT 1 FROM customers WHERE org_id = $1 LIMIT 1", [orgId]));
  if (has.rowCount) return;
  await ownerRaw(async (client) => {
    await client.query("BEGIN");
    try {
      await copyDemoCompany(client, orgId);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    }
  });
}

// ---------------------------------------------------------------------------------------------------------
// Step 7: two kinds of company. Shared tier = the shared database (row-level security). Enterprise tier = Acme's
// own database, behind HYPERDRIVE_ACME. Both live on the test branch.
// ---------------------------------------------------------------------------------------------------------

export const ownerAcmeUrl = () => (env as unknown as { OWNER_ACME_DATABASE_URL: string }).OWNER_ACME_DATABASE_URL;

/** Opens an owner connection to ACME's dedicated database, runs `work`, closes it. */
export async function acmeRaw<T>(work: (db: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: ownerAcmeUrl() });
  client.on("error", () => {});
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end().catch(() => {});
  }
}

/** Owner connection to Acme's database, in one transaction with the company set. */
export async function acmeAs<T>(orgId: string, work: (db: pg.Client) => Promise<T>): Promise<T> {
  return acmeRaw(async (client) => {
    await client.query("BEGIN");
    try {
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
      const result = await work(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    }
  });
}

/** Gives an existing company its own database: one `tenants` row, and the demo sales copied into that database. */
export async function makeEnterprise(orgId: string): Promise<void> {
  await ensureSchema();
  await env.AUTH_DB.prepare("INSERT OR REPLACE INTO tenants (org_id, tier, db_binding) VALUES (?1, 'enterprise', 'HYPERDRIVE_ACME')").bind(orgId).run();
  const has = await acmeAs(orgId, (db) => db.query("SELECT 1 FROM customers WHERE org_id = $1 LIMIT 1", [orgId]));
  if (has.rowCount) return;
  await acmeRaw(async (client) => {
    await client.query("BEGIN");
    try {
      await copyDemoCompany(client, orgId);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    }
  });
}

/** Adds a user to a company with a role (what accepting an invitation does). */
export async function addMember(orgId: string, userId: string, role: "member" | "admin"): Promise<string> {
  const id = crypto.randomUUID();
  await env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, ?4, ?5)")
    .bind(id, orgId, userId, role, new Date().toISOString())
    .run();
  return id;
}

/** A token for a user acting for a given company (the company is what they picked when connecting). */
export async function tokenFor(userId: string, orgId: string): Promise<string> {
  const auth = createAuth(env);
  const { token } = await auth.api.signJWT({
    body: {
      payload: { sub: userId, azp: "test-client", scope: "openid profile", [ORG_CLAIM]: orgId },
      overrideOptions: { jwt: { issuer: `${env.BETTER_AUTH_URL}/api/auth`, audience: mcpResource(env.BETTER_AUTH_URL) } },
    },
  });
  return token;
}

/**
 * Step 16: calls a destructive tool the way a person does: the first call returns a confirmation, the second sends it back
 * with the word the person typed. Returns the second call's result (or the first, if it was already refused).
 */
export async function confirmed(token: string, name: string, args: Record<string, unknown>, word: string): Promise<ToolResult> {
  const first = await callTool(token, name, args);
  const confirmation = first.structuredContent?.confirmation_token as string | undefined;
  if (first.isError || !confirmation) return first;
  return callTool(token, name, { ...args, confirmation_token: confirmation, confirm_word: word });
}

/**
 * Gives a company a plan in the billing table (the SHARED test database), as the OWNER. `onlyIfMissing` leaves an existing plan alone,
 * so a test that changed the plan is not undone when it asks for the same persona again. "free" means no row (the default).
 */
export async function setPlan(orgId: string, plan: "free" | "pro" | "business", options: { onlyIfMissing?: boolean; status?: string } = {}): Promise<void> {
  if (plan === "free" && options.onlyIfMissing) return;
  await ownerAs(orgId, async (db) => {
    if (plan === "free") {
      await db.query("DELETE FROM billing_accounts WHERE org_id = $1", [orgId]);
      return;
    }
    await db.query(
      `INSERT INTO billing_accounts (org_id, plan, status) VALUES ($1, $2, $3)
       ON CONFLICT (org_id) DO ${options.onlyIfMissing ? "NOTHING" : "UPDATE SET plan = EXCLUDED.plan, status = EXCLUDED.status"}`,
      [orgId, plan, options.status ?? "active"],
    );
  });
}
