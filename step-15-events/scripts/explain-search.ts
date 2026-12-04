import pg from "pg";
import { testEmbedding, toVectorLiteral } from "../src/embed";
import { SEARCH_PASSAGES_SQL } from "../src/queries";

/**
 * Shows how Postgres runs a search: does it use the vector index at this size?
 * Usage:  npm run explain -- [dev|test] [orgId]      (default: dev, org_eval_standard)
 * It also asks again with sequential scans switched off (for this transaction only), to show the plan
 * Postgres would use if the index were cheaper than reading the table.
 */
const target = process.argv[2] ?? "dev";
const orgId = process.argv[3] ?? "org_eval_standard";
const url = process.env[{ dev: "OWNER_DEV_URL", test: "OWNER_TEST_URL" }[target] ?? ""];
if (!url) {
  console.error("Usage: npm run explain -- [dev|test] [orgId]");
  process.exit(1);
}
const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  for (const forceIndex of [false, true]) {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    if (forceIndex) await client.query("SET LOCAL enable_seqscan = off");
    const plan = await client.query<{ "QUERY PLAN": string }>(`EXPLAIN (ANALYZE, COSTS OFF) ${SEARCH_PASSAGES_SQL}`, [orgId, toVectorLiteral(testEmbedding("discount for a new customer")), 3]);
    console.log(`\n--- ${forceIndex ? "with sequential scans switched off" : "the plan Postgres chooses"} ---`);
    // The vector is 1,024 numbers long: shorten it so the plan can be read.
    console.log(plan.rows.map((r) => r["QUERY PLAN"].replace(/'\[[^\]]*\]'/g, "'[...]'")).join("\n"));
    await client.query("ROLLBACK");
  }
} finally {
  await client.end();
}
