import { beforeAll, describe, expect, it } from "vitest";
import { isFinished, taskStatusFor, taskView } from "../src/tasks";
import { addMember, callTool, confirmed, ensureSchema, ownerAs, persona, seedCompany, textOf } from "./helpers";

describe("task status mapping (pure)", () => {
  it("maps every database status to a task status", () => {
    expect(taskStatusFor("running")).toBe("working");
    expect(taskStatusFor("input_required")).toBe("input_required");
    expect(taskStatusFor("completed")).toBe("completed");
    expect(taskStatusFor("failed")).toBe("failed");
    for (const s of ["refused", "expired", "cancelled"]) expect(taskStatusFor(s)).toBe("cancelled");
  });
  it("knows which statuses are final", () => {
    expect(isFinished("completed")).toBe(true);
    expect(isFinished("working")).toBe(false);
    expect(isFinished("input_required")).toBe(false);
  });
  it("shows progress and the question only when they apply", () => {
    const v = taskView({ report_id: "rpt-x", status: "input_required", progress: "Waiting", pages_done: 0, pages_total: 8, input_prompt: "Continue?" });
    expect(v.question).toBe("Continue?");
    expect(v.progress).toEqual({ done: 0, total: 8 });
    expect(taskView({ report_id: "rpt-x", status: "running", progress: "Reading", input_prompt: "stale" }).question).toBeUndefined();
  });
});

describe("task tools", () => {
  let admin: Awaited<ReturnType<typeof persona>>;
  let other: Awaited<ReturnType<typeof persona>>;
  let teammate: Awaited<ReturnType<typeof persona>>;
  const insert = (orgId: string, userId: string, id: string, status: string) =>
    ownerAs(orgId, (db) =>
      db.query("INSERT INTO reports (org_id, report_id, requested_by, period_from, period_to, status, with_approval, pages_total, input_prompt) VALUES ($1, $2, $3, '2024-01-01', '2026-12-31', $4, false, 8, 'Continue?')", [orgId, id, userId, status]),
    );

  beforeAll(async () => {
    await ensureSchema();
    admin = await persona("task-admin");
    other = await persona("task-other");
    teammate = await persona("task-teammate");
    await seedCompany(admin.orgId);
    await addMember(admin.orgId, teammate.userId, "member");
  });

  it("refuses a period longer than the task limit", async () => {
    const r = await callTool(admin.token, "generate_sales_report", { from: "2015-01-01", to: "2026-01-01" });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(/at most 1096 days/);
  });

  it("a task id from another company is refused by every task tool", async () => {
    const id = "rpt-" + "d".repeat(24);
    await insert(admin.orgId, admin.userId, id, "running");
    for (const [tool, args] of [
      ["get_task", { task_id: id }],
      ["get_task_result", { task_id: id }],
      ["update_task", { task_id: id, accept: true }],
      ["cancel_task", { task_id: id }],
    ] as const) {
      const r = await callTool(other.token, tool, args);
      expect(r.isError, tool).toBe(true);
      expect(textOf(r), tool).toMatch(/No task/);
    }
  });

  it("a colleague in the same company cannot read or answer someone else's task", async () => {
    const id = "rpt-" + "e".repeat(24);
    await insert(admin.orgId, admin.userId, id, "input_required");
    expect((await callTool(teammate.token, "get_task", { task_id: id })).isError).toBe(true);
    expect((await callTool(teammate.token, "update_task", { task_id: id, accept: true })).isError).toBe(true);
  });

  it("cancelling marks the task cancelled (the Workflow run is terminated) and a finished task cannot be cancelled", async () => {
    const id = "rpt-" + "f".repeat(24);
    await insert(admin.orgId, admin.userId, id, "input_required");
    const cancelled = await confirmed(admin.token, "cancel_task", { task_id: id }, "cancel");
    expect(cancelled.isError).toBeFalsy();
    expect(cancelled.structuredContent!.task.status).toBe("cancelled");
    const again = await confirmed(admin.token, "cancel_task", { task_id: id }, "cancel");
    expect(again.isError).toBe(true);
    expect(textOf(again)).toMatch(/already cancelled/);
  });

  it("an answer is refused when the task is not asking anything", async () => {
    const id = "rpt-" + "9".repeat(24);
    await insert(admin.orgId, admin.userId, id, "running");
    const r = await callTool(admin.token, "update_task", { task_id: id, accept: true });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(/not asking anything/);
  });

  it("get_task_result returns the report only when completed", async () => {
    const id = "rpt-" + "8".repeat(24);
    await insert(admin.orgId, admin.userId, id, "running");
    expect((await callTool(admin.token, "get_task_result", { task_id: id })).isError).toBe(true);
    await ownerAs(admin.orgId, (db) =>
      db.query("UPDATE reports SET status = 'completed', summary = $3::jsonb WHERE org_id = $1 AND report_id = $2", [admin.orgId, id, JSON.stringify({ period: { from: "2024-01-01", to: "2026-12-31" }, total: { orders: 3, units: 9, revenue: 90 }, by_month: [], top_products: [], top_customers: [] })]),
    );
    const done = await callTool(admin.token, "get_task_result", { task_id: id });
    expect(done.isError).toBeFalsy();
    expect(done.structuredContent!.result.total.orders).toBe(3);
  });
});
