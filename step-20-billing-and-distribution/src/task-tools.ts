import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant, type TenantDatabase } from "./db";
import { span } from "./log";
import type { Limiter } from "./rate-limit";
import { END_REPORT_SQL, GET_REPORT_SQL, INSERT_REPORT_SQL, CONFIRM_EVENT, TASK_MAX_DAYS, type ConfirmPayload, type ReportParams } from "./reports";
import type { Report } from "./report-math";
import { isFinished, taskView, taskStatusFor, type TaskPayload, type TaskRow } from "./tasks";
import { envelopeFor, type Tenant } from "./tenant";
import { WIDGETS } from "./widgets";
import { confirmationFields, requireConfirmation, type ConfirmationCodec } from "./confirm";
import { heavyAction, type Billing } from "./billing";
import { reportUnits } from "./plans";

type ToolErrorResult = { isError: true; content: { type: "text"; text: string }[] };
type Helpers = {
  toolError: (text: string) => ToolErrorResult;
  safely: <T>(action: string, work: () => Promise<T>) => Promise<T | ToolErrorResult>;
};

const TaskId = z.string().regex(/^rpt-[a-f0-9]{24}$/, "The taskId returned by generate_sales_report.");
const TaskShape = z.object({
  taskId: z.string(),
  status: z.enum(["working", "input_required", "completed", "failed", "cancelled"]),
  statusMessage: z.string(),
  pollIntervalMs: z.number(),
  period: z.string().optional(),
  progress: z.object({ done: z.number(), total: z.number() }).optional(),
  question: z.string().optional(),
  updatedAt: z.string().optional(),
});
const TaskOut = z.object({ task: TaskShape, result: z.unknown().optional() });

/**
 * The task tools (step 14): the sales-report Workflow as a task. Starting returns a task handle at once; get_task reads the
 * run's status; update_task answers a question the task asked; cancel_task terminates the run; get_task_result returns the
 * saved report. Every lookup reads the report row FIRST, in the caller's company under row-level security.
 */
export function registerTaskTools(
  server: McpServer,
  deps: { database: TenantDatabase; identity: Tenant; workflow: Workflow<ReportParams>; limiter: Limiter; codec: ConfirmationCodec; billing: Billing },
  { toolError, safely }: Helpers,
): void {
  const { database, identity, workflow, limiter, codec, billing } = deps;
  const ui = { _meta: { ui: { resourceUri: WIDGETS.taskStatus.uri } } };

  /** The caller's own task, or null. Another company's id does not exist for us; another person's is hidden too. */
  const mine = async (taskId: string): Promise<TaskRow & { requested_by: string } | null> => {
    const row = (await forTenant(database, (db) => db.query<TaskRow & { requested_by: string }>(GET_REPORT_SQL, [identity.orgId, taskId]))).rows[0];
    return row && row.requested_by === identity.userId ? row : null;
  };
  const notFound = (taskId: string) => toolError(`No task ${taskId} was found for you. Check the taskId returned by generate_sales_report.`);
  const reply = (text: string, payload: TaskPayload) => ({ content: [{ type: "text" as const, text }], structuredContent: payload });

  server.registerTool(
    "generate_sales_report",
    {
      title: "Generate a sales report (task)",
      description:
        "Start a sales report for a period as a TASK: it returns a task handle straight away and the report is built in the background. " +
        `The period can be up to ${TASK_MAX_DAYS} days; one over a year first asks the user to confirm (status input_required, answer it with update_task). ` +
        "Then call get_task with the taskId until the status is completed, and get_task_result for the report. Cancel with cancel_task. " +
        "Use get_sales_summary for a quick answer. Counts toward the write limit.",
      inputSchema: z.object({ from: z.iso.date().describe("First day, YYYY-MM-DD."), to: z.iso.date().describe("Last day, YYYY-MM-DD."), ...confirmationFields }),
      // A heavy report first asks for confirmation (step 20), so the task is optional and the confirmation fields are allowed.
      outputSchema: z.object({ task: TaskShape.optional(), result: z.unknown().optional(), confirmation_required: z.boolean().optional(), confirm_word_hint: z.string().optional(), confirmation_token: z.string().optional() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      ...ui,
    },
    // Step 20: needs the Pro or Business plan, and a long report is confirmed with the person first (it shows how much of the month it uses).
    heavyAction({ billing, codec, identity, toolError }, { tool: "generate_sales_report", units: (a: { from: string; to: string }) => reportUnits(a.from, a.to), describe: (a: { from: string; to: string }) => `This will start a sales report task for ${a.from} to ${a.to}.`, precheck: (a: { from: string; to: string }) => (Date.parse(a.to) < Date.parse(a.from) ? toolError("'to' must not be before 'from'. Nothing was started.") : (Date.parse(a.to) - Date.parse(a.from)) / 86_400_000 > TASK_MAX_DAYS ? toolError(`A report covers at most ${TASK_MAX_DAYS} days. Choose a shorter period; nothing was started.`) : null) }, async ({ from, to }: { from: string; to: string }) => {
      const days = (Date.parse(to) - Date.parse(from)) / 86_400_000;
      if (!(days >= 0)) return toolError("'to' must not be before 'from'. Nothing was started.");
      if (days > TASK_MAX_DAYS) return toolError(`A report covers at most ${TASK_MAX_DAYS} days. Choose a shorter period; nothing was started.`);
      const limited = await limiter("generate_sales_report");
      if (limited) return limited;
      const taskId = `rpt-${crypto.randomUUID().replaceAll("-", "").slice(0, 24)}`;
      return safely("start the task", async () => {
        await forTenant(database, (db) => db.query(INSERT_REPORT_SQL, [identity.orgId, taskId, identity.userId, from, to, false]));
        try {
          await span("workflow.create", { orgId: identity.orgId, requestId: identity.requestId }, () => workflow.create({ id: taskId, params: { envelope: envelopeFor(identity), reportId: taskId, from, to, approval: false } }));
        } catch (error) {
          console.error("could not start the workflow", error);
          await forTenant(database, (db) => db.query(END_REPORT_SQL, [identity.orgId, taskId, "failed", "The task could not be started. Nothing was read. Try again."]));
          return toolError("The task could not be started. Try again in a moment.");
        }
        const row = (await mine(taskId))!;
        return reply(`Task ${taskId} started for ${from} to ${to}. Call get_task with this taskId to follow it.`, { task: taskView(row) });
      });
    }),
  );

  server.registerTool(
    "get_task",
    {
      title: "Check a task",
      description:
        "Read a task's status: working, input_required (it is asking the user a question: show it and answer with update_task), completed (call get_task_result), " +
        "failed or cancelled (the statusMessage says why). If it is working, wait about pollIntervalMs and call again. Read-only.",
      inputSchema: z.object({ task_id: TaskId }),
      outputSchema: TaskOut,
      annotations: { readOnlyHint: true, openWorldHint: false },
      ...ui,
    },
    async ({ task_id }) =>
      safely("check the task", async () => {
        const row = await mine(task_id);
        if (!row) return notFound(task_id);
        const task = taskView(row);
        const note = task.question ? ` Question: ${task.question}` : "";
        return reply(`Task ${task_id}: ${task.status} - ${task.statusMessage}.${note}`, { task });
      }),
  );

  server.registerTool(
    "get_task_result",
    {
      title: "Get a task's report",
      description: "Return the finished report of a completed task (totals, by month, top products, top customers). If the task is not completed, say why instead. Read-only.",
      inputSchema: z.object({ task_id: TaskId }),
      outputSchema: TaskOut,
      annotations: { readOnlyHint: true, openWorldHint: false },
      ...ui,
    },
    async ({ task_id }) =>
      safely("read the result", async () => {
        const row = await mine(task_id);
        if (!row) return notFound(task_id);
        const task = taskView(row);
        if (task.status !== "completed" || !row.summary) return toolError(`Task ${task_id} is ${task.status} (${task.statusMessage}), so it has no result yet. Call get_task to follow it.`);
        const report = row.summary as Report;
        // The text carries the by-month figures and the top lists too: some clients show the model only the text, not structuredContent.
        const month = (m: { month: string; revenue: number }) => `${m.month} ${m.revenue}`;
        const best = [...report.by_month].sort((a, b) => b.revenue - a.revenue)[0];
        const text =
          `Report ${report.period.from} to ${report.period.to}: ${report.total.orders} orders, ${report.total.units} units, revenue ${report.total.revenue}.` +
          (best ? ` Best month ${month(best)}. By month: ${report.by_month.map(month).join(", ")}.` : "") +
          ` Top products: ${report.top_products.map((p) => `${p.name} ${p.revenue}`).join(", ")}.` +
          ` Top customers: ${report.top_customers.map((c) => `${c.name} ${c.revenue}`).join(", ")}.`;
        return reply(text, { task, result: report });
      }),
  );

  server.registerTool(
    "update_task",
    {
      title: "Answer a task's question",
      description:
        "Answer the question a task is asking (status input_required): accept = true to continue, false to cancel it. Only the person who started the task can answer, " +
        "and the answer is checked again, inside the task, against that person's current membership. Counts toward the write limit.",
      inputSchema: z.object({ task_id: TaskId, accept: z.boolean().describe("true to continue the report, false to cancel it.") }),
      outputSchema: TaskOut,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      ...ui,
    },
    async ({ task_id, accept }) => {
      const limited = await limiter("update_task");
      if (limited) return limited;
      return safely("answer the task", async () => {
        const row = await mine(task_id);
        if (!row) return notFound(task_id);
        if (taskStatusFor(row.status) !== "input_required") return toolError(`Task ${task_id} is not asking anything (it is ${taskStatusFor(row.status)}), so there is nothing to answer.`);
        // The answerer is the VERIFIED caller, never an argument; the Workflow checks it again.
        const payload: ConfirmPayload = { userId: identity.userId, accept };
        await (await workflow.get(task_id)).sendEvent({ type: CONFIRM_EVENT, payload });
        return reply(accept ? `Answer sent: continue. Call get_task to follow task ${task_id}.` : `Answer sent: cancel. Task ${task_id} will be cancelled.`, { task: taskView({ ...row, progress: accept ? "Answer sent, continuing" : "Answer sent, cancelling" }) });
      });
    },
  );

  server.registerTool(
    "cancel_task",
    {
      title: "Cancel a task",
      description: "Stop a task that is still working or waiting for an answer: its Workflow run is terminated and nothing more is read. A finished task cannot be cancelled. Counts toward the write limit.",
      inputSchema: z.object({ task_id: TaskId, ...confirmationFields }),
      // The first call only asks for confirmation, so it has no task yet: the task is optional and the confirmation fields are allowed.
      outputSchema: z.object({ task: TaskShape.optional(), confirmation_required: z.boolean().optional(), confirm_word_hint: z.string().optional(), confirmation_token: z.string().optional() }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      ...ui,
    },
    // Step 16: cancelling needs the person to type "cancel".
    requireConfirmation({ codec, identity, toolError }, {
        tool: "cancel_task",
        // A task that does not exist for the caller, or is already finished, is refused BEFORE anyone is asked to confirm.
        precheck: async (a: { task_id: string }) => {
          const row = await mine(a.task_id);
          if (!row) return notFound(a.task_id);
          if (isFinished(taskStatusFor(row.status))) return toolError(`Task ${a.task_id} is already ${taskStatusFor(row.status)}, so it cannot be cancelled.`);
          return null;
        },
        summary: (a: { task_id: string }) => `This will CANCEL task ${a.task_id} and stop its Workflow run. Nothing more is read.`, word: () => "cancel" }, async ({ task_id }: { task_id: string }) => {
      const limited = await limiter("cancel_task");
      if (limited) return limited;
      return safely("cancel the task", async () => {
        const row = await mine(task_id);
        if (!row) return notFound(task_id);
        if (isFinished(taskStatusFor(row.status))) return toolError(`Task ${task_id} is already ${taskStatusFor(row.status)}, so it cannot be cancelled.`);
        // Terminate the run first, then record it. If the run had just finished, the record update changes nothing.
        // A run that is already gone (finished a moment ago, or lost) must not stop the task from being marked cancelled.
        await workflow.get(task_id).then((run) => run.terminate()).catch(() => undefined);
        await forTenant(database, (db) => db.query(END_REPORT_SQL, [identity.orgId, task_id, "cancelled", "You cancelled this task."]));
        const after = (await mine(task_id))!;
        return reply(`Task ${task_id} cancelled.`, { task: taskView(after) });
      });
    }),
  );
}
