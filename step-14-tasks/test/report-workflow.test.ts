import { env, introspectWorkflowInstance } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { APPROVAL_EVENT, INSERT_REPORT_SQL, type ApprovalPayload, type ReportParams } from "../src/reports";
import { addMember, ensureSchema, ownerAs, persona, seedCompany } from "./helpers";

/**
 * The Workflow itself, run in the Workers runtime against the real test branch. Only the WAIT for the approval event is
 * mocked (the event arrives at once); every other step, including the database reads and the authority re-check, runs for real.
 */
// Workflow instance ids are global and outlive a test file, so each run gets a fresh random id (a fixed id could meet an instance another file left behind).
const uniqueId = () => "rpt-" + [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, "0")).join("");
let starter: Awaited<ReturnType<typeof persona>>;
let approver: Awaited<ReturnType<typeof persona>>;

beforeAll(async () => {
  await ensureSchema();
  starter = await persona("wf-starter");
  approver = await persona("wf-approver");
  await seedCompany(starter.orgId);
  await addMember(starter.orgId, approver.userId, "admin");
}, 120_000);

async function run(reportId: string, approverId: string) {
  await ownerAs(starter.orgId, (db) => db.query(INSERT_REPORT_SQL, [starter.orgId, reportId, starter.userId, "2026-01-01", "2026-12-31", true]));
  const instance = await introspectWorkflowInstance(env.SALES_REPORT, reportId);
  try {
    await instance.modify(async (m) => {
      await m.mockEvent({ type: APPROVAL_EVENT, payload: { approverId } satisfies ApprovalPayload });
    });
    const params: ReportParams = {
      envelope: { orgId: starter.orgId, userId: starter.userId, requestId: "req-" + reportId },
      reportId,
      from: "2026-01-01",
      to: "2026-12-31",
      approval: true,
    };
    await env.SALES_REPORT.create({ id: reportId, params });
    await instance.waitForStatus("complete");
  } finally {
    await instance.dispose();
  }
  return ownerAs(starter.orgId, async (db) => (await db.query("SELECT status, refused_reason FROM reports WHERE report_id = $1", [reportId])).rows[0] as { status: string; refused_reason: string | null });
}

describe("the sales report Workflow", () => {
  it("publishes when the approver is still an admin", async () => {
    const row = await run(uniqueId(), approver.userId);
    expect(row.status).toBe("published");
  }, 180_000);

  it("does NOT publish when the approver was demoted between the approval and the publish step", async () => {
    await env.AUTH_DB.prepare("UPDATE member SET role = 'member' WHERE userId = ?1 AND organizationId = ?2").bind(approver.userId, starter.orgId).run();
    const row = await run(uniqueId(), approver.userId);
    expect(row.status).toBe("refused");
    expect(row.refused_reason).toMatch(/no longer a company admin/);
  }, 180_000);

  it("does NOT publish when the approver was removed from the company", async () => {
    await env.AUTH_DB.prepare("DELETE FROM member WHERE userId = ?1 AND organizationId = ?2").bind(approver.userId, starter.orgId).run();
    const row = await run(uniqueId(), approver.userId);
    expect(row.status).toBe("refused");
    expect(row.refused_reason).toMatch(/no longer a member/);
  }, 180_000);
});
