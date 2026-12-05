import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep, type WorkflowStepConfig } from "cloudflare:workers";
import type { Client } from "pg";
import { forTenant } from "./db";
import { emptyPartial, finishReport, mergePartials, summarizePage, type Line, type Partial } from "./report-math";
import {
  APPROVAL_EVENT,
  APPROVAL_TIMEOUT,
  CONFIRM_EVENT,
  CONFIRM_TIMEOUT,
  COMPLETE_SQL,
  COUNT_ORDERS_SQL,
  DIRECT_MAX_DAYS,
  END_REPORT_SQL,
  RESUME_SQL,
  SET_INPUT_REQUIRED_SQL,
  SET_PAGES_SQL,
  type ConfirmPayload,
  MAX_PAGES,
  PAGE_ORDERS,
  PUBLISH_SQL,
  REPORT_PAGE_SQL,
  SAVE_SUMMARY_SQL,
  SET_PROGRESS_SQL,
  parseReportParams,
  type ApprovalPayload,
  type ReportParams,
} from "./reports";
import { backgroundAllowed } from "./billing";
import { databaseFor } from "./router";
import { NoAccessError, bindingForOrg, tenantForEnvelope, type Tenant } from "./tenant";

/** Each step is retried on its own: a failed Neon read is tried again, and the steps before it are NOT run again. */
const RETRY: WorkflowStepConfig = { retries: { limit: 3, delay: "5 seconds", backoff: "exponential" }, timeout: "1 minute" };

/**
 * The generate_sales_report Workflow (step 13). A Workflow is a durable function: every `step.do` result is saved, so if the
 * Worker is restarted or a step fails and retries, the run continues from the last saved step instead of starting again, and
 * a wait (`step.waitForEvent`) costs nothing while the instance is paused.
 *
 * Why each step is safe to retry (idempotent):
 *   - check-authority and read-page-N only READ;
 *   - save-summary updates the report only while it is still 'running', so a second run changes nothing;
 *   - publish updates the report only while it is 'awaiting_approval', so it publishes at most once.
 *
 * Authority at run time: the run may last for days (it waits for an approval). So before each consequential step it checks
 * AGAIN, in the database, who may do it: the starter must still be a member, and the approver must still be an admin.
 */
export class SalesReportWorkflow extends WorkflowEntrypoint<Env, ReportParams> {
  async run(event: Readonly<WorkflowEvent<ReportParams>>, step: WorkflowStep): Promise<{ status: string; reason?: string }> {
    const params = parseReportParams(event.payload);
    const { envelope, reportId } = params;
    const env = this.env;

    // Opens one transaction for the company's database. The tenant (and so the database) is looked up fresh each time.
    const inDb = async <T>(tenant: Pick<Tenant, "orgId" | "dbBinding">, work: (db: Client) => Promise<T>) => forTenant(databaseFor(tenant, env), work);

    const starterStillAllowed = async (): Promise<Tenant | string> => {
      try {
        return await tenantForEnvelope(env.AUTH_DB, envelope);
      } catch (error) {
        if (error instanceof NoAccessError) return "The person who started this report is no longer a member of the company, so it was stopped.";
        throw error;
      }
    };
    const stop = async (status: "refused" | "expired" | "failed" | "cancelled", reason: string, tenant: Pick<Tenant, "orgId" | "dbBinding">) => {
      await inDb(tenant, (db) => db.query(END_REPORT_SQL, [envelope.orgId, reportId, status, reason]));
      return { status, reason };
    };

    // 1. Who is this, right now? (The tenant, and so the database, comes from the envelope and D1, never from tool input.)
    const checked = await step.do("check-authority", RETRY, async () => {
      const result = await starterStillAllowed();
      return typeof result === "string" ? { ok: false as const, reason: result } : { ok: true as const, dbBinding: result.dbBinding };
    });
    if (!checked.ok) {
      // The starter lost access. Record it against the company's database (the binding lookup needs no membership).
      const binding = await step.do("find-database", RETRY, async () => bindingForOrg(env.AUTH_DB, envelope.orgId));
      return step.do("end-refused", RETRY, async () => stop("refused", checked.reason, { orgId: envelope.orgId, dbBinding: binding }));
    }
    const tenant = { orgId: envelope.orgId, dbBinding: checked.dbBinding };

    // 2. Size the work. A long report (over a year) is a big read, so the task first asks the person who started it.
    const days = (Date.parse(params.to) - Date.parse(params.from)) / 86_400_000;
    const size = await step.do("count-orders", RETRY, async () => {
      const n = (await inDb(tenant, (db) => db.query<{ orders: number }>(COUNT_ORDERS_SQL, [envelope.orgId, params.from, params.to]))).rows[0]!.orders;
      const pages = Math.ceil(n / PAGE_ORDERS);
      await inDb(tenant, (db) => db.query(SET_PAGES_SQL, [envelope.orgId, reportId, pages]));
      return { orders: n, pages };
    });

    if (days > DIRECT_MAX_DAYS) {
      const question = `This report covers ${Math.round(days)} days: about ${size.orders} orders, read in ${size.pages} pages. Do you want to continue?`;
      await step.do("ask-to-confirm", RETRY, async () => {
        await inDb(tenant, (db) => db.query(SET_INPUT_REQUIRED_SQL, [envelope.orgId, reportId, question]));
        return true;
      });
      let answer: ConfirmPayload;
      try {
        answer = (await step.waitForEvent<ConfirmPayload>("wait-for-confirmation", { type: CONFIRM_EVENT, timeout: CONFIRM_TIMEOUT })).payload;
      } catch {
        return step.do("end-unanswered", RETRY, async () => stop("expired", `Nobody answered within ${CONFIRM_TIMEOUT}, so the report was cancelled.`, tenant));
      }
      // The answer must come from the person who started the task AND that person must still be a member right now.
      const verdict = await step.do("check-answer", RETRY, async () => {
        if (answer.userId !== envelope.userId) return "The answer did not come from the person who started this report, so it was cancelled.";
        const still = await starterStillAllowed();
        if (typeof still === "string") return still;
        return answer.accept ? "" : "You chose not to continue, so the report was cancelled.";
      });
      if (verdict) return step.do("end-cancelled", RETRY, async () => stop("cancelled", verdict, tenant));
      await step.do("resume", RETRY, async () => {
        await inDb(tenant, (db) => db.query(RESUME_SQL, [envelope.orgId, reportId]));
        return true;
      });
    }

    // 3. Read the period in pages of whole orders. Each page is its own step, so a failure retries only that page.
    let total: Partial = emptyPartial();
    let after = "0";
    for (let page = 1; page <= MAX_PAGES; page++) {
      const result = await step.do(`read-page-${page}`, RETRY, async () => {
        // Step 20: the plan is checked AGAIN before every page, from the database. A company that cancelled while this ran stops here.
        const plan = await backgroundAllowed(env, envelope.orgId);
        if (!plan.ok) return { stopped: plan.reason, partial: summarizePage([]), last: after, empty: true };
        const lines = await inDb(tenant, async (db) => {
          await db.query(SET_PROGRESS_SQL, [envelope.orgId, reportId, `Reading orders, page ${page} of about ${Math.max(size.pages, page)}`, page - 1]);
          return (await db.query<Line & { order_id: string }>(REPORT_PAGE_SQL, [envelope.orgId, params.from, params.to, after, PAGE_ORDERS])).rows;
        });
        return { stopped: null as string | null, partial: summarizePage(lines), last: lines.length ? lines[lines.length - 1]!.order_id : after, empty: lines.length === 0 };
      });
      if (result.stopped) {
        const why = result.stopped;
        return step.do(`end-plan-${page}`, RETRY, async () => stop("cancelled", why, tenant));
      }
      if (result.empty) break;
      total = mergePartials(total, result.partial);
      after = result.last;
    }

    // Save the finished (and small) report. A task is done here and the summary is its result; a step 13 run waits for an admin.
    const report = finishReport(total, { from: params.from, to: params.to });
    await step.do("save-summary", RETRY, async () => {
      await inDb(tenant, (db) => db.query(params.approval ? SAVE_SUMMARY_SQL : COMPLETE_SQL, [envelope.orgId, reportId, JSON.stringify(report)]));
      return true;
    });
    if (!params.approval) return { status: "completed" };

    // 4. Wait for approval (step 13 runs only). While it waits the instance is paused and uses nothing; the event can arrive minutes or days later.
    let approval: ApprovalPayload;
    try {
      const received = await step.waitForEvent<ApprovalPayload>("wait-for-approval", { type: APPROVAL_EVENT, timeout: APPROVAL_TIMEOUT });
      approval = received.payload;
    } catch {
      return step.do("end-expired", RETRY, async () => stop("expired", `Nobody approved the report within ${APPROVAL_TIMEOUT}, so it was not published.`, tenant));
    }

    // 5. Right before publishing: the approver must STILL be an admin, and the starter STILL a member.
    return step.do("publish", RETRY, async () => {
      let approver: Tenant;
      try {
        approver = await tenantForEnvelope(env.AUTH_DB, { orgId: envelope.orgId, userId: approval.approverId, requestId: envelope.requestId });
      } catch (error) {
        if (error instanceof NoAccessError) return stop("refused", "The approver is no longer a member of the company, so the report was not published.", tenant);
        throw error;
      }
      if (approver.role !== "admin") return stop("refused", "The approver is no longer a company admin, so the report was not published.", tenant);
      const starter = await starterStillAllowed();
      if (typeof starter === "string") return stop("refused", starter, tenant);
      const plan = await backgroundAllowed(env, envelope.orgId);
      if (!plan.ok) return stop("refused", plan.reason, tenant);
      await inDb(tenant, (db) => db.query(PUBLISH_SQL, [envelope.orgId, reportId, approver.userId]));
      return { status: "published" };
    });
  }
}
