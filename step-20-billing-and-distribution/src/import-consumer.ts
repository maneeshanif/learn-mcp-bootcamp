import { forTenant } from "./db";
import { FIND_CUSTOMER_SQL, FIND_PRODUCTS_SQL, INSERT_ITEMS_SQL } from "./queries";
import {
  CLAIM_ROW_SQL,
  GET_IMPORT_SQL,
  IMPORT_ORDER_SQL,
  REFRESH_IMPORT_SQL,
  REFUSE_IMPORT_SQL,
  orderRefFor,
  parseImportMessage,
  rowProblem,
  type ImportMessage,
} from "./imports";
import { databaseFor } from "./router";
import { backgroundAllowed } from "./billing";
import { bindingForOrg, NoAccessError, tenantForEnvelope, type DatabaseBinding } from "./tenant";

/** The part of a queue Message the consumer uses, so a test can pass plain objects. */
export type QueueMessage = { body: unknown; attempts?: number; ack(): void; retry(options?: { delaySeconds?: number }): void };
export type ConsumerEnv = Pick<Env, "AUTH_DB" | DatabaseBinding>;

/**
 * The queue consumer for order imports (step 12). A batch holds several messages; each message is up to 50 CSV rows.
 *
 * Delivery is AT LEAST ONCE, so the same message can arrive twice. Every write is idempotent: a row is claimed in
 * import_rows (one row per import and CSV line), and an order has a reference made from the import and the line, so a
 * retry finds the work already done and does nothing.
 *
 * Which errors retry the message and which do not:
 *   - a bad ROW (unknown customer, bad quantity) will never get better: record it as failed and move on, no retry;
 *   - a malformed MESSAGE (no tenant envelope, not JSON of the right shape) will never get better: log it and ack;
 *   - the user lost the right to import: stop the import and mark it refused, no retry;
 *   - a database fault (Neon briefly unreachable) may pass: retry the message with a growing delay. After max_retries
 *     the queue moves it to the dead-letter queue, handled by handleDeadLetters below.
 */
export async function handleImportBatch(env: ConsumerEnv, messages: readonly QueueMessage[]): Promise<void> {
  for (const message of messages) {
    let parsed: ImportMessage;
    try {
      parsed = parseImportMessage(message.body);
    } catch (error) {
      console.error("import message dropped: not a valid message", error);
      message.ack();
      continue;
    }
    try {
      await processMessage(env, parsed);
      message.ack();
    } catch (error) {
      console.error("import batch failed, will retry", { importId: parsed.importId, requestId: parsed.envelope.requestId }, error);
      message.retry({ delaySeconds: Math.min(60, 5 * 2 ** (message.attempts ?? 1)) });
    }
  }
}

async function processMessage(env: ConsumerEnv, msg: ImportMessage): Promise<void> {
  const { envelope, importId } = msg;

  // AUTHORITY AT RUN TIME: who may do this is decided NOW, from the database, not from when the import started.
  let refusal: string | null = null;
  let tenant: Awaited<ReturnType<typeof tenantForEnvelope>> | null = null;
  try {
    tenant = await tenantForEnvelope(env.AUTH_DB, envelope);
    if (tenant.role !== "admin") refusal = "The person who started this import is no longer a company admin, so it was stopped before saving more orders.";
  } catch (error) {
    if (!(error instanceof NoAccessError)) throw error; // a D1 fault, not a decision: retry
    refusal = "The person who started this import is no longer a member of the company, so it was stopped before saving more orders.";
  }

  // Step 20: the PLAN is part of the authority too. A company that cancelled (or whose payment failed) while this import was queued
  // must not have it finished. Read from the database right now, not from the cache and not from what the plan was when it started.
  if (tenant && !refusal) {
    const plan = await backgroundAllowed(env, envelope.orgId);
    if (!plan.ok) refusal = plan.reason;
  }

  if (!tenant || refusal) {
    // Record the decision (status only). Nothing else is read or written.
    const binding = await bindingForOrg(env.AUTH_DB, envelope.orgId);
    const database = databaseFor({ orgId: envelope.orgId, dbBinding: binding }, env);
    await forTenant(database, (db) => db.query(REFUSE_IMPORT_SQL, [envelope.orgId, importId, refusal]));
    return;
  }

  const database = databaseFor(tenant, env);
  await forTenant(database, async (db) => {
    const found = (await db.query<{ started_by: string; status: string }>(GET_IMPORT_SQL, [tenant.orgId, importId])).rows[0];
    // Not this company's import (row-level security hides it), or not this user's, or already stopped: nothing to do.
    if (!found || found.started_by !== tenant.userId || found.status !== "running") return;

    const customers = new Map<string, { customer_id: string } | "none" | "many">();
    const products = new Map<string, { product_id: string } | "none">();
    const today = new Date().toISOString().slice(0, 10);

    for (const row of msg.rows) {
      await db.query("SAVEPOINT import_row");
      try {
        const problem = rowProblem(row);
        let failure = problem ? `row ${row.row}: ${problem}` : null;
        let ref: string | null = null;

        if (!failure) {
          const customerKey = row.customer.toLowerCase();
          if (!customers.has(customerKey)) {
            const rows = (await db.query<{ customer_id: string }>(FIND_CUSTOMER_SQL, [tenant.orgId, row.customer])).rows;
            customers.set(customerKey, rows.length === 0 ? "none" : rows.length > 1 ? "many" : rows[0]!);
          }
          const productKey = row.product.toLowerCase();
          if (!products.has(productKey)) {
            const rows = (await db.query<{ product_id: string }>(FIND_PRODUCTS_SQL, [tenant.orgId, [productKey]])).rows;
            products.set(productKey, rows.length === 0 ? "none" : rows[0]!);
          }
          const customer = customers.get(customerKey)!;
          const product = products.get(productKey)!;
          if (customer === "none") failure = `row ${row.row}: no customer matches "${row.customer}"`;
          else if (customer === "many") failure = `row ${row.row}: "${row.customer}" matches more than one customer (use the exact email)`;
          else if (product === "none") failure = `row ${row.row}: no product matches "${row.product}"`;
          else {
            ref = orderRefFor(importId, row.row);
            const order = (await db.query<{ order_id: string }>(IMPORT_ORDER_SQL, [tenant.orgId, ref, customer.customer_id, row.order_date || today, tenant.userId])).rows[0];
            // No row back means the order already exists (a retry): nothing more to write for it.
            if (order) await db.query(INSERT_ITEMS_SQL, [tenant.orgId, order.order_id, [1], [product.product_id], [Number(row.quantity)]]);
          }
        }
        // Claim the row. If it was claimed before (a duplicate delivery) this inserts nothing and changes nothing.
        await db.query(CLAIM_ROW_SQL, [tenant.orgId, importId, row.row, failure ? "failed" : "done", failure ?? ref]);
        await db.query("RELEASE SAVEPOINT import_row");
      } catch (error) {
        // An unexpected fault in ONE row must not poison the others, but it must not be hidden either: roll the row back
        // and rethrow so the whole message is retried (and, after the last retry, dead-lettered).
        await db.query("ROLLBACK TO SAVEPOINT import_row");
        throw error;
      }
    }
    await db.query(REFRESH_IMPORT_SQL, [tenant.orgId, importId]);
  });
}

/**
 * The consumer of the dead-letter queue. A message lands here after the queue's retries ran out. Without this, its rows
 * would stay "running" forever (and a dead-letter queue with no consumer deletes its messages after four days). It marks
 * every row of the message that was not dealt with as failed, with a reason, so the import still finishes.
 */
export async function handleDeadLetters(env: ConsumerEnv, messages: readonly QueueMessage[]): Promise<void> {
  for (const message of messages) {
    let parsed: ImportMessage;
    try {
      parsed = parseImportMessage(message.body);
    } catch (error) {
      console.error("dead letter dropped: not a valid message", error);
      message.ack();
      continue;
    }
    try {
      const binding = await bindingForOrg(env.AUTH_DB, parsed.envelope.orgId);
      const database = databaseFor({ orgId: parsed.envelope.orgId, dbBinding: binding }, env);
      await forTenant(database, async (db) => {
        // No such import in this company (row-level security hides other companies' imports): nothing to record.
        if (!(await db.query(GET_IMPORT_SQL, [parsed.envelope.orgId, parsed.importId])).rows[0]) return;
        for (const row of parsed.rows) {
          await db.query(CLAIM_ROW_SQL, [parsed.envelope.orgId, parsed.importId, row.row, "failed", `row ${row.row}: could not be saved after several tries (a temporary problem); import this row again`]);
        }
        await db.query(REFRESH_IMPORT_SQL, [parsed.envelope.orgId, parsed.importId]);
      });
      message.ack();
    } catch (error) {
      console.error("dead letter could not be recorded, will retry", error);
      message.retry({ delaySeconds: 30 });
    }
  }
}
