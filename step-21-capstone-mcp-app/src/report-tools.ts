import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant, type TenantDatabase } from "./db";
import { span } from "./log";
import type { Limiter } from "./rate-limit";
import { APPROVAL_EVENT, GET_REPORT_SQL, INSERT_REPORT_SQL, LIST_REPORTS_SQL, END_REPORT_SQL, type ApprovalPayload, type ReportParams } from "./reports";
import { envelopeFor, type Tenant } from "./tenant";
import { heavyAction, type Billing } from "./billing";
import { confirmationFields, type ConfirmationCodec } from "./confirm";
import { reportUnits } from "./plans";

type ToolErrorResult = { isError: true; content: { type: "text"; text: string }[] };
type Helpers = {
  toolError: (text: string) => ToolErrorResult;
  safely: <T>(action: string, work: () => Promise<T>) => Promise<T | ToolErrorResult>;
};

const ReportId = z.string().regex(/^rpt-[a-f0-9]{24}$/, "The id returned by start_sales_report.");

type ReportRow = {
  report_id: string;
  requested_by: string;
  status: string;
  progress: string;
  summary: unknown;
  refused_reason: string | null;
  period_from: string;
  period_to: string;
  updated_at: string;
};

/**
 * The report tools (step 13). start_sales_report starts a Workflow and answers at once; get_report_status reports on it;
 * approve_report (admin only) releases the run's wait. The report row in Neon is read FIRST, under row-level security,
 * so a run id from another company simply does not exist for the caller (the Workflow API itself knows nothing of companies).
 */
export function registerReportTools(
  server: McpServer,
  deps: { database: TenantDatabase; identity: Tenant; workflow: Workflow<ReportParams>; limiter: Limiter; billing: Billing; codec: ConfirmationCodec },
  { toolError, safely }: Helpers,
): void {
  const { database, identity, workflow, limiter, billing, codec } = deps;

  server.registerTool(
    "start_sales_report",
    {
      title: "Start a sales report",
      description:
        "Start a durable sales report for a period (at most one year), read page by page in the background. It does NOT wait: it returns a report_id " +
        "straight away. Then call get_report_status with that id until the status is 'awaiting_approval'. A company admin then approves it with " +
        "approve_report, and only then is it published. Use this for long reports; use get_sales_summary for a quick answer. Counts toward the write limit.",
      inputSchema: z.object({
        from: z.iso.date().describe("First day, YYYY-MM-DD."),
        to: z.iso.date().describe("Last day, YYYY-MM-DD. At most 366 days after 'from'."),
        ...confirmationFields,
      }),
      // The first call of a heavy report only asks for confirmation (step 20), so the report fields are optional and the confirmation fields allowed.
      outputSchema: z.object({ report_id: z.string().optional(), status: z.string().optional(), confirmation_required: z.boolean().optional(), confirm_word_hint: z.string().optional(), confirmation_token: z.string().optional() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    // Step 20: needs the Pro or Business plan, and a long report (a large share of the month's units) is confirmed with the person first.
    heavyAction({ billing, codec, identity, toolError }, { tool: "start_sales_report", units: (a: { from: string; to: string }) => reportUnits(a.from, a.to), describe: (a: { from: string; to: string }) => `This will start a durable sales report for ${a.from} to ${a.to}.`, precheck: (a: { from: string; to: string }) => (Date.parse(a.to) < Date.parse(a.from) ? toolError("'to' must not be before 'from'. Nothing was started.") : (Date.parse(a.to) - Date.parse(a.from)) / 86_400_000 > 366 ? toolError("A report covers at most one year (366 days). Choose a shorter period; nothing was started.") : null) }, async ({ from, to }: { from: string; to: string }) => {
      const days = (Date.parse(to) - Date.parse(from)) / 86_400_000;
      if (!(days >= 0)) return toolError("'to' must not be before 'from'. Nothing was started.");
      if (days > 366) return toolError("A report covers at most one year (366 days). Choose a shorter period; nothing was started.");
      const limited = await limiter("start_sales_report");
      if (limited) return limited;
      const reportId = `rpt-${crypto.randomUUID().replaceAll("-", "").slice(0, 24)}`;
      return safely("start the report", async () => {
        await forTenant(database, (db) => db.query(INSERT_REPORT_SQL, [identity.orgId, reportId, identity.userId, from, to, true]));
        try {
          await span("workflow.create", { orgId: identity.orgId, requestId: identity.requestId }, () => workflow.create({ id: reportId, params: { envelope: envelopeFor(identity), reportId, from, to, approval: true } }));
        } catch (error) {
          console.error("could not start the workflow", error);
          await forTenant(database, (db) => db.query(END_REPORT_SQL, [identity.orgId, reportId, "failed", "The report could not be started. Nothing was read. Try again."]));
          return toolError("The report could not be started. Try again in a moment.");
        }
        return {
          content: [{ type: "text" as const, text: `Report ${reportId} started for ${from} to ${to}. Call get_report_status with this report_id to follow it.` }],
          structuredContent: { report_id: reportId, status: "running" },
        };
      });
    }),
  );

  server.registerTool(
    "get_report_status",
    {
      title: "Check a sales report",
      description:
        "Report how a sales report is going: its status (running, awaiting_approval, published, refused, expired, cancelled or failed), what it is doing now and, once " +
        "it is ready, the summary. Give the report_id from start_sales_report, or leave it out to list your latest reports. Read-only. If it is 'running', wait a few seconds and call again.",
      inputSchema: z.object({ report_id: ReportId.optional().describe("The report to check. Leave out to list your latest reports.") }),
      outputSchema: z.object({
        reports: z.array(
          z.object({
            report_id: z.string(),
            status: z.string(),
            progress: z.string(),
            period: z.string().optional(),
            workflow_state: z.string().optional(),
            summary: z.unknown().optional(),
            refused_reason: z.string().nullable().optional(),
          }),
        ),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ report_id }) =>
      safely("check the report", async () => {
        const rows = await forTenant(database, async (db) => {
          if (!report_id) return (await db.query<{ report_id: string; status: string; progress: string }>(LIST_REPORTS_SQL, [identity.orgId, identity.userId])).rows;
          const one = (await db.query<ReportRow>(GET_REPORT_SQL, [identity.orgId, report_id])).rows[0];
          // Another company's run does not exist under row-level security; another person's run in this company is hidden too.
          return one && one.requested_by === identity.userId ? [one] : [];
        });
        if (report_id && rows.length === 0) return toolError(`No report ${report_id} was found for you. Check the id, or call get_report_status without an id to list your reports.`);
        const reports = await Promise.all(
          rows.map(async (r) => {
            const full = r as Partial<ReportRow> & { report_id: string; status: string; progress: string };
            let workflow_state: string | undefined;
            if (report_id && full.status === "running") {
              // Only a run the database already vouched for is asked about. A lost instance is reported, not hidden.
              workflow_state = await workflow.get(report_id).then((i) => i.status()).then((s) => s.status, () => "unknown");
            }
            return {
              report_id: full.report_id,
              status: full.status,
              progress: full.progress,
              ...(full.period_from ? { period: `${full.period_from} to ${full.period_to}` } : {}),
              ...(workflow_state ? { workflow_state } : {}),
              ...(full.summary ? { summary: full.summary } : {}),
              ...(full.refused_reason ? { refused_reason: full.refused_reason } : {}),
            };
          }),
        );
        const text = reports.length === 0 ? "You have no reports yet." : reports
              // The text carries the summary and the refusal reason too: some clients show the model only the text, not structuredContent.
              .map((r) => `Report ${r.report_id}: ${r.status} - ${r.progress}${r.summary ? `\nSummary: ${JSON.stringify(r.summary).slice(0, 1500)}` : ""}${r.refused_reason ? `\nRefused: ${r.refused_reason}` : ""}`)
              .join("\n");
        return { content: [{ type: "text" as const, text }], structuredContent: { reports } };
      }),
  );

  server.registerTool(
    "approve_report",
    {
      title: "Approve a sales report",
      description:
        "Admin only. Approve a finished sales report so it is published. Only a report whose status is 'awaiting_approval' can be approved. " +
        "The approval is recorded under the signed-in admin's own identity; the workflow checks again that this person is still an admin before it publishes. Counts toward the write limit.",
      inputSchema: z.object({ report_id: ReportId }),
      outputSchema: z.object({ report_id: z.string(), approved: z.boolean() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ report_id }) => {
      if (identity.role !== "admin") return toolError("403 Forbidden: only company admins can approve a report. Your role in this company is member. Ask a company admin.");
      const limited = await limiter("approve_report");
      if (limited) return limited;
      return safely("approve the report", async () => {
        const one = await forTenant(database, async (db) => (await db.query<ReportRow>(GET_REPORT_SQL, [identity.orgId, report_id])).rows[0]);
        if (!one) return toolError(`No report ${report_id} was found in this company.`);
        if (one.status !== "awaiting_approval") return toolError(`Report ${report_id} is '${one.status}', so it cannot be approved now. Only a report that is awaiting_approval can be approved.`);
        // The approver is the VERIFIED caller, never a tool argument.
        const payload: ApprovalPayload = { approverId: identity.userId };
        await (await workflow.get(report_id)).sendEvent({ type: APPROVAL_EVENT, payload });
        return {
          content: [{ type: "text" as const, text: `Approval sent for report ${report_id}. It is published once the workflow confirms you are still an admin; check get_report_status.` }],
          structuredContent: { report_id, approved: true },
        };
      });
    },
  );
}
