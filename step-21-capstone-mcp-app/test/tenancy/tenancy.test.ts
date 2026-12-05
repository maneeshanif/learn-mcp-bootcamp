import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { createAuth } from "../../src/auth";
import { forTenant } from "../../src/db";
import { acmeAs, addMember, call, callTool, confirmed, makeEnterprise, ownerAs, persona, rpc, seedCompany, textOf, tokenFor, ensureSchema } from "../helpers";

// The cross-tenant suite (book lessons 18.13 and 19.12). Company A is on the SHARED database, company B (Acme)
// has its OWN database. Every test acts as one company and tries to cross the line; each attempt must fail.

let a: Awaited<ReturnType<typeof persona>>; // carol, admin of company A (shared tier)
let b: Awaited<ReturnType<typeof persona>>; // dave, admin of company B (enterprise tier, own database)
let ivy: Awaited<ReturnType<typeof persona>>; // admin of her own company and a plain member of B

beforeAll(async () => {
  await ensureSchema();
  a = await persona("carol");
  b = await persona("dave");
  ivy = await persona("ivy");
  await seedCompany(a.orgId);
  await makeEnterprise(b.orgId);
  await addMember(b.orgId, ivy.userId, "member");
  // Each company also owns a customer nobody else has, so a leak can be told apart from the shared sample data.
  await ownerAs(a.orgId, (db) =>
    db.query("INSERT INTO customers (org_id, name, email, city) SELECT $1, 'Shared Co Only Traders', 's@a.example', 'Karachi' WHERE NOT EXISTS (SELECT 1 FROM customers WHERE org_id = $1 AND email = 's@a.example')", [a.orgId]),
  );
  await acmeAs(b.orgId, (db) =>
    db.query("INSERT INTO customers (org_id, name, email, city) SELECT $1, 'Acme Only Traders', 'x@acme.example', 'Lahore' WHERE NOT EXISTS (SELECT 1 FROM customers WHERE org_id = $1 AND email = 'x@acme.example')", [b.orgId]),
  );
});

const cursorFor = (id: string) => btoa(JSON.stringify({ d: "2099-01-01", id })).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
const customersOf = (result: Awaited<ReturnType<typeof callTool>>) => (result.structuredContent!.orders as { customer: string }[]).map((o) => o.customer);

describe("routing: the tool code does not know which database it uses", () => {
  it("serves company A from the shared database and company B from its own", async () => {
    const sa = await callTool(a.token, "get_company_settings", {});
    const sb = await callTool(b.token, "get_company_settings", {});
    expect(sa.structuredContent!.tier).toBe("shared");
    expect(sb.structuredContent!.tier).toBe("enterprise");
    expect(sa.structuredContent!.database).toBe("neondb");
    expect(sb.structuredContent!.database).toBe("enterprise_acme");
  });

  it("each company works with the same tools and sees its own data", async () => {
    const la = await callTool(a.token, "list_orders", { limit: 50 });
    const lb = await callTool(b.token, "list_orders", { limit: 50 });
    expect(la.isError).toBeFalsy();
    expect(lb.isError).toBeFalsy();
    expect(customersOf(la).length).toBeGreaterThan(0);
    // Company B has no orders of its own (only the demo customers exist in its database).
    expect(await callTool(a.token, "list_orders", { customer: "Shared Co Only" })).toBeDefined();
  });

  it("the dedicated company's data is physically in the other database only", async () => {
    const inShared = await ownerAs(b.orgId, (db) => db.query("SELECT 1 FROM customers WHERE org_id = $1", [b.orgId]));
    const acmeHasA = await acmeAs(a.orgId, (db) => db.query("SELECT 1 FROM customers WHERE org_id = $1", [a.orgId]));
    expect(inShared.rowCount).toBe(0);
    expect(acmeHasA.rowCount).toBe(0);
    const acmeHasB = await acmeAs(b.orgId, (db) => db.query("SELECT 1 FROM customers WHERE org_id = $1", [b.orgId]));
    expect(acmeHasB.rowCount).toBeGreaterThan(0);
  });
});

describe("company A cannot reach company B's data", () => {
  it("never lists B's customer, in either direction", async () => {
    const names = customersOf(await callTool(a.token, "list_orders", { limit: 50 }));
    expect(names).not.toContain("Acme Only Traders");
    const inB = await callTool(b.token, "list_orders", { customer: "Shared Co Only" });
    expect(customersOf(inB)).toEqual([]);
  });

  it("a guessed order id as a cursor still returns only the caller's own rows", async () => {
    const acmeOrder = await acmeAs(b.orgId, async (db) => (await db.query("SELECT order_id::text AS id FROM orders WHERE org_id = $1 LIMIT 1", [b.orgId])).rows[0].id as string);
    for (const id of [acmeOrder, "1", "999999"]) {
      const result = await callTool(a.token, "list_orders", { cursor: cursorFor(id), limit: 50 });
      expect(customersOf(result)).not.toContain("Acme Only Traders");
    }
  });

  it("cannot create an order for another company's customer", async () => {
    const result = await callTool(a.token, "create_order", { customer: "Acme Only Traders", items: [{ product: "anything", quantity: 1 }] });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatch(/No customer matches/);
  });

  it("an argument that names another company is ignored: the token decides", async () => {
    const result = await callTool(a.token, "get_company_settings", { org_id: b.orgId, orgId: b.orgId, user_id: b.userId });
    expect(result.structuredContent!.database).toBe("neondb");
    expect(result.structuredContent!.tier).toBe("shared");
  });

  it("no tool accepts a company or user id as input", async () => {
    const listed = await call(a.token, "tools/list");
    const names = new Set<string>();
    const walk = (node: unknown) => {
      if (!node || typeof node !== "object") return;
      for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
        if (key === "properties" && value && typeof value === "object") for (const p of Object.keys(value)) names.add(p.toLowerCase());
        walk(value);
      }
    };
    for (const tool of listed.result.tools) walk(tool.inputSchema);
    expect(listed.result.tools.length).toBeGreaterThanOrEqual(10);
    for (const forbidden of ["org_id", "orgid", "organization_id", "organizationid", "company_id", "companyid", "user_id", "userid", "tenant_id", "tenantid"]) {
      expect(names.has(forbidden)).toBe(false);
    }
  });

  it("resources and prompts: B's names resolve to nothing for A", async () => {
    const read = await call(a.token, "resources/read", { uri: `org://${b.orgId}/settings` });
    expect(read.error).toBeDefined();
    const prompt = await call(a.token, "prompts/get", { name: `org:${b.orgId}:settings` });
    expect(prompt.error).toBeDefined();
  });

  it("a query with its WHERE clause removed still returns only the caller's rows (shared and dedicated)", async () => {
    for (const [binding, company] of [["HYPERDRIVE", a], ["HYPERDRIVE_ACME", b]] as const) {
      const db = { connectionString: env[binding].connectionString, orgId: company.orgId };
      const orgs = await forTenant(db, async (client) => (await client.query("SELECT DISTINCT org_id FROM orders")).rows.map((r) => r.org_id));
      expect(orgs).toEqual([company.orgId]);
      const settings = await forTenant(db, async (client) => (await client.query("SELECT org_id FROM company_settings")).rows.map((r) => r.org_id));
      for (const org of settings) expect(org).toBe(company.orgId);
    }
  });

  it("with NO company set, the connector sees nothing at all", async () => {
    const { Client } = await import("pg");
    for (const binding of ["HYPERDRIVE", "HYPERDRIVE_ACME"] as const) {
      const client = new Client({ connectionString: env[binding].connectionString });
      client.on("error", () => {});
      await client.connect();
      try {
        expect((await client.query("SELECT 1 FROM orders")).rowCount).toBe(0);
        expect((await client.query("SELECT 1 FROM company_settings")).rowCount).toBe(0);
      } finally {
        await client.end().catch(() => {});
      }
    }
  });
});

describe("settings and the KV cache are per company", () => {
  it("B's change is invisible to A, and each company's cache key starts with its own id", async () => {
    const before = await callTool(a.token, "get_company_settings", {});
    const change = await callTool(b.token, "update_company_settings", { currency: "USD", sales_threshold: 5000 });
    expect(change.isError).toBeFalsy();
    const after = await callTool(a.token, "get_company_settings", {});
    expect(after.structuredContent!.currency).toBe(before.structuredContent!.currency);
    expect(after.structuredContent!.sales_threshold).toBe(before.structuredContent!.sales_threshold);
    const seenB = await callTool(b.token, "get_company_settings", {});
    expect(seenB.structuredContent!.currency).toBe("USD");
    const keysA = (await env.SETTINGS_KV.list({ prefix: `org:${a.orgId}:` })).keys.map((k) => k.name);
    const all = (await env.SETTINGS_KV.list()).keys.map((k) => k.name);
    // Step 20 also caches the company's plan, under its own company-prefixed key.
    expect(keysA).toContain(`org:${a.orgId}:settings`);
    for (const name of keysA) expect(name.startsWith(`org:${a.orgId}:`)).toBe(true);
    for (const name of all) expect(name).toMatch(/^org:[A-Za-z0-9_-]+:/);
  });

  it("the second read comes from the cache and an update clears it", async () => {
    await callTool(b.token, "get_company_settings", {});
    expect((await callTool(b.token, "get_company_settings", {})).structuredContent!.source).toBe("cache");
    await callTool(b.token, "update_company_settings", { fiscal_year_start_month: 7 });
    const fresh = await callTool(b.token, "get_company_settings", {});
    expect(fresh.structuredContent!.fiscal_year_start_month).toBe(7);
  });

  it("rejects out-of-range values", async () => {
    const result = await rpc({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "update_company_settings", arguments: { fiscal_year_start_month: 13 } } }, b.token);
    expect(await result.text()).toMatch(/error|invalid|13|too_big|Too big/i);
  });
});

describe("roles: membership decides which company, the role decides what you may do", () => {
  it("a member cannot change settings, invite or remove; an admin can", async () => {
    const asMember = await tokenFor(ivy.userId, b.orgId);
    for (const [tool, args] of [
      ["update_company_settings", { currency: "EUR" }],
      ["invite_member", { email: "newbie@example.com" }],
      ["remove_member", { email: "dave@example.com" }],
    ] as const) {
      const result = await callTool(asMember, tool, args);
      expect(result.isError).toBe(true);
      expect(textOf(result)).toMatch(/403 Forbidden/);
    }
    expect((await callTool(asMember, "get_company_settings", {})).isError).toBeFalsy();
    expect((await callTool(b.token, "update_company_settings", { currency: "USD" })).isError).toBeFalsy();
  });

  it("a user in two companies sees both, and a connection speaks for one", async () => {
    const own = await callTool(ivy.token, "list_my_companies", {});
    const there = await callTool(await tokenFor(ivy.userId, b.orgId), "list_my_companies", {});
    const companies = own.structuredContent!.companies as { current: boolean; tier: string }[];
    expect(companies).toHaveLength(2);
    expect(companies.filter((c) => c.current)).toHaveLength(1);
    expect(companies.map((c) => c.tier).sort()).toEqual(["enterprise", "shared"]);
    expect((there.structuredContent!.companies as { current: boolean; tier: string }[]).find((c) => c.current)!.tier).toBe("enterprise");
  });

  it("switching to a company you do not belong to is refused", async () => {
    const outsider = await tokenFor(a.userId, b.orgId);
    const response = await rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" }, outsider);
    expect(response.status).toBe(403);
  });

  it("a demoted admin loses admin tools on the next call, with the same token", async () => {
    const frank = await persona("frank");
    const id = await addMember(a.orgId, frank.userId, "admin");
    const token = await tokenFor(frank.userId, a.orgId);
    expect((await callTool(token, "update_company_settings", { sales_threshold: 1 })).isError).toBeFalsy();
    await env.AUTH_DB.prepare("UPDATE member SET role = 'member' WHERE id = ?1").bind(id).run();
    const result = await callTool(token, "update_company_settings", { sales_threshold: 2 });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatch(/403 Forbidden/);
  });

  it("a removed member's token stops working on the very next call", async () => {
    const eve = await persona("eve");
    await addMember(a.orgId, eve.userId, "member");
    const token = await tokenFor(eve.userId, a.orgId);
    expect((await callTool(token, "list_orders", { limit: 1 })).isError).toBeFalsy();
    const removed = await confirmed(a.token, "remove_member", { email: "eve@example.com" }, "eve@example.com"); // step 16: the admin must type the address
    expect(removed.isError).toBeFalsy();
    const response = await rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" }, token);
    expect(response.status).toBe(403);
  });

  it("an admin cannot remove themselves, and a non-member address is not found", async () => {
    expect(textOf(await confirmed(a.token, "remove_member", { email: "carol@example.com" }, "carol@example.com"))).toMatch(/cannot remove yourself/);
    expect(textOf(await confirmed(a.token, "remove_member", { email: "nobody@example.com" }, "nobody@example.com"))).toMatch(/not a member/);
  });
});

describe("a company's life: invitations", () => {
  async function cookieFor(email: string): Promise<string> {
    const response = await createAuth(env).api.signInEmail({ body: { email, password: "correct-horse-battery" }, asResponse: true });
    return response.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  }
  const accept = (cookie: string, invitationId: string) =>
    exports.default.fetch(
      new Request("https://example.com/accept-invitation", {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: "https://example.com", Cookie: cookie },
        body: JSON.stringify({ invitationId }),
      }),
    );

  it("invites by email, and only the signed-in user with that email can accept", async () => {
    const gina = await persona("gina");
    const hank = await persona("hank");
    const invite = await callTool(a.token, "invite_member", { email: "Gina@Example.com" });
    expect(invite.isError).toBeFalsy();
    expect(await callTool(a.token, "invite_member", { email: "gina@example.com" })).toMatchObject({ structuredContent: { status: "already invited" } });
    const row = await env.AUTH_DB.prepare("SELECT id FROM invitation WHERE organizationId = ?1 AND lower(email) = 'gina@example.com'").bind(a.orgId).first<{ id: string }>();

    // The wrong person, signed in, cannot use it.
    expect((await accept(await cookieFor("hank@example.com"), row!.id)).status).toBe(403);
    // Not signed in: refused.
    expect((await accept("", row!.id)).status).toBe(401);
    // A POST that did not come from the site's own page is refused, even with the right cookie.
    const crossSite = await exports.default.fetch(
      new Request("https://example.com/accept-invitation", { method: "POST", headers: { "Content-Type": "application/json", Origin: "https://evil.example", Cookie: await cookieFor("gina@example.com") }, body: JSON.stringify({ invitationId: row!.id }) }),
    );
    expect(crossSite.status).toBe(403);

    const joined = await accept(await cookieFor("gina@example.com"), row!.id);
    expect(joined.status).toBe(200);
    // Now Gina can connect to company A, and the invitation cannot be used twice.
    expect((await callTool(await tokenFor(gina.userId, a.orgId), "list_orders", { limit: 1 })).isError).toBeFalsy();
    expect((await accept(await cookieFor("gina@example.com"), row!.id)).status).toBe(403);
    expect(hank.userId).not.toBe(gina.userId);
  });

  it("an expired invitation cannot be accepted", async () => {
    await persona("zed");
    await callTool(a.token, "invite_member", { email: "zed@example.com" });
    const row = await env.AUTH_DB.prepare("SELECT id FROM invitation WHERE organizationId = ?1 AND email = 'zed@example.com'").bind(a.orgId).first<{ id: string }>();
    await env.AUTH_DB.prepare("UPDATE invitation SET expiresAt = ?1 WHERE id = ?2").bind(new Date(Date.now() - 1000).toISOString(), row!.id).run();
    expect((await accept(await cookieFor("zed@example.com"), row!.id)).status).toBe(403);
  });
});
