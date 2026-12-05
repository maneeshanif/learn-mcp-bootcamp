import { env } from "cloudflare:workers";
import { forTenant } from "../src/db";
import { QUESTIONS, QUESTION_NAMES } from "../src/questions";
import { testEmbedding, toVectorLiteral } from "../src/embed";
import { COUNT_DOCUMENTS_SQL, FORM_CUSTOMERS_SQL, FORM_PRODUCTS_SQL, FIND_PRODUCTS_BY_MEANING_SQL, SEARCH_PASSAGES_SQL, FIND_CUSTOMER_SQL, FIND_PRODUCTS_SQL, LIST_ORDERS_SQL, SOME_PRODUCTS_SQL, SUMMARY_GROUPS, SUMMARY_TOTAL_SQL, summarySql } from "../src/queries";
import { PLAYBOOK_READ_SQL } from "../src/playbook";
import { FAILED_ROWS_SQL, GET_IMPORT_SQL, LIST_IMPORTS_SQL } from "../src/imports";
import { RECENT_AUDIT_SQL } from "../src/instrument";
import { GET_EVENT_SQL, GET_THRESHOLD_SQL, MONTH_TOTAL_SQL, READ_THRESHOLD_SQL, RECENT_EVENTS_SQL, UNPUBLISHED_SQL } from "../src/events";
import { COUNT_ORDERS_SQL, GET_REPORT_SQL, LIST_REPORTS_SQL, REPORT_PAGE_SQL } from "../src/reports";
import { GET_ACCOUNT_SQL, GET_CHECKOUT_SQL } from "../src/billing";
import { ownerRaw } from "./helpers";

/**
 * The check of the queries THEMSELVES (book lesson 19.12).
 *
 * Row-level security hides another company's rows even from a query that forgot its
 * `WHERE org_id = $1`, so the data matrix passes and never notices the forgotten filter. This check
 * runs each query twice for company B:
 *   1. as the OWNER, which bypasses row-level security on Neon, so the query sees exactly what ITS OWN
 *      WHERE clause lets through;
 *   2. as the connector through forTenant, where the policy filters on top.
 * If the two answers differ, the query was leaning on row-level security instead of filtering itself.
 * It also checks that the SQL text mentions `org_id = $1`.
 */
export type NamedQuery = { name: string; sql: string; params: unknown[] };

/** Every business query the tools can run, with parameters that return as many rows as possible. */
export function businessQueries(orgId: string): NamedQuery[] {
  const queries: NamedQuery[] = [];
  for (const name of QUESTION_NAMES) {
    const q = QUESTIONS[name];
    queries.push({ name: `answer_business_question:${name}`, sql: q.sql, params: q.ranked ? [orgId, 100] : [orgId] });
  }
  queries.push({ name: "list_orders", sql: LIST_ORDERS_SQL, params: [orgId, null, null, null, null, null, null, 1000] });
  for (const group of SUMMARY_GROUPS) {
    queries.push({ name: `get_sales_summary:${group}`, sql: summarySql(group), params: [orgId, null, null, 1000] });
  }
  queries.push({ name: "get_sales_summary:total", sql: SUMMARY_TOTAL_SQL, params: [orgId, null, null] });
  queries.push({ name: "create_order:find_customer", sql: FIND_CUSTOMER_SQL, params: [orgId, "%"] });
  queries.push({ name: "create_order:find_products", sql: FIND_PRODUCTS_SQL, params: [orgId, ["basmati rice 5kg"]] });
  queries.push({ name: "create_order:some_products", sql: SOME_PRODUCTS_SQL, params: [orgId] });
  // Step 9: the order form's pick lists.
  queries.push({ name: "list_order_form_options:customers", sql: FORM_CUSTOMERS_SQL, params: [orgId, 1000] });
  queries.push({ name: "list_order_form_options:products", sql: FORM_PRODUCTS_SQL, params: [orgId, 1000] });
  // Step 10: the company playbook behind the per-company skill.
  queries.push({ name: "get_company_playbook", sql: PLAYBOOK_READ_SQL, params: [orgId] });
  // Step 12: the import status reads.
  queries.push({ name: "get_import_status:one", sql: GET_IMPORT_SQL, params: [orgId, "none"] });
  queries.push({ name: "get_import_status:list", sql: LIST_IMPORTS_SQL, params: [orgId, "someone"] });
  queries.push({ name: "get_import_status:failed_rows", sql: FAILED_ROWS_SQL, params: [orgId, "none", 100] });
  // Step 13: the report reads.
  queries.push({ name: "get_report_status:one", sql: GET_REPORT_SQL, params: [orgId, "none"] });
  queries.push({ name: "get_report_status:list", sql: LIST_REPORTS_SQL, params: [orgId, "someone"] });
  // Step 16: the audit log read.
  queries.push({ name: "list_audit_log", sql: RECENT_AUDIT_SQL, params: [orgId, 100] });
  // Step 15: the event reads.
  // Step 20: the billing reads.
  queries.push({ name: "billing:account", sql: GET_ACCOUNT_SQL, params: [orgId] });
  queries.push({ name: "billing:checkout", sql: GET_CHECKOUT_SQL, params: [orgId, "none"] });
  queries.push({ name: "list_recent_events", sql: RECENT_EVENTS_SQL, params: [orgId, null, 1000] });
  queries.push({ name: "event_get", sql: GET_EVENT_SQL, params: [orgId, "none"] });
  queries.push({ name: "event_unpublished", sql: UNPUBLISHED_SQL, params: [orgId, 1000] });
  queries.push({ name: "event_threshold_read", sql: READ_THRESHOLD_SQL, params: [orgId] });
  queries.push({ name: "event_threshold_lock", sql: GET_THRESHOLD_SQL, params: [orgId] });
  queries.push({ name: "event_month_total", sql: MONTH_TOTAL_SQL, params: [orgId, "2026-01"] });
  queries.push({ name: "count_orders", sql: COUNT_ORDERS_SQL, params: [orgId, "2000-01-01", "2100-01-01"] });
  queries.push({ name: "report_page", sql: REPORT_PAGE_SQL, params: [orgId, "2000-01-01", "2100-01-01", "0", 1000] });
  // Step 8: search by meaning. The vector is any valid one; the point is that the SQL filters by company itself.
  const vector = toVectorLiteral(testEmbedding("discount returns credit sugar tea"));
  queries.push({ name: "search_sales_policy", sql: SEARCH_PASSAGES_SQL, params: [orgId, vector, 1000] });
  queries.push({ name: "find_products", sql: FIND_PRODUCTS_BY_MEANING_SQL, params: [orgId, vector, 1000, "sugar"] });
  queries.push({ name: "add_policy_document:count", sql: COUNT_DOCUMENTS_SQL, params: [orgId, "none"] });
  return queries;
}

const sorted = (rows: unknown[]) => rows.map((r) => JSON.stringify(r)).sort();

/** Returns what is wrong with each query: an empty list means every query filters by company itself. */
export async function queryProblems(queries: NamedQuery[], orgId: string): Promise<string[]> {
  const problems: string[] = [];
  const bypasses = await ownerRaw(async (db) => (await db.query("SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user")).rows[0]!.rolbypassrls);
  if (!bypasses) return ["the owner role does not bypass row-level security, so this check cannot see what a query does on its own"];

  for (const q of queries) {
    if (!/org_id\s*=\s*\$1/.test(q.sql)) {
      problems.push(`${q.name}: the SQL has no "org_id = $1" filter`);
      continue;
    }
    const alone = await ownerRaw((db) => db.query(q.sql, q.params));
    const guarded = await forTenant({ connectionString: env.HYPERDRIVE.connectionString, orgId }, (db) => db.query(q.sql, q.params));
    if (JSON.stringify(sorted(alone.rows)) !== JSON.stringify(sorted(guarded.rows))) {
      problems.push(`${q.name}: without row-level security it returns ${alone.rows.length} row(s), with it ${guarded.rows.length}: the query does not filter by company itself`);
    }
  }
  return problems;
}
