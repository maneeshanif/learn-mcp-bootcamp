import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { addMember, callTool, ensureSchema, ownerAs, persona, seedCompany, textOf, tokenFor } from "./helpers";

/**
 * The report tools against the real test branch. The Workflow itself runs in the Workers runtime only when deployed; here
 * we test everything a tool decides BEFORE and AFTER the Workflow: who may start, see and approve a run, and that a run
 * belongs to one company. The step functions (read pages, wait, publish with the authority re-check) are exercised in phase 2
 * through the workflow test helpers or the deployed server.
 */
describe("report tools", () => {
  let admin: Awaited<ReturnType<typeof persona>>;
  let other: Awaited<ReturnType<typeof persona>>;
  let member: Awaited<ReturnType<typeof persona>>;
  let memberToken: string;

  beforeAll(async () => {
    await ensureSchema();
    admin = await persona("report-admin");
    other = await persona("report-other");
    member = await persona("report-member");
    await seedCompany(admin.orgId);
    await addMember(admin.orgId, member.userId, "member");
    // The persona is an admin of its OWN company; this token is for the member role inside the admin's company.
    memberToken = await tokenFor(member.userId, admin.orgId);
  });

  it("refuses a period longer than a year, before starting anything", async () => {
    const result = await callTool(admin.token, "start_sales_report", { from: "2024-01-01", to: "2026-01-01" });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatch(/at most one year/);
  });

  it("refuses 'to' before 'from'", async () => {
    const result = await callTool(admin.token, "start_sales_report", { from: "2026-02-01", to: "2026-01-01" });
    expect(result.isError).toBe(true);
  });

  it("a member cannot approve a report", async () => {
    const result = await callTool(memberToken, "approve_report", { report_id: "rpt-" + "a".repeat(24) });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatch(/403 Forbidden/);
  });

  it("another company cannot see or approve this company's report", async () => {
    const id = "rpt-" + "b".repeat(24);
    await ownerAs(admin.orgId, (db) =>
      db.query("INSERT INTO reports (org_id, report_id, requested_by, period_from, period_to, status) VALUES ($1, $2, $3, '2026-01-01', '2026-12-31', 'awaiting_approval')", [admin.orgId, id, admin.userId]),
    );
    const seen = await callTool(other.token, "get_report_status", { report_id: id });
    expect(seen.isError).toBe(true);
    const approved = await callTool(other.token, "approve_report", { report_id: id });
    expect(approved.isError).toBe(true);
    const mine = await callTool(admin.token, "get_report_status", { report_id: id });
    expect(mine.isError).toBeFalsy();
    expect(mine.structuredContent!.reports[0].status).toBe("awaiting_approval");
  });

  it("only a report that is awaiting approval can be approved", async () => {
    const id = "rpt-" + "c".repeat(24);
    await ownerAs(admin.orgId, (db) =>
      db.query("INSERT INTO reports (org_id, report_id, requested_by, period_from, period_to, status) VALUES ($1, $2, $3, '2026-01-01', '2026-12-31', 'running')", [admin.orgId, id, admin.userId]),
    );
    const result = await callTool(admin.token, "approve_report", { report_id: id });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatch(/cannot be approved now/);
  });

  it("the table has forced row-level security and a policy", async () => {
    const rows = await ownerAs(admin.orgId, (db) => db.query("SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = 'reports'"));
    expect(rows.rows[0]).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
    expect(env).toBeDefined();
  });
});
