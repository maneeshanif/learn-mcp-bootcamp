import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { createAuth } from "../src/auth";
import { fetchClientMetadataResource } from "../src/cimd-fetch";
import { ORG_CLAIM } from "../src/identity";
import { MCP_URL, call, callTool, ensureSchema, persona, rpc, textOf } from "./helpers";

beforeAll(ensureSchema);

describe("protecting /mcp", () => {
  it("answers 401 with discovery info when there is no token", async () => {
    const response = await rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(response.status).toBe(401);
    const challenge = response.headers.get("www-authenticate") ?? "";
    expect(challenge.toLowerCase()).toContain("bearer");
    expect(challenge).toContain("resource_metadata=");
    expect(challenge).toContain("/.well-known/oauth-protected-resource");
  });

  it("answers 401 for a token that is garbage", async () => {
    expect((await rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" }, "not.a.jwt")).status).toBe(401);
  });

  it("serves the protected-resource metadata clients look for", async () => {
    const response = await exports.default.fetch(new Request("https://example.com/.well-known/oauth-protected-resource"));
    expect(response.status).toBe(200);
    const meta = (await response.json()) as { resource: string; authorization_servers: string[] };
    expect(meta.resource).toBe(MCP_URL);
    expect(meta.authorization_servers[0]).toContain("example.com");
  });

  it("serves the authorization-server metadata with CIMD support and no open registration", async () => {
    const response = await exports.default.fetch(
      new Request("https://example.com/.well-known/oauth-authorization-server/api/auth"),
    );
    expect(response.status).toBe(200);
    const meta = (await response.json()) as Record<string, unknown>;
    expect(meta.client_id_metadata_document_supported).toBe(true);
    expect(meta.registration_endpoint).toBeUndefined();
    expect(meta.code_challenge_methods_supported).toEqual(["S256"]);
  });

  it("refuses a token minted for a different audience", async () => {
    const auth = createAuth(env);
    const alice = await persona("alice");
    const { token } = await auth.api.signJWT({
      body: {
        payload: { sub: alice.userId, scope: "openid", [ORG_CLAIM]: alice.orgId },
        overrideOptions: { jwt: { issuer: `${env.BETTER_AUTH_URL}/api/auth`, audience: "https://evil.example/mcp" } },
      },
    });
    expect((await rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" }, token)).status).toBe(401);
  });

  it("refuses a token with no company in it", async () => {
    const auth = createAuth(env);
    const alice = await persona("alice");
    const { token } = await auth.api.signJWT({
      body: {
        payload: { sub: alice.userId, azp: "test-client", scope: "openid" },
        overrideOptions: { jwt: { issuer: `${env.BETTER_AUTH_URL}/api/auth`, audience: MCP_URL } },
      },
    });
    const response = await rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" }, token);
    expect(response.status).toBe(403);
  });
});

describe("first sign-in creates a personal company", () => {
  it("makes the new user the admin of exactly one company", async () => {
    const bob = await persona("bob");
    const { results } = await env.AUTH_DB.prepare("SELECT organizationId, role FROM member WHERE userId = ?1")
      .bind(bob.userId)
      .all<{ organizationId: string; role: string }>();
    expect(results).toHaveLength(1);
    expect(results[0]!.role).toBe("admin");
    expect(results[0]!.organizationId).toBe(bob.orgId);
  });
});

describe("each user sees only their own notes", () => {
  it("one user cannot read, list, attach or delete another user's note", async () => {
    const alice = await persona("alice");
    const bob = await persona("bob");
    const note = (await callTool(alice.token, "create_note", { account: "Secret Foods", body: "Alice only.", kind: "call" }))
      .structuredContent as { id: string };

    // Bob asks for Alice's note by its real ID: it does not exist in his keyspace.
    const read = await callTool(bob.token, "get_note", { id: note.id });
    expect(read.isError).toBe(true);
    expect(textOf(read)).toContain("was not found");

    // It is not in his list or his resource list either.
    const list = await callTool(bob.token, "list_notes", { account: "Secret Foods" });
    expect(list.structuredContent!.notes).toHaveLength(0);
    const resources = await call(bob.token, "resources/list");
    expect(resources.result.resources.map((r: { uri: string }) => r.uri)).not.toContain(`note://${note.id}`);
    const attached = await call(bob.token, "resources/read", { uri: `note://${note.id}` });
    expect(attached.error).toBeTruthy(); // an error, never the note text
    expect(JSON.stringify(attached)).not.toContain("Alice only.");

    // He cannot delete it, and Alice still has it.
    expect((await callTool(bob.token, "delete_note", { id: note.id })).isError).toBe(true);
    expect((await callTool(alice.token, "get_note", { id: note.id })).isError).toBeFalsy();
  });

  it("two members of the same company still cannot see each other's notes", async () => {
    const alice = await persona("alice");
    const carol = await persona("carol");
    // Put Carol in Alice's company as a plain member, then mint her a token for it.
    await env.AUTH_DB.prepare("INSERT OR IGNORE INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, 'member', ?4)")
      .bind("m-carol-alice", alice.orgId, carol.userId, new Date().toISOString())
      .run();
    const carolInAlices = await persona("carol", { orgId: alice.orgId });
    const note = (await callTool(alice.token, "create_note", { account: "Shared Co", body: "Private to Alice.", kind: "other" }))
      .structuredContent as { id: string };
    expect((await callTool(carolInAlices.token, "get_note", { id: note.id })).isError).toBe(true);
    expect((await callTool(carolInAlices.token, "list_notes", {})).structuredContent!.notes.some((n: { id: string }) => n.id === note.id)).toBe(false);
  });

  it("refuses a token for a company the user does not belong to", async () => {
    const alice = await persona("alice");
    const bob = await persona("bob");
    const wrong = await persona("bob", { orgId: alice.orgId }); // Bob's real ID, Alice's company
    expect(bob.orgId).not.toBe(alice.orgId);
    const response = await rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" }, wrong.token);
    expect(response.status).toBe(403);
  });
});

describe("the admin-only tool", () => {
  it("lets an admin list the company's members", async () => {
    const alice = await persona("alice");
    const result = await callTool(alice.token, "list_company_members", {});
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent!.members.map((m: { email: string }) => m.email)).toContain("alice@example.com");
  });

  it("gives a member a 403-style error, and takes effect the moment the role changes", async () => {
    const alice = await persona("alice");
    const dave = await persona("dave");
    await env.AUTH_DB.prepare("INSERT OR IGNORE INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, 'member', ?4)")
      .bind("m-dave-alice", alice.orgId, dave.userId, new Date().toISOString())
      .run();
    const dave2 = await persona("dave", { orgId: alice.orgId });

    const denied = await callTool(dave2.token, "list_company_members", {});
    expect(denied.isError).toBe(true);
    expect(textOf(denied)).toContain("403");

    // Promote: the SAME token works on the next call, because the role is read from the database each time.
    await env.AUTH_DB.prepare("UPDATE member SET role = 'admin' WHERE id = 'm-dave-alice'").run();
    expect((await callTool(dave2.token, "list_company_members", {})).isError).toBeFalsy();

    // Demote and remove: refused again, then locked out entirely.
    await env.AUTH_DB.prepare("UPDATE member SET role = 'member' WHERE id = 'm-dave-alice'").run();
    expect((await callTool(dave2.token, "list_company_members", {})).isError).toBe(true);
    await env.AUTH_DB.prepare("DELETE FROM member WHERE id = 'm-dave-alice'").run();
    expect((await rpc({ jsonrpc: "2.0", id: 9, method: "tools/list" }, dave2.token)).status).toBe(403);
  });
});

describe("the sign-in pages", () => {
  it("serve the sign-in page with a strict content security policy", async () => {
    const response = await exports.default.fetch(new Request("https://example.com/sign-in?sig=x"));
    expect(response.status).toBe(200);
    const csp = response.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("default-src 'none'");
    expect(csp).toMatch(/script-src 'nonce-/);
    expect(await response.text()).toContain("Sign in to Stockroom");
  });

  it("refuses a consent page whose signed query was tampered with", async () => {
    const response = await exports.default.fetch(
      new Request("https://example.com/consent?client_id=https%3A%2F%2Fevil.example%2Fc.json&scope=openid&sig=bad"),
    );
    expect(response.status).toBe(400);
  });
});

describe("the Client ID Metadata Document fetcher", () => {
  const ok = (init: ResponseInit = {}) => async () => new Response("{}", { status: 200, ...init });
  const url = "https://client.example/client.json";

  it("refuses every redirect status", async () => {
    for (const status of [301, 302, 303, 307, 308]) {
      const redirecting = async () => new Response(null, { status, headers: { Location: "http://169.254.169.254/" } });
      await expect(fetchClientMetadataResource(url, undefined, redirecting as typeof fetch), String(status)).rejects.toThrow(/redirect/i);
    }
  });

  it("lets 304 Not Modified through, because the plugin revalidates with If-None-Match", async () => {
    const notModified = async () => new Response(null, { status: 304 });
    const response = await fetchClientMetadataResource(url, { headers: { "If-None-Match": '"abc"' } }, notModified as typeof fetch);
    expect(response.status).toBe(304);
  });

  it("returns a normal 200 document, and never follows redirects itself", async () => {
    let seen: RequestInit | undefined;
    const spy = async (_u: unknown, init?: RequestInit) => {
      seen = init;
      return new Response("{}", { status: 200 });
    };
    expect((await fetchClientMetadataResource(url, undefined, spy as typeof fetch)).status).toBe(200);
    expect(seen?.redirect).toBe("manual");
    void ok;
  });

  it("refuses http, IP addresses, local hosts, credentials and non-GET methods", async () => {
    const never = (async () => new Response("{}")) as typeof fetch;
    for (const bad of [
      "http://client.example/c.json",
      "https://169.254.169.254/c.json",
      "https://[::1]/c.json",
      "https://localhost/c.json",
      "https://user:pw@client.example/c.json",
    ]) {
      await expect(fetchClientMetadataResource(bad, undefined, never), bad).rejects.toThrow();
    }
    await expect(fetchClientMetadataResource(url, { method: "POST" }, never)).rejects.toThrow(/GET and HEAD/);
  });
});
