import { beforeAll, describe, expect, it } from "vitest";
import { env } from "cloudflare:workers";
import { userStateFor } from "../src/rate-limit";
import { DRAFT_TTL_MS, WINDOW_MS, WRITES_PER_WINDOW } from "../src/user-state";
import { tenantObjectName } from "../src/tenant";
import { callTool, confirmed, ensureSchema, persona, seedCompany, textOf } from "./helpers";

// Per-user state with Durable Objects (step 11): the draft order, the rate limit and the alarm.

let sara: Awaited<ReturnType<typeof persona>>;
let omar: Awaited<ReturnType<typeof persona>>;

// A fresh object per test: the name carries a random part, so no test sees another's state.
const freshState = () => userStateFor(env, { orgId: `org_test_${crypto.randomUUID().replaceAll("-", "")}`, userId: "user_test" });

beforeAll(async () => {
  await ensureSchema();
  sara = await persona("draft-sara");
  omar = await persona("draft-omar");
  await seedCompany(sara.orgId);
  await seedCompany(omar.orgId);
}, 120_000);

describe("routing by verified identity", () => {
  it("names the object from the company and the user, never from input", () => {
    expect(tenantObjectName({ orgId: "org_a", userId: "u1" })).toBe("org:org_a:user:u1");
  });

  it("gives the same user id in two companies two different objects that never share state", async () => {
    const inA = userStateFor(env, { orgId: "org_aaa", userId: "user_same" });
    const inB = userStateFor(env, { orgId: "org_bbb", userId: "user_same" });
    expect(inA.name).not.toBe(inB.name);
    await inA.stub.addToDraft(inA.name, { customer: "Lahore Mart", line: { product: "Ghee 1kg", quantity: 2 } });
    expect(await inB.stub.viewDraft(inB.name)).toBeNull();
    expect((await inA.stub.viewDraft(inA.name))?.lines).toEqual([{ product: "Ghee 1kg", quantity: 2 }]);
  });

  it("refuses a caller that names a different owner than the object was claimed by", async () => {
    const mine = freshState();
    await mine.stub.addToDraft(mine.name, { line: { product: "Salt 800g", quantity: 1 } });
    await expect(mine.stub.viewDraft("org:other:user:someone")).rejects.toThrow(/belongs to another user/);
  });
});

describe("the draft order", () => {
  it("adds lines, merges the same product and keeps the customer", async () => {
    const s = freshState();
    await s.stub.addToDraft(s.name, { customer: "Lahore Mart" });
    await s.stub.addToDraft(s.name, { line: { product: "Ghee 1kg", quantity: 2 } });
    const after = await s.stub.addToDraft(s.name, { line: { product: "ghee 1kg", quantity: 3 } });
    expect(after.ok && after.draft.lines).toEqual([{ product: "Ghee 1kg", quantity: 5 }]);
    expect((await s.stub.viewDraft(s.name))?.customer).toBe("Lahore Mart");
  });

  it("refuses more than 20 lines", async () => {
    const s = freshState();
    for (let i = 0; i < 20; i++) expect((await s.stub.addToDraft(s.name, { line: { product: `Product ${i}`, quantity: 1 } })).ok).toBe(true);
    const over = await s.stub.addToDraft(s.name, { line: { product: "One too many", quantity: 1 } });
    expect(over.ok).toBe(false);
  });

  it("is built over several tool calls and saved to the database only by submit_draft, which then clears it", async () => {
    expect((await callTool(sara.token, "add_to_draft", { customer: "Lahore Mart" })).isError).toBeFalsy();
    expect((await callTool(sara.token, "add_to_draft", { product: "Ghee 1kg", quantity: 2 })).isError).toBeFalsy();
    const view = await callTool(sara.token, "view_draft", {});
    expect(textOf(view)).toContain("2 x Ghee 1kg");
    const submitted = await callTool(sara.token, "submit_draft", {});
    expect(submitted.isError).toBeFalsy();
    expect(textOf(submitted)).toContain("Recorded DRAFT-");
    expect(textOf(await callTool(sara.token, "view_draft", {}))).toContain("The draft is empty");
  });

  it("keeps the draft when submit fails, so the user can fix it", async () => {
    await confirmed(omar.token, "clear_draft", {}, "clear");
    await callTool(omar.token, "add_to_draft", { customer: "Nobody Traders" });
    await callTool(omar.token, "add_to_draft", { product: "Ghee 1kg", quantity: 1 });
    const failed = await callTool(omar.token, "submit_draft", {});
    expect(failed.isError).toBe(true);
    expect(textOf(failed)).toContain("Nothing was saved");
    expect(textOf(await callTool(omar.token, "view_draft", {}))).toContain("Nobody Traders");
  });

  it("never shows one user's draft to another user", async () => {
    await confirmed(sara.token, "clear_draft", {}, "clear");
    await callTool(sara.token, "add_to_draft", { customer: "SARA-ONLY-CUSTOMER" });
    expect(textOf(await callTool(omar.token, "view_draft", {}))).not.toContain("SARA-ONLY-CUSTOMER");
  });
});

describe("the rate limit", () => {
  it("lets exactly 20 truly simultaneous write calls through and refuses the rest", async () => {
    const s = freshState();
    const decisions = await Promise.all(Array.from({ length: 30 }, () => s.stub.hit(s.name)));
    expect(decisions.filter((d) => d.allowed)).toHaveLength(WRITES_PER_WINDOW);
    expect(decisions.filter((d) => !d.allowed)).toHaveLength(10);
  });

  it("says when to try again, and allows calls again once the minute has passed", async () => {
    const s = freshState();
    // Real time on purpose: the alarm cleans up with the real clock, so a made-up 1970 time would be wiped as "old".
    const t0 = Date.now();
    for (let i = 0; i < WRITES_PER_WINDOW; i++) expect((await s.stub.hit(s.name, t0 + i)).allowed).toBe(true);
    const refused = await s.stub.hit(s.name, t0 + 1000);
    expect(refused.allowed).toBe(false);
    if (!refused.allowed) expect(refused.retryAfterSeconds).toBeGreaterThan(0);
    expect((await s.stub.hit(s.name, t0 + WINDOW_MS + 5)).allowed).toBe(true);
  });

  it("is per user: one user hitting the limit does not slow another", async () => {
    const a = freshState();
    const b = freshState();
    for (let i = 0; i < WRITES_PER_WINDOW + 5; i++) await a.stub.hit(a.name);
    expect((await b.stub.hit(b.name)).allowed).toBe(true);
  });

  it("makes the 21st write tool call return a recoverable error that says when to try again", async () => {
    const heavy = await persona("draft-heavy");
    let last = await callTool(heavy.token, "add_to_draft", { customer: "Lahore Mart" });
    for (let i = 1; i < WRITES_PER_WINDOW; i++) last = await callTool(heavy.token, "add_to_draft", { customer: "Lahore Mart" });
    expect(last.isError).toBeFalsy();
    const refused = await callTool(heavy.token, "add_to_draft", { customer: "Lahore Mart" });
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toMatch(/Rate limit.*Wait about \d+ second/s);
    // Reads are not limited.
    expect((await callTool(heavy.token, "view_draft", {})).isError).toBeFalsy();
    // 22 calls, each opening a database connection over the network (about 2.5 s each from a slow link), so allow more than the default 60 s.
  }, 180_000);
});

describe("the alarm", () => {
  it("deletes a draft untouched for 24 hours and keeps a fresh one", async () => {
    const s = freshState();
    await s.stub.addToDraft(s.name, { customer: "Lahore Mart", line: { product: "Ghee 1kg", quantity: 1 } });
    await s.stub.cleanup(Date.now() + 60_000);
    expect(await s.stub.viewDraft(s.name)).not.toBeNull();
    await s.stub.cleanup(Date.now() + DRAFT_TTL_MS + 60_000);
    expect(await s.stub.viewDraft(s.name)).toBeNull();
  });
});
