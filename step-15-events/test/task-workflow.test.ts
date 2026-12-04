import { env, introspectWorkflowInstance } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { CONFIRM_EVENT, INSERT_REPORT_SQL, type ConfirmPayload, type ReportParams } from "../src/reports";
import { addMember, ensureSchema, ownerAs, persona, seedCompany } from "./helpers";

/**
 * The task Workflow itself, run in the Workers runtime against the real test branch. Only two things are mocked: the first
 * authority check (so the person can be removed AFTER the run started) and the arrival of the confirmation answer. Everything
 * else, including the re-check of membership when the answer arrives, runs for real.
 */
// Workflow instance ids are global and outlive a test file, so each run gets a fresh random id (a fixed id could meet an instance another file left behind).
const uniqueId = () => "rpt-" + [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, "0")).join("");
let admin: Awaited<ReturnType<typeof persona>>;
let colleague: Awaited<ReturnType<typeof persona>>;

beforeAll(async () => {
  await ensureSchema();
  admin = await persona("task-admin");
  colleague = await persona("task-colleague");
  await seedCompany(admin.orgId);
}, 120_000);

async function runLongReport(reportId: string, starterId: string, answer: ConfirmPayload) {
  // 18 months: more than a year, so the task asks first (input_required) and waits for the answer.
  const from = "2025-01-01";
  const to = "2026-06-30";
  await ownerAs(admin.orgId, (db) => db.query(INSERT_REPORT_SQL, [admin.orgId, reportId, starterId, from, to, false]));
  const instance = await introspectWorkflowInstance(env.SALES_REPORT, reportId);
  try {
    await instance.modify(async (m) => {
      await m.mockStepResult({ name: "check-authority" }, { ok: true, dbBinding: "HYPERDRIVE" });
      await m.mockEvent({ type: CONFIRM_EVENT, payload: answer });
    });
    const params: ReportParams = { envelope: { orgId: admin.orgId, userId: starterId, requestId: "req-" + reportId }, reportId, from, to, approval: false };
    await env.SALES_REPORT.create({ id: reportId, params });
    await instance.waitForStatus("complete");
  } finally {
    await instance.dispose();
  }
  return ownerAs(admin.orgId, async (db) => (await db.query("SELECT status, refused_reason FROM reports WHERE report_id = $1", [reportId])).rows[0] as { status: string; refused_reason: string | null });
}

describe("the task Workflow", () => {
  it("continues and completes when the person who started the task confirms", async () => {
    await addMember(admin.orgId, colleague.userId, "member");
    const row = await runLongReport(uniqueId(), colleague.userId, { userId: colleague.userId, accept: true });
    expect(row.status).toBe("completed");
  }, 180_000);

  it("cancels the task when the person who started it was removed while it waited in input_required", async () => {
    await env.AUTH_DB.prepare("DELETE FROM member WHERE userId = ?1 AND organizationId = ?2").bind(colleague.userId, admin.orgId).run();
    const row = await runLongReport(uniqueId(), colleague.userId, { userId: colleague.userId, accept: true });
    expect(row.status).toBe("cancelled");
    expect(row.refused_reason).toMatch(/no longer a member/);
  }, 180_000);

  it("cancels the task when the answer comes from someone else", async () => {
    await addMember(admin.orgId, colleague.userId, "member");
    const row = await runLongReport(uniqueId(), colleague.userId, { userId: admin.userId, accept: true });
    expect(row.status).toBe("cancelled");
    expect(row.refused_reason).toMatch(/did not come from the person who started/);
  }, 180_000);

  it("cancels the task when the person declines", async () => {
    const row = await runLongReport(uniqueId(), colleague.userId, { userId: colleague.userId, accept: false });
    expect(row.status).toBe("cancelled");
    expect(row.refused_reason).toMatch(/chose not to continue/);
  }, 180_000);
});
